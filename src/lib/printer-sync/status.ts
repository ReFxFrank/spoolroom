/**
 * Printer sync status (server-only): the in-memory runtime the worker updates, a change bus for
 * live UI (SSE), and the snapshot Settings > Printers and the Home banner render.
 *
 * The snapshot never contains a token, password or access code. Counts and frame times are per
 * process (they restart with the server); the sync log in SQLite keeps the history.
 */
import "server-only";
import type { DbLike } from "@/lib/inventory/db";
import { CREDENTIAL_MESSAGES, getAccountSummary, getBambuHttpClient, loadCredentials, type AccountSummary } from "./auth";
import { secretsKeyMessage } from "./crypto";
import { minIntervalFor } from "./request-allowlist";
import { getSyncSettings, lastStatusRequestAt, listDevices, listSyncLog, statusRequestPause, type SyncLogEntry } from "./store";
import type { TransportSnapshot } from "./transport";

// ---------------------------------------------------------------------------
// Phases
// ---------------------------------------------------------------------------

export type SyncPhase =
  /** SPOOLROOM_PRINTER_SYNC=0 on this server. */
  | "off"
  /** No Bambu account connected. */
  | "not_connected"
  | "key_missing"
  | "key_invalid"
  | "token_unreadable"
  | "token_expired"
  | "token_rejected"
  /** The account has no bound printers. */
  | "no_printers"
  /** Worker not running in this process (yet). */
  | "idle"
  | "connecting"
  | "connected"
  /** Disconnected; the next attempt is scheduled (connection.nextRetryAt). */
  | "waiting"
  | "error";

export const PHASE_MESSAGES: Partial<Record<SyncPhase, string>> = {
  off: "Printer sync is turned off on this server (SPOOLROOM_PRINTER_SYNC=0).",
  not_connected: CREDENTIAL_MESSAGES.not_connected,
  key_missing: secretsKeyMessage("missing"),
  key_invalid: secretsKeyMessage("invalid"),
  token_unreadable: CREDENTIAL_MESSAGES.token_unreadable,
  token_expired: CREDENTIAL_MESSAGES.token_expired,
  token_rejected: CREDENTIAL_MESSAGES.token_rejected,
  no_printers: "Your Bambu account has no printers bound to it. Bind them in Bambu Handy, then tap Refresh printers.",
  idle: "Printer sync hasn't started yet.",
  connecting: "Connecting to Bambu Cloud.",
  waiting: "Lost the connection to Bambu Cloud. SPOOLROOM tries again by itself.",
};

// ---------------------------------------------------------------------------
// Report classification (pure)
// ---------------------------------------------------------------------------

export type ReportKind = "full" | "delta" | "event" | "other";

/**
 * push_status msg 0 = full frame, msg 1 = delta (BambuStudio's parser). A push_status without
 * `msg` counts as full when it is large (X1-style full objects), else as a delta. Printer
 * online/offline notices ({"event":{...}}) are "event"; anything else (get_version replies,
 * mc_print logs, ...) is "other".
 */
export function classifyReport(payload: unknown): ReportKind {
  if (!payload || typeof payload !== "object") return "other";
  const p = payload as Record<string, unknown>;
  if (p.event && typeof p.event === "object") return "event";
  const print = p.print;
  if (!print || typeof print !== "object") return "other";
  const pr = print as Record<string, unknown>;
  if (pr.command !== "push_status") return "other";
  const msg = Number(pr.msg);
  if (msg === 0) return "full";
  if (msg === 1) return "delta";
  return Object.keys(pr).length >= 40 ? "full" : "delta";
}

// ---------------------------------------------------------------------------
// Runtime (per process)
// ---------------------------------------------------------------------------

export interface PrinterCounts {
  full: number;
  delta: number;
  event: number;
  other: number;
  invalid: number;
}

export interface PrinterRuntime {
  serial: string;
  lastMessageAt: number | null;
  lastFullAt: number | null;
  lastDeltaAt: number | null;
  counts: PrinterCounts;
}

export interface SyncRuntime {
  phase: SyncPhase;
  message: string | null;
  startedAt: number | null;
  /** Live view of the running transport (null when none runs). */
  transport: (() => TransportSnapshot) | null;
  printers: Map<string, PrinterRuntime>;
}

