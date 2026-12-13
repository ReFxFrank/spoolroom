/**
 * Drying log (server-only): start and finish drying sessions, the instant "Mark dried" session,
 * reads for the spool page, cards, Home and /drying, and the "needs drying" list.
 *
 * Synchronous, takes the Drizzle db first, throws InventoryError for anything the person should
 * read (same contract as src/lib/inventory/**). Writes go through the offline write queue
 * (src/lib/offline/server.ts ops "drying.start" / "drying.finish" / "drying.cancel"), online too,
 * with the time the change was made on the phone.
 */
import "server-only";
import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { dryingSessions, dryingSessionSpools, type DryingSession } from "@/db/schema/drying";
import { brands, products, spools, type SpoolStatus } from "@/db/schema/inventory";
import type { DbLike } from "@/lib/inventory/db";
import { InventoryError } from "@/lib/inventory/errors";
import { getDryingOpenDays } from "@/lib/inventory/settings";
import { listSpools, type SpoolListItem } from "@/lib/inventory/spools";
import { isDryable, openTooLong, parsePlannedHours, parseTemperatureC, type OpenTooLong } from "./logic";

/** Most spools in one session (a big dryer holds 4-6; a cabinet maybe 20). */
export const DRYING_MAX_SPOOLS = 100;
const METHOD_MAX = 80;
const NOTE_MAX = 500;
const KEY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface DryingSpoolRef {
  id: number;
  code: string;
  status: SpoolStatus;
  brandName: string;
  line: string | null;
  material: string;
  colorName: string;
  storeHex: string | null;
  colorHexes: string[];
}

export interface DryingSessionView {
  id: number;
  key: string;
  startedAt: number;
  endedAt: number | null;
  plannedMinutes: number | null;
  temperatureC: number | null;
  method: string | null;
  note: string | null;
  quick: boolean;
  startedByMemberId: number | null;
  endedByMemberId: number | null;
  spools: DryingSpoolRef[];
}

export interface StartDryingInput {
  spoolIds: readonly number[];
  /** UUID; made on the phone for offline starts, else a new one. */
  key?: string;
  /** Form text or a number. */
  temperatureC?: string | number | null;
  plannedHours?: string | number | null;
  method?: string | null;
  note?: string | null;
}

function text(v: unknown, max: number, field: string, what: string): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== "string") throw new InventoryError("invalid", `Check the ${what}.`, field);
  const t = v.trim().replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
  if (t.length > max) throw new InventoryError("invalid", `Keep the ${what} to ${max} characters or fewer.`, field);
  return t === "" ? null : t;
}

function numberText(v: unknown): string {
  if (v === null || v === undefined) return "";
  return typeof v === "number" ? String(v) : typeof v === "string" ? v : "x";
}

/** Validates a start request; returns the values to store. */
export function parseStartInput(input: StartDryingInput) {
  const ids = [...new Set(input.spoolIds ?? [])];
  if (ids.length === 0) throw new InventoryError("invalid", "Pick at least one spool to dry.", "spoolIds");
  if (ids.length > DRYING_MAX_SPOOLS) throw new InventoryError("invalid", `Dry at most ${DRYING_MAX_SPOOLS} spools at once.`, "spoolIds");
  if (ids.some((id) => !Number.isSafeInteger(id) || id < 1)) throw new InventoryError("not_found", "Spool not found.", "spoolIds");
  const key = input.key ?? randomUUID();
  if (!KEY_RE.test(key)) throw new InventoryError("invalid", "That drying session couldn't be read.", "key");
  const temp = parseTemperatureC(numberText(input.temperatureC));
  const planned = parsePlannedHours(numberText(input.plannedHours));
  const fieldErrors: Record<string, string> = {};
  if (!temp.ok) fieldErrors.temperatureC = temp.message;
  if (!planned.ok) fieldErrors.plannedHours = planned.message;
  const first = Object.entries(fieldErrors)[0];
  if (first) throw new InventoryError("invalid", first[1], first[0], fieldErrors);
  return {
    ids,
    key,
    temperatureC: temp.ok ? temp.value : null,
    plannedMinutes: planned.ok ? planned.value : null,
    method: text(input.method, METHOD_MAX, "method", "dryer or method"),
    note: text(input.note, NOTE_MAX, "note", "note"),
  };
}

/** Spool id -> its running session, for every spool drying now. One query. */
export function runningBySpool(db: DbLike): Map<number, { sessionId: number; key: string; startedAt: number; plannedMinutes: number | null }> {
  const rows = db
    .select({
      spoolId: dryingSessionSpools.spoolId,
      sessionId: dryingSessions.id,
      key: dryingSessions.key,
      startedAt: dryingSessions.startedAt,
      plannedMinutes: dryingSessions.plannedMinutes,
    })
    .from(dryingSessionSpools)
    .innerJoin(dryingSessions, eq(dryingSessionSpools.sessionId, dryingSessions.id))
    .where(isNull(dryingSessions.endedAt))
    .all();
  return new Map(rows.map((r) => [r.spoolId, { sessionId: r.sessionId, key: r.key, startedAt: r.startedAt, plannedMinutes: r.plannedMinutes }]));
}

