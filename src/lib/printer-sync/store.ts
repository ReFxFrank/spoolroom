/**
 * Printer sync persistence (server-only, synchronous, db first): the Bambu account row, bound
 * printers, the sync settings row and the sync log. Callers own validation and secrets: the
 * token arrives here already encrypted and never leaves as plaintext.
 */
import "server-only";
import { randomBytes } from "node:crypto";
import { and, desc, eq, gte, inArray, like, lt, notInArray, sql } from "drizzle-orm";
import {
  printerSyncAccount,
  printerSyncDevices,
  printerSyncLog,
  printerSyncSettings,
  type PrinterSyncAccountRow,
  type PrinterSyncDeviceRow,
  type SyncLogKind,
} from "@/db/schema/printer-sync";
import type { DbLike } from "@/lib/inventory/db";
import type { BoundDevice, CloudCooldown, CloudErrorKind, HttpLedger } from "./cloud-http";

// ---------------------------------------------------------------------------
// Settings (single row, created on first read)
// ---------------------------------------------------------------------------

export interface SyncSettings {
  /** "Ask printers for a full status" (default off). */
  statusRequestsEnabled: boolean;
  /** Persisted MQTT client id. */
  mqttClientId: string;
  /** Status requests are paused until then (the broker dropped the connection right after one). */
  statusRequestsPausedUntil: number | null;
  statusRequestsPausedReason: string | null;
}

export function newMqttClientId(): string {
  return `spoolroom-${randomBytes(8).toString("hex")}`;
}

export function getSyncSettings(db: DbLike): SyncSettings {
  let row = db.select().from(printerSyncSettings).where(eq(printerSyncSettings.id, 1)).get();
  if (!row) {
    db.insert(printerSyncSettings).values({ id: 1, mqttClientId: newMqttClientId() }).onConflictDoNothing().run();
    row = db.select().from(printerSyncSettings).where(eq(printerSyncSettings.id, 1)).get()!;
  }
  return {
    statusRequestsEnabled: row.statusRequestsEnabled,
    mqttClientId: row.mqttClientId,
    statusRequestsPausedUntil: row.statusRequestsPausedUntil,
    statusRequestsPausedReason: row.statusRequestsPausedReason,
  };
}

/** The active status-request pause, or null. */
export function statusRequestPause(db: DbLike, now: number = Date.now()): { until: number; reason: string } | null {
  const s = getSyncSettings(db);
  if (!s.statusRequestsPausedUntil || s.statusRequestsPausedUntil <= now) return null;
  return { until: s.statusRequestsPausedUntil, reason: s.statusRequestsPausedReason ?? "Status requests are paused." };
}

/** Pauses status requests (logged). Turning the switch off and on clears the pause. */
export function pauseStatusRequests(db: DbLike, until: number, reason: string, now: number = Date.now()): void {
  getSyncSettings(db);
  db.update(printerSyncSettings)
    .set({ statusRequestsPausedUntil: until, statusRequestsPausedReason: cleanDetail(reason), updatedAt: new Date() })
    .where(eq(printerSyncSettings.id, 1))
    .run();
  appendSyncLog(db, { at: now, kind: "status_request", detail: `Status requests paused: ${reason}` });
}

/**
 * Turns the "Ask printers for a full status" switch on or off (logged, so the live test can be
 * judged). Either way an earlier pause is cleared: the owner decided again.
 */
export function setStatusRequestsEnabled(db: DbLike, enabled: boolean, now: number = Date.now()): SyncSettings {
  const before = getSyncSettings(db).statusRequestsEnabled;
  db.update(printerSyncSettings)
    .set({ statusRequestsEnabled: enabled === true, statusRequestsPausedUntil: null, statusRequestsPausedReason: null, updatedAt: new Date() })
    .where(eq(printerSyncSettings.id, 1))
    .run();
  if (before !== (enabled === true)) {
    appendSyncLog(db, { at: now, kind: "status_request", detail: enabled === true ? "Status requests turned on" : "Status requests turned off (subscribe-only)" });
  }
  return getSyncSettings(db);
}

// ---------------------------------------------------------------------------
// Account (single row)
// ---------------------------------------------------------------------------

export function getAccountRow(db: DbLike): PrinterSyncAccountRow | null {
  return db.select().from(printerSyncAccount).where(eq(printerSyncAccount.id, 1)).get() ?? null;
}