const globalForRuntime = globalThis as unknown as {
  __spoolroomPrinterSyncRuntime?: SyncRuntime;
  __spoolroomPrinterSyncListeners?: Set<(change: PrinterSyncChange) => void>;
};

export function syncRuntime(): SyncRuntime {
  if (!globalForRuntime.__spoolroomPrinterSyncRuntime) {
    globalForRuntime.__spoolroomPrinterSyncRuntime = { phase: "idle", message: null, startedAt: null, transport: null, printers: new Map() };
  }
  return globalForRuntime.__spoolroomPrinterSyncRuntime;
}

/** Forgets per-process counts (tests). */
export function resetSyncRuntime(): void {
  globalForRuntime.__spoolroomPrinterSyncRuntime = undefined;
}

export function printerRuntime(serial: string): PrinterRuntime {
  const rt = syncRuntime();
  let p = rt.printers.get(serial);
  if (!p) {
    p = { serial, lastMessageAt: null, lastFullAt: null, lastDeltaAt: null, counts: { full: 0, delta: 0, event: 0, other: 0, invalid: 0 } };
    rt.printers.set(serial, p);
  }
  return p;
}

export function setSyncPhase(phase: SyncPhase, message: string | null = PHASE_MESSAGES[phase] ?? null): void {
  const rt = syncRuntime();
  const changed = rt.phase !== phase || rt.message !== message;
  rt.phase = phase;
  rt.message = message;
  if (changed) emitPrinterSyncChange({ type: "status", phase });
}

// ---------------------------------------------------------------------------
// Change bus (for SSE / live UI)
// ---------------------------------------------------------------------------

export type PrinterSyncChange =
  /** Connection phase changed. */
  | { type: "status"; phase: SyncPhase }
  /** A report arrived from a printer (kind as classified). */
  | { type: "report"; serial: string; kind: ReportKind; at: number }
  /** A sync log entry worth showing at once (tray change, printer online, status request). */
  | { type: "log"; serial: string | null; kind: string; at: number };

/** Listens to sync changes; returns the unsubscribe function. Listener errors are swallowed. */
export function subscribePrinterSync(listener: (change: PrinterSyncChange) => void): () => void {
  const set = (globalForRuntime.__spoolroomPrinterSyncListeners ??= new Set());
  set.add(listener);
  return () => set.delete(listener);
}

export function emitPrinterSyncChange(change: PrinterSyncChange): void {
  for (const l of globalForRuntime.__spoolroomPrinterSyncListeners ?? []) {
    try {
      l(change);
    } catch {
      // a broken listener must never affect the worker
    }
  }
}

// ---------------------------------------------------------------------------
// Snapshot
// ---------------------------------------------------------------------------

export interface PrinterSyncPrinterStatus {
  serial: string;
  name: string;
  productName: string | null;
  modelCode: string | null;
  online: boolean | null;
  lastMessageAt: number | null;
  lastFullAt: number | null;
  lastDeltaAt: number | null;
  /** A full frame arrived since this server started (the AMS strip can trust its state). */
  hasFullFrame: boolean;
  /** Newest full frame in the sync log (survives restarts; logged at most once a minute). */
  lastFullLoggedAt: number | null;
  counts: PrinterCounts;
  lastStatusRequestAt: number | null;
  /** Earliest time the rate limit allows another status request. */
  nextStatusRequestAt: number | null;
  /** Newest tray change entries from the sync log (timestamps and slot only). */
  trayEvents: { at: number; detail: string | null }[];
}

export interface PrinterSyncStatus {
  /** SPOOLROOM_PRINTER_SYNC=0. */
  disabledByEnv: boolean;
  phase: SyncPhase;
  message: string | null;
  account: AccountSummary | null;
  statusRequestsEnabled: boolean;
  /** Status requests paused after the broker closed the connection right after one. */
  statusRequestPause: { until: number; reason: string } | null;
  connection: {
    connected: boolean;
    since: number | null;
    lastConnectAttemptAt: number | null;
    nextRetryAt: number | null;
    attempts: number;
    lastDisconnectAt: number | null;
    lastError: string | null;
  };
  cloud: {
    /** Automatic Bambu Cloud calls are paused until `until` (Cloudflare block, 429, outage). */
    cooldown: { kind: string; until: number; message: string } | null;
    callsLastHour: number;
    hourlyCap: number;
  };
  printers: PrinterSyncPrinterStatus[];
}