/**
 * Starts a session for one or several spools at `at` (epoch ms). Refuses spools that are ordered,
 * empty or archived, and spools already drying. Returns the stored session.
 */
export function startDrying(db: DbLike, input: StartDryingInput, actorMemberId: number | null, at: number): { session: DryingSession; codes: string[] } {
  const v = parseStartInput(input);
  return db.transaction((tx) => {
    const rows = tx.select({ id: spools.id, code: spools.code, status: spools.status }).from(spools).where(inArray(spools.id, v.ids)).all();
    if (rows.length !== v.ids.length) throw new InventoryError("not_found", "One of those spools no longer exists.", "spoolIds");
    const byId = new Map(rows.map((r) => [r.id, r]));
    const ordered = v.ids.map((id) => byId.get(id)!);
    const notDryable = ordered.filter((r) => !isDryable(r.status));
    if (notDryable.length) {
      const r = notDryable[0];
      throw new InventoryError("invalid", `${r.code} is ${r.status}, so it can't go in the dryer.`, "spoolIds");
    }
    const running = runningBySpool(tx);
    const busy = ordered.filter((r) => running.has(r.id));
    if (busy.length) {
      throw new InventoryError("conflict", `${busy.map((r) => r.code).join(", ")} ${busy.length === 1 ? "is" : "are"} already drying. Finish that first.`, "spoolIds");
    }
    if (tx.select({ id: dryingSessions.id }).from(dryingSessions).where(eq(dryingSessions.key, v.key)).get()) {
      throw new InventoryError("conflict", "That drying session was already started.", "key");
    }
    const session = tx
      .insert(dryingSessions)
      .values({
        key: v.key,
        startedAt: at,
        plannedMinutes: v.plannedMinutes,
        temperatureC: v.temperatureC,
        method: v.method,
        note: v.note,
        startedByMemberId: actorMemberId,
        createdAt: at,
        updatedAt: at,
      })
      .returning()
      .get();
    tx.insert(dryingSessionSpools).values(ordered.map((r) => ({ sessionId: session.id, spoolId: r.id }))).run();
    return { session, codes: ordered.map((r) => r.code) };
  });
}

function requireRunning(db: DbLike, key: string): DryingSession {
  const session = KEY_RE.test(key) ? db.select().from(dryingSessions).where(eq(dryingSessions.key, key)).get() : undefined;
  if (!session) throw new InventoryError("not_found", "That drying session no longer exists.");
  if (session.endedAt !== null) throw new InventoryError("conflict", "That drying session is already finished.");
  return session;
}

function sessionCodes(db: DbLike, sessionId: number): { id: number; code: string }[] {
  return db
    .select({ id: spools.id, code: spools.code })
    .from(dryingSessionSpools)
    .innerJoin(spools, eq(dryingSessionSpools.spoolId, spools.id))
    .where(eq(dryingSessionSpools.sessionId, sessionId))
    .orderBy(spools.seq)
    .all();
}

/**
 * Finishes a running session at `at` (never before it started) and sets every spool's dried date
 * to the end time, unless a spool already has a later one (a late offline finish never moves a
 * newer "dried" back).
 */
export function finishDrying(db: DbLike, key: string, actorMemberId: number | null, at: number): { session: DryingSession; codes: string[] } {
  return db.transaction((tx) => {
    const running = requireRunning(tx, key);
    const endedAt = Math.max(at, running.startedAt);
    const session = tx
      .update(dryingSessions)
      .set({ endedAt, endedByMemberId: actorMemberId, updatedAt: Math.max(endedAt, running.updatedAt) })
      .where(eq(dryingSessions.id, running.id))
      .returning()
      .get()!;
    const members = sessionCodes(tx, running.id);
    if (members.length) {
      tx.update(spools)
        .set({ driedAt: new Date(endedAt) })
        .where(
          and(
            inArray(
              spools.id,
              members.map((m) => m.id),
            ),
            sql`(${spools.driedAt} is null or ${spools.driedAt} < ${endedAt})`,
          ),
        )
        .run();
    }
    return { session, codes: members.map((m) => m.code) };
  });
}

/** Removes a running session started by mistake. Dried dates stay as they were. */
export function cancelDrying(db: DbLike, key: string): { codes: string[] } {
  return db.transaction((tx) => {
    const running = requireRunning(tx, key);
    const codes = sessionCodes(tx, running.id).map((m) => m.code);
    tx.delete(dryingSessions).where(eq(dryingSessions.id, running.id)).run();
    return { codes };
  });
}