export interface SaveAccountInput {
  email: string;
  uid: string;
  tokenCiphertext: string;
  tokenObtainedAt: number;
  tokenExpiresAt: number;
  devicesFetchedAt: number | null;
}

/** Stores (or replaces) the connected account; clears a previous token refusal. */
export function saveAccount(db: DbLike, input: SaveAccountInput): void {
  const values = {
    id: 1,
    region: "us" as const,
    email: input.email,
    uid: input.uid,
    tokenCiphertext: input.tokenCiphertext,
    tokenObtainedAt: input.tokenObtainedAt,
    tokenExpiresAt: input.tokenExpiresAt,
    authState: "ok" as const,
    authError: null,
    authErrorAt: null,
    devicesFetchedAt: input.devicesFetchedAt,
  };
  db.insert(printerSyncAccount)
    .values(values)
    .onConflictDoUpdate({ target: printerSyncAccount.id, set: { ...values, updatedAt: new Date() } })
    .run();
}

/** Disconnect: the token row is deleted (not just blanked), and the bound printer list with it. */
export function deleteAccount(db: DbLike): void {
  db.delete(printerSyncAccount).run();
  db.delete(printerSyncDevices).run();
}

/** Bambu refused the token: sync stops and Settings shows the reconnect banner. */
export function markAuthRejected(db: DbLike, detail: string, at: number): void {
  db.update(printerSyncAccount)
    .set({ authState: "rejected", authError: cleanDetail(detail), authErrorAt: at, updatedAt: new Date() })
    .where(eq(printerSyncAccount.id, 1))
    .run();
}

export function setDevicesFetchedAt(db: DbLike, at: number): void {
  db.update(printerSyncAccount).set({ devicesFetchedAt: at, updatedAt: new Date() }).where(eq(printerSyncAccount.id, 1)).run();
}

// ---------------------------------------------------------------------------
// Bound printers
// ---------------------------------------------------------------------------

export function listDevices(db: DbLike): PrinterSyncDeviceRow[] {
  return db.select().from(printerSyncDevices).orderBy(printerSyncDevices.name).all();
}

export function getDevice(db: DbLike, serial: string): PrinterSyncDeviceRow | null {
  return db.select().from(printerSyncDevices).where(eq(printerSyncDevices.serial, serial)).get() ?? null;
}

/** Makes the stored list match the bind answer (keeps each printer's last status request time). */
export function replaceDevices(db: DbLike, devices: readonly BoundDevice[]): void {
  db.transaction((tx) => {
    const serials = devices.map((d) => d.serial);
    if (serials.length) tx.delete(printerSyncDevices).where(notInArray(printerSyncDevices.serial, serials)).run();
    else tx.delete(printerSyncDevices).run();
    for (const d of devices) {
      const set = { name: d.name, modelCode: d.modelCode, productName: d.productName, online: d.online };
      tx.insert(printerSyncDevices)
        .values({ serial: d.serial, ...set })
        .onConflictDoUpdate({ target: printerSyncDevices.serial, set: { ...set, updatedAt: new Date() } })
        .run();
    }
  });
}

export function setDeviceOnline(db: DbLike, serial: string, online: boolean): void {
  db.update(printerSyncDevices).set({ online, updatedAt: new Date() }).where(eq(printerSyncDevices.serial, serial)).run();
}

/** Detail prefix of the sync log line written for every status request sent. */
export const STATUS_REQUEST_SENT_PREFIX = "Status request sent";

/**
 * When the last status request went to a printer, from the device row and the sync log. The log
 * survives Disconnect and a printer briefly missing from a bind answer (which delete device rows),
 * so the per-printer rate limit can't be bypassed that way.
 */
export function lastStatusRequestAt(db: DbLike, serial: string, deviceValue: number | null = getDevice(db, serial)?.lastStatusRequestAt ?? null): number | null {
  const logged =
    db
      .select({ at: printerSyncLog.at })
      .from(printerSyncLog)
      .where(and(eq(printerSyncLog.kind, "status_request"), eq(printerSyncLog.serial, serial), like(printerSyncLog.detail, `${STATUS_REQUEST_SENT_PREFIX}%`)))
      .orderBy(desc(printerSyncLog.at))
      .get()?.at ?? null;
  const best = Math.max(deviceValue ?? 0, logged ?? 0);
  return best > 0 ? best : null;
}