export function isPrinterSyncDisabledByEnv(env: Record<string, string | undefined> = process.env): boolean {
  return env.SPOOLROOM_PRINTER_SYNC === "0";
}

/** Phase when the worker isn't running in this process: derived from the stored setup. */
function phaseFromSetup(db: DbLike, env: Record<string, string | undefined>, now: number): SyncPhase {
  const creds = loadCredentials(db, env, now);
  if (!creds.ok) return creds.problem;
  return "idle";
}

export function getPrinterSyncStatus(db: DbLike, opts: { now?: number; env?: Record<string, string | undefined> } = {}): PrinterSyncStatus {
  const now = opts.now ?? Date.now();
  const env = opts.env ?? process.env;
  const rt = syncRuntime();
  const disabledByEnv = isPrinterSyncDisabledByEnv(env);
  const account = getAccountSummary(db, now);

  let phase: SyncPhase;
  let message: string | null;
  if (disabledByEnv) {
    phase = "off";
    message = PHASE_MESSAGES.off!;
  } else if (rt.phase === "idle") {
    phase = phaseFromSetup(db, env, now);
    message = PHASE_MESSAGES[phase] ?? null;
  } else {
    phase = rt.phase;
    message = rt.message;
  }

  const t = rt.transport ? rt.transport() : null;
  const http = getBambuHttpClient(db);
  const cooldown = http.cooldown;
  const usage = http.usage();
  const settings = getSyncSettings(db);

  const printers = listDevices(db).map((d): PrinterSyncPrinterStatus => {
    const p = rt.printers.get(d.serial);
    const interval = minIntervalFor(d);
    const lastRequest = lastStatusRequestAt(db, d.serial, d.lastStatusRequestAt);
    return {
      serial: d.serial,
      name: d.name,
      productName: d.productName,
      modelCode: d.modelCode,
      online: d.online,
      lastMessageAt: p?.lastMessageAt ?? null,
      lastFullAt: p?.lastFullAt ?? null,
      lastDeltaAt: p?.lastDeltaAt ?? null,
      hasFullFrame: Boolean(p?.lastFullAt),
      lastFullLoggedAt: listSyncLog(db, { serial: d.serial, kinds: ["full_frame"], limit: 1 })[0]?.at ?? null,
      counts: p ? { ...p.counts } : { full: 0, delta: 0, event: 0, other: 0, invalid: 0 },
      lastStatusRequestAt: lastRequest,
      nextStatusRequestAt: lastRequest ? lastRequest + interval : null,
      trayEvents: listSyncLog(db, { serial: d.serial, kinds: ["tray_change"], limit: 10 }).map((e) => ({ at: e.at, detail: e.detail })),
    };
  });

  return {
    disabledByEnv,
    phase,
    message,
    account,
    statusRequestsEnabled: settings.statusRequestsEnabled,
    statusRequestPause: statusRequestPause(db, now),
    connection: {
      connected: t?.state === "connected",
      since: t?.connectedSince ?? null,
      lastConnectAttemptAt: t?.lastConnectAttemptAt ?? null,
      nextRetryAt: t?.nextRetryAt ?? null,
      attempts: t?.attempts ?? 0,
      lastDisconnectAt: t?.lastDisconnectAt ?? null,
      lastError: t?.lastError ?? null,
    },
    cloud: {
      cooldown: cooldown ? { kind: cooldown.kind, until: cooldown.until, message: cooldown.message } : null,
      callsLastHour: usage.lastHour,
      hourlyCap: usage.cap,
    },
    printers,
  };
}

/** The Settings > Printers "Sync log" (newest first). */
export function getSyncLog(db: DbLike, opts: { serial?: string | null; limit?: number } = {}): SyncLogEntry[] {
  return listSyncLog(db, opts);
}

export type { SyncLogEntry };