export { recordQuickDried } from "./record";

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** Attaches spools to sessions (one query for all of them). */
function withSpools(db: DbLike, sessions: DryingSession[]): DryingSessionView[] {
  if (sessions.length === 0) return [];
  const rows = db
    .select({
      sessionId: dryingSessionSpools.sessionId,
      id: spools.id,
      code: spools.code,
      seq: spools.seq,
      status: spools.status,
      brandName: brands.name,
      line: products.line,
      material: products.material,
      colorName: products.colorName,
      storeHex: products.storeHex,
      colorHexes: products.colorHexes,
    })
    .from(dryingSessionSpools)
    .innerJoin(spools, eq(dryingSessionSpools.spoolId, spools.id))
    .innerJoin(products, eq(spools.productId, products.id))
    .innerJoin(brands, eq(products.brandId, brands.id))
    .where(
      inArray(
        dryingSessionSpools.sessionId,
        sessions.map((s) => s.id),
      ),
    )
    .orderBy(spools.seq)
    .all();
  const bySession = new Map<number, DryingSpoolRef[]>();
  for (const r of rows) {
    const list = bySession.get(r.sessionId) ?? [];
    list.push({ id: r.id, code: r.code, status: r.status, brandName: r.brandName, line: r.line, material: r.material, colorName: r.colorName, storeHex: r.storeHex, colorHexes: r.colorHexes });
    bySession.set(r.sessionId, list);
  }
  return sessions.map((s) => ({
    id: s.id,
    key: s.key,
    startedAt: s.startedAt,
    endedAt: s.endedAt,
    plannedMinutes: s.plannedMinutes,
    temperatureC: s.temperatureC,
    method: s.method,
    note: s.note,
    quick: s.quick,
    startedByMemberId: s.startedByMemberId,
    endedByMemberId: s.endedByMemberId,
    spools: bySession.get(s.id) ?? [],
  }));
}

/** Sessions running now, oldest first. Two queries. */
export function listRunningSessions(db: DbLike): DryingSessionView[] {
  const rows = db.select().from(dryingSessions).where(isNull(dryingSessions.endedAt)).orderBy(dryingSessions.startedAt, dryingSessions.id).all();
  return withSpools(db, rows);
}

/**
 * Finished sessions (quick "Mark dried" taps included), newest end first. `spoolId` narrows to one
 * spool's sessions; `before` (epoch ms) pages back. Two or three queries.
 */
export function listDryingHistory(db: DbLike, opts: { spoolId?: number; limit?: number; before?: number } = {}): DryingSessionView[] {
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500);
  const conds = [isNotNull(dryingSessions.endedAt)];
  if (opts.before !== undefined) conds.push(lt(dryingSessions.endedAt, opts.before));
  if (opts.spoolId !== undefined) {
    conds.push(
      inArray(
        dryingSessions.id,
        db.select({ id: dryingSessionSpools.sessionId }).from(dryingSessionSpools).where(eq(dryingSessionSpools.spoolId, opts.spoolId)),
      ),
    );
  }
  const rows = db
    .select()
    .from(dryingSessions)
    .where(and(...conds))
    .orderBy(desc(dryingSessions.endedAt), desc(dryingSessions.id))
    .limit(limit)
    .all();
  return withSpools(db, rows);
}

/** The running session a spool is in, if any. */
export function runningSessionForSpool(db: DbLike, spoolId: number): DryingSessionView | null {
  const row = db
    .select({ session: dryingSessions })
    .from(dryingSessionSpools)
    .innerJoin(dryingSessions, eq(dryingSessionSpools.sessionId, dryingSessions.id))
    .where(and(eq(dryingSessionSpools.spoolId, spoolId), isNull(dryingSessions.endedAt)))
    .get();
  return row ? (withSpools(db, [row.session])[0] ?? null) : null;
}

/** Dryers and methods used before, most used first (for the start sheet's suggestions). */
export function recentDryingMethods(db: DbLike, limit = 8): string[] {
  return db
    .select({ method: dryingSessions.method, n: sql<number>`count(*)` })
    .from(dryingSessions)
    .where(isNotNull(dryingSessions.method))
    .groupBy(dryingSessions.method)
    .orderBy(desc(sql`count(*)`), desc(sql`max(${dryingSessions.startedAt})`))
    .limit(limit)
    .all()
    .map((r) => r.method!)
    .filter(Boolean);
}

export interface NeedsDryingItem {
  spool: SpoolListItem;
  flag: OpenTooLong;
}

/** Open or loaded spools flagged by the "open too long" rule, longest first. */
export function needsDrying(db: DbLike, now: number, list?: readonly SpoolListItem[]): NeedsDryingItem[] {
  const settings = getDryingOpenDays(db);
  const running = runningBySpool(db);
  const source = list ?? listSpools(db, { status: ["open", "loaded"] });
  const out: NeedsDryingItem[] = [];
  for (const spool of source) {
    const flag = openTooLong(spool, settings, now, running.has(spool.id));
    if (flag) out.push({ spool, flag });
  }
  return out.sort((a, b) => a.flag.since - b.flag.since || a.spool.seq - b.spool.seq);
}

/** What the spool cards need to show drying state: running sessions and the thresholds. */
export interface DryingCardContext {
  running: ReadonlyMap<number, { startedAt: number; plannedMinutes: number | null }>;
  openDays: ReturnType<typeof getDryingOpenDays>;
  now: number;
}

export function dryingCardContext(db: DbLike, now: number): DryingCardContext {
  return { running: runningBySpool(db), openDays: getDryingOpenDays(db), now };
}

/** The time pages render drying state at (a plain function: render code may not call Date.now). */
export function dryingClock(): number {
  return Date.now();
}