export function setLastStatusRequestAt(db: DbLike, serial: string, at: number): void {
  db.update(printerSyncDevices).set({ lastStatusRequestAt: at, updatedAt: new Date() }).where(eq(printerSyncDevices.serial, serial)).run();
}

// ---------------------------------------------------------------------------
// Sync log
// ---------------------------------------------------------------------------

/** Entries kept: at most this many, and none older than SYNC_LOG_MAX_AGE_MS. */
export const SYNC_LOG_MAX_ROWS = 5000;
export const SYNC_LOG_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

const globalForLog = globalThis as unknown as { __spoolroomSyncLogWrites?: number };

/** One line, no control characters, at most 300 characters. */
export function cleanDetail(detail: string | null | undefined): string | null {
  if (detail === null || detail === undefined) return null;
  const s = String(detail).replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return s ? s.slice(0, 300) : null;
}

export interface SyncLogInput {
  at: number;
  kind: SyncLogKind;
  serial?: string | null;
  detail?: string | null;
}

export function appendSyncLog(db: DbLike, entry: SyncLogInput): void {
  db.insert(printerSyncLog)
    .values({ at: entry.at, kind: entry.kind, serial: entry.serial ?? null, detail: cleanDetail(entry.detail) })
    .run();
  const n = (globalForLog.__spoolroomSyncLogWrites = (globalForLog.__spoolroomSyncLogWrites ?? 0) + 1);
  if (n % 200 === 1) pruneSyncLog(db, entry.at);
}

export function pruneSyncLog(db: DbLike, now: number): void {
  db.delete(printerSyncLog).where(lt(printerSyncLog.at, now - SYNC_LOG_MAX_AGE_MS)).run();
  db.run(
    sql`delete from printer_sync_log where id <= (select id from printer_sync_log order by id desc limit 1 offset ${SYNC_LOG_MAX_ROWS})`,
  );
}

export interface SyncLogEntry {
  id: number;
  at: number;
  serial: string | null;
  kind: SyncLogKind;
  detail: string | null;
}

export function listSyncLog(
  db: DbLike,
  opts: { serial?: string | null; kinds?: readonly SyncLogKind[]; limit?: number } = {},
): SyncLogEntry[] {
  const conds = [];
  if (opts.serial !== undefined) {
    conds.push(opts.serial === null ? sql`${printerSyncLog.serial} is null` : eq(printerSyncLog.serial, opts.serial));
  }
  if (opts.kinds?.length) conds.push(inArray(printerSyncLog.kind, [...opts.kinds]));
  const limit = Math.max(1, Math.min(opts.limit ?? 50, 500));
  return db
    .select()
    .from(printerSyncLog)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(printerSyncLog.at), desc(printerSyncLog.id))
    .limit(limit)
    .all();
}

/**
 * HTTP ledger on printer_sync_log (kind "http"): the hourly cap survives restarts. The cooldown
 * (Cloudflare block, 429, outage backoff) is kept in printer_sync_settings for the same reason.
 */
export function dbLedger(db: DbLike): HttpLedger {
  return {
    loadCooldown: () => {
      getSyncSettings(db);
      const c = db.select({ c: printerSyncSettings.cloudCooldown }).from(printerSyncSettings).where(eq(printerSyncSettings.id, 1)).get()?.c ?? null;
      if (!c || typeof c.until !== "number" || typeof c.failures !== "number") return null;
      return { kind: c.kind as CloudErrorKind, until: c.until, failures: c.failures, message: String(c.message ?? "") };
    },
    saveCooldown: (c: CloudCooldown | null) => {
      getSyncSettings(db);
      db.update(printerSyncSettings)
        .set({ cloudCooldown: c ? { kind: c.kind, until: c.until, failures: c.failures, message: c.message.slice(0, 300) } : null, updatedAt: new Date() })
        .where(eq(printerSyncSettings.id, 1))
        .run();
    },
    countSince: (since) =>
      db
        .select({ n: sql<number>`count(*)` })
        .from(printerSyncLog)
        .where(and(eq(printerSyncLog.kind, "http"), gte(printerSyncLog.at, since)))
        .get()?.n ?? 0,
    record: (e) =>
      appendSyncLog(db, {
        at: e.at,
        kind: "http",
        detail: `${e.method} ${e.path} -> ${e.status ?? "no answer"}${e.outcome === "ok" ? "" : ` (${e.outcome})`}`,
      }),
  };
}
