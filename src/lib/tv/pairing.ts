/**
 * TV pairing and TV tokens (server-only, synchronous, db first). Contract: docs/tv-api.md.
 *
 * Flow (a simplified OAuth 2.0 device authorization grant):
 *   1. startPairing: the TV gets a 6-character code and a secret poll token (only its SHA-256 is
 *      stored). Codes last PAIRING_TTL_MS and are unique among pending codes.
 *   2. The owner types the code in Settings › People › TVs: lookupPairing shows the device name and
 *      model, approvePairing creates the tv_devices row (no token yet), declinePairing ends it.
 *      Wrong codes are throttled per IP and per owner session (login_attempts kind "tv_pair").
 *   3. pollPairing: the first poll after approval mints the TV token ("sptv_" + 32 random bytes),
 *      stores its SHA-256 on the TV row, marks the pairing consumed and returns the token. That is
 *      the only time the plaintext exists on the server. Later polls answer "expired".
 *   4. authenticateTvToken opens the dashboard; revokeTv (owner) and unpairTv (the TV itself) set
 *      revoked_at. A TV that pairs again with the same device id replaces its older row.
 *
 * Nothing here logs or returns a stored token or poll token. The TV token is not a session and
 * carries no owner or member identity.
 */
import "server-only";
import { randomBytes, randomInt } from "node:crypto";
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, lte, ne, or } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/db/client";
import { loginAttempts } from "@/db/schema/auth";
import { tvDevices, tvPairings, type TvDeviceRow, type TvPairingRow } from "@/db/schema/tv";
import { ipGroupKey } from "@/lib/auth/client-ip";
import { decideFromFailures, recordAttempt } from "@/lib/auth/rate-limit";
import { constantTimeEqual, hashToken } from "@/lib/auth/tokens";
import { isPollTokenFormat, isTvTokenFormat, normalizePairCode, PAIR_CODE_LENGTH, POLL_TOKEN_PREFIX, TV_PAIR_ALPHABET, TV_TOKEN_PREFIX } from "./codes";

// ---------------------------------------------------------------------------
// Policy
// ---------------------------------------------------------------------------

/** How long a code shown on the TV stays usable. */
export const PAIRING_TTL_MS = 10 * 60_000;
/** Suggested poll interval sent to the TV (it clamps to 2-60 s). */
export const POLL_INTERVAL_MS = 5_000;
/** Polls closer together than this (intervalMs / 2) get a 429. */
export const MIN_POLL_GAP_MS = POLL_INTERVAL_MS / 2;
/**
 * An approved code can still be picked up this long after it expired: the TV's last poll may land
 * just after its countdown ends. Past that the pairing is over and the waiting TV row is dropped.
 */
export const APPROVED_PICKUP_GRACE_MS = 60_000;
/** Pending codes per IP key (IPv4 address or IPv6 /64; a TV asking again with the same device id replaces its own). */
export const MAX_PENDING_PER_IP = 5;
/**
 * Pending codes per network block (IPv4 /24, IPv6 /48; ipGroupKey, as the sign-in challenges use),
 * so one attacker can't rotate through the addresses or /64s they control.
 */
export const MAX_PENDING_PER_GROUP = 10;
/**
 * Pending codes overall. The code space is 22^6 (about 113 million), so this only bounds the table.
 * At the cap nobody is refused outright: the oldest code of the busiest network block is retired to
 * make room, unless the requester's own block is (one of) the busiest, which then gets 429.
 */
export const MAX_PENDING_TOTAL = 1000;
/** Finished pairings are kept this long (for after-the-fact review), then pruned. */
export const PAIRING_RETENTION_MS = 24 * 60 * 60_000;
/** last_seen_at / last_ip are written at most this often per TV. */
export const LAST_SEEN_THROTTLE_MS = 60_000;
/** Wrong codes typed in Settings › People › TVs: per IP and per owner session. */
export const TV_CODE_LIMIT = { windowMs: 15 * 60_000, maxFailures: 10 } as const;

// ---------------------------------------------------------------------------
// Errors and inputs
// ---------------------------------------------------------------------------

export type TvErrorCode = "invalid" | "not_found" | "throttled";

export class TvError extends Error {
  constructor(
    readonly code: TvErrorCode,
    message: string,
    readonly field?: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "TvError";
  }
}

/** Control characters become spaces, runs of spaces collapse: these strings are shown on screens. */
function cleanText(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim();
}

const optionalText = (max: number, label: string) =>
  z
    .string({ error: `${label} must be text.` })
    .nullish()
    .transform((v) => (typeof v === "string" ? cleanText(v) : ""))
    .refine((v) => v.length <= max, `${label} is too long (up to ${max} characters).`)
    .transform((v) => (v === "" ? null : v));

export const pairStartSchema = z.object({
  deviceName: z
    .string({ error: "Send the TV's name (deviceName)." })
    .transform(cleanText)
    .refine((v) => v.length >= 1, "Send the TV's name (deviceName).")
    .refine((v) => v.length <= 100, "The TV's name is too long (up to 100 characters)."),
  deviceModel: optionalText(100, "The TV model"),
  deviceId: optionalText(128, "The device id"),
});

export const tvNameSchema = z
  .string({ error: "Enter a name for the TV." })
  .transform(cleanText)
  .refine((v) => v.length >= 1, "Enter a name for the TV.")
  .refine((v) => v.length <= 60, "Keep the name under 60 characters.");

export const BAD_CODE_FORMAT_MESSAGE = "Codes are 6 letters and digits, like ACD 479. Type the code the TV shows.";
export const UNKNOWN_CODE_MESSAGE = "No TV is showing that code right now. Check the code on the TV (codes last 10 minutes) and try again.";

function tooManyCodesMessage(retryAfterMs: number): string {
  const minutes = Math.ceil(retryAfterMs / 60_000);
  return `Too many wrong codes. Try again in ${minutes <= 1 ? "a minute" : `${minutes} minutes`}.`;
}

function newSecret(prefix: string): string {
  return `${prefix}${randomBytes(32).toString("base64url")}`;
}

function newPairCode(): string {
  let code = "";
  for (let i = 0; i < PAIR_CODE_LENGTH; i++) code += TV_PAIR_ALPHABET[randomInt(TV_PAIR_ALPHABET.length)];
  return code;
}

/** Pending rows past their expiry become "expired" (keeps the pending-code unique index honest). */
function expireStale(db: Db, now: number): void {
  db.update(tvPairings)
    .set({ status: "expired" })
    .where(and(eq(tvPairings.status, "pending"), lte(tvPairings.expiresAt, now)))
    .run();
  // Approved but never picked up: the TV gave up; drop its waiting row.
  const stale = db
    .select({ id: tvPairings.id, tvDeviceId: tvPairings.tvDeviceId })
    .from(tvPairings)
    .where(and(eq(tvPairings.status, "approved"), lte(tvPairings.expiresAt, now - APPROVED_PICKUP_GRACE_MS)))
    .all();
  for (const p of stale) {
    db.update(tvPairings).set({ status: "expired" }).where(eq(tvPairings.id, p.id)).run();
    if (p.tvDeviceId !== null) {
      db.update(tvDevices)
        .set({ revokedAt: now, revokedReason: "unfinished" })
        .where(and(eq(tvDevices.id, p.tvDeviceId), isNull(tvDevices.tokenHash), isNull(tvDevices.revokedAt)))
        .run();
    }
  }
}

// ---------------------------------------------------------------------------
// 1. pair/start
// ---------------------------------------------------------------------------

export type StartPairingResult =
  | { ok: true; pairCode: string; pollToken: string; expiresAt: number; expiresInSec: number; intervalMs: number }
  | { ok: false; reason: "invalid"; message: string }
  | { ok: false; reason: "busy"; message: string; retryAfterSec: number };

/** POST /api/tv/pair/start: a new code for a TV. `ip` is the normalized client IP key. */
export function startPairing(db: Db, body: unknown, opts: { ip: string; now?: number }): StartPairingResult {
  const now = opts.now ?? Date.now();
  const parsed = pairStartSchema.safeParse(body ?? {});
  if (!parsed.success) return { ok: false, reason: "invalid", message: parsed.error.issues[0]?.message ?? "Bad request." };
  const input = parsed.data;

  return db.transaction(
    (tx) => {
      const t = tx as unknown as Db;
      expireStale(t, now);
      t.delete(tvPairings)
        .where(and(ne(tvPairings.status, "pending"), ne(tvPairings.status, "approved"), lt(tvPairings.createdAt, now - PAIRING_RETENTION_MS)))
        .run();
      // The same TV asking again (restart, new code after an error) gives up its older codes.
      if (input.deviceId) {
        t.update(tvPairings)
          .set({ status: "expired" })
          .where(and(eq(tvPairings.status, "pending"), eq(tvPairings.deviceId, input.deviceId)))
          .run();
      }
      const pending = t
        .select({ id: tvPairings.id, ip: tvPairings.ip, code: tvPairings.pairCode, createdAt: tvPairings.createdAt })
        .from(tvPairings)
        .where(eq(tvPairings.status, "pending"))
        .all();
      const group = ipGroupKey(opts.ip);
      const busy = { ok: false, reason: "busy", message: "Too many pairing codes are waiting. Try again in a few minutes.", retryAfterSec: 60 } as const;
      if (pending.filter((p) => p.ip === opts.ip).length >= MAX_PENDING_PER_IP) return busy;
      if (pending.filter((p) => ipGroupKey(p.ip) === group).length >= MAX_PENDING_PER_GROUP) return busy;
      const taken = new Set(pending.map((r) => r.code));
      if (pending.length >= MAX_PENDING_TOTAL) {
        const evicted = evictForRoom(t, pending, group);
        if (evicted === null) return busy;
        taken.delete(evicted);
      }
      let pairCode = newPairCode();
      for (let i = 0; taken.has(pairCode) && i < 50; i++) pairCode = newPairCode();
      if (taken.has(pairCode)) return { ok: false, reason: "busy", message: "Couldn't make a free code. Try again.", retryAfterSec: 30 } as const;

      const pollToken = newSecret(POLL_TOKEN_PREFIX);
      const expiresAt = now + PAIRING_TTL_MS;
      t.insert(tvPairings)
        .values({
          pairCode,
          pollTokenHash: hashToken(pollToken),
          deviceName: input.deviceName,
          deviceModel: input.deviceModel,
          deviceId: input.deviceId,
          ip: opts.ip,
          createdAt: now,
          expiresAt,
        })
        .run();
      return { ok: true, pairCode, pollToken, expiresAt, expiresInSec: Math.round(PAIRING_TTL_MS / 1000), intervalMs: POLL_INTERVAL_MS } as const;
    },
    { behavior: "immediate" },
  );
}

/**
 * The pool is full: retire the oldest pending code of the busiest network block (it reads "expired"
 * and that TV asks for a new code). Refused (null) when the requester's own block is as busy as any.
 * Returns the freed code.
 */
function evictForRoom(t: Db, pending: readonly { id: number; ip: string; code: string; createdAt: number }[], group: string): string | null {
  const byGroup = new Map<string, { count: number; oldest: { id: number; code: string; createdAt: number } }>();
  for (const p of pending) {
    const g = ipGroupKey(p.ip);
    const entry = byGroup.get(g);
    if (!entry) byGroup.set(g, { count: 1, oldest: p });
    else {
      entry.count += 1;
      if (p.createdAt < entry.oldest.createdAt || (p.createdAt === entry.oldest.createdAt && p.id < entry.oldest.id)) entry.oldest = p;
    }
  }
  let busiest: { group: string; count: number; oldest: { id: number; code: string; createdAt: number } } | null = null;
  for (const [g, e] of byGroup) {
    if (!busiest || e.count > busiest.count || (e.count === busiest.count && e.oldest.createdAt < busiest.oldest.createdAt)) busiest = { group: g, ...e };
  }
  const own = byGroup.get(group)?.count ?? 0;
  if (!busiest || own >= busiest.count) return null;
  t.update(tvPairings).set({ status: "expired" }).where(and(eq(tvPairings.id, busiest.oldest.id), eq(tvPairings.status, "pending"))).run();
  return busiest.oldest.code;
}

// ---------------------------------------------------------------------------
// 3. pair/poll
// ---------------------------------------------------------------------------

export type PollPairingResult =
  | { status: "pending" }
  | { status: "approved"; token: string }
  | { status: "expired" }
  | { status: "too_fast"; retryAfterSec: number };

/**
 * POST /api/tv/pair/poll. "approved" (with the token) is answered exactly once; an unknown,
 * expired, declined or already used poll token reads "expired", so the TV asks for a new code.
 */
export function pollPairing(db: Db, pollToken: unknown, opts: { now?: number } = {}): PollPairingResult {
  const now = opts.now ?? Date.now();
  if (!isPollTokenFormat(pollToken)) return { status: "expired" };
  const hash = hashToken(pollToken);

  return db.transaction(
    (tx) => {
      const t = tx as unknown as Db;
      const row = t.select().from(tvPairings).where(eq(tvPairings.pollTokenHash, hash)).get();
      if (!row) return { status: "expired" } as const;

      if (row.status === "pending") {
        if (row.expiresAt <= now) {
          t.update(tvPairings).set({ status: "expired" }).where(eq(tvPairings.id, row.id)).run();
          return { status: "expired" } as const;
        }
        if (row.lastPolledAt !== null && now - row.lastPolledAt < MIN_POLL_GAP_MS) {
          return { status: "too_fast", retryAfterSec: Math.max(1, Math.ceil((row.lastPolledAt + MIN_POLL_GAP_MS - now) / 1000)) } as const;
        }
        t.update(tvPairings).set({ lastPolledAt: now }).where(eq(tvPairings.id, row.id)).run();
        return { status: "pending" } as const;
      }

      if (row.status !== "approved" || row.tvDeviceId === null) return { status: "expired" } as const;

      if (row.expiresAt + APPROVED_PICKUP_GRACE_MS <= now) {
        t.update(tvPairings).set({ status: "expired" }).where(eq(tvPairings.id, row.id)).run();
        t.update(tvDevices)
          .set({ revokedAt: now, revokedReason: "unfinished" })
          .where(and(eq(tvDevices.id, row.tvDeviceId), isNull(tvDevices.tokenHash), isNull(tvDevices.revokedAt)))
          .run();
        return { status: "expired" } as const;
      }

      // Mint the TV token now: only its hash is stored, and only on a still-waiting, unrevoked row.
      const token = newSecret(TV_TOKEN_PREFIX);
      const issued = t
        .update(tvDevices)
        .set({ tokenHash: hashToken(token), tokenIssuedAt: now })
        .where(and(eq(tvDevices.id, row.tvDeviceId), isNull(tvDevices.tokenHash), isNull(tvDevices.revokedAt)))
        .run();
      if (issued.changes !== 1) {
        // Revoked between approval and this poll: the pairing is over.
        t.update(tvPairings).set({ status: "expired" }).where(eq(tvPairings.id, row.id)).run();
        return { status: "expired" } as const;
      }
      t.update(tvPairings).set({ status: "consumed", consumedAt: now, lastPolledAt: now }).where(eq(tvPairings.id, row.id)).run();
      // The same TV paired again (e.g. after reinstalling the channel): its older rows stop working.
      if (row.deviceId) {
        t.update(tvDevices)
          .set({ revokedAt: now, revokedReason: "replaced" })
          .where(and(eq(tvDevices.deviceId, row.deviceId), ne(tvDevices.id, row.tvDeviceId), isNull(tvDevices.revokedAt)))
          .run();
      }
      return { status: "approved", token } as const;
    },
    { behavior: "immediate" },
  );
}

// ---------------------------------------------------------------------------
// 2. Approval in Settings › People › TVs (owner only; the actions check requireOwner)
// ---------------------------------------------------------------------------

/** Who is typing codes: the client IP key and the owner's session (wrong codes count per both). */
export interface CodeScope {
  ip: string;
  /** Stable per session, e.g. its hashed id. */
  sessionKey: string;
}

function sessionTarget(scope: CodeScope): string {
  return `session:${hashToken(scope.sessionKey).slice(0, 32)}`;
}

/** Whether another code may be tried from this IP / session. */
export function checkCodeThrottle(db: Db, scope: CodeScope, now: number = Date.now()): { allowed: true } | { allowed: false; retryAfterMs: number } {
  const since = new Date(now - TV_CODE_LIMIT.windowMs);
  const failures = db
    .select({ at: loginAttempts.at })
    .from(loginAttempts)
    .where(
      and(
        eq(loginAttempts.kind, "tv_pair"),
        eq(loginAttempts.success, false),
        gt(loginAttempts.at, since),
        or(eq(loginAttempts.ip, scope.ip), eq(loginAttempts.target, sessionTarget(scope))),
      ),
    )
    .orderBy(asc(loginAttempts.at))
    .all()
    .map((r) => r.at.getTime());
  return decideFromFailures(failures, TV_CODE_LIMIT.maxFailures, TV_CODE_LIMIT.windowMs, now);
}

export interface PendingPairingView {
  pairCode: string;
  deviceName: string;
  deviceModel: string | null;
  expiresAt: number;
}

/** The pending, unexpired pairing with this (normalized) code, compared in constant time. */
function findPending(db: Db, code: string, now: number): TvPairingRow | null {
  const rows = db
    .select()
    .from(tvPairings)
    .where(and(eq(tvPairings.status, "pending"), gt(tvPairings.expiresAt, now)))
    .all();
  let hit: TvPairingRow | null = null;
  for (const r of rows) if (constantTimeEqual(r.pairCode, code) && !hit) hit = r;
  return hit;
}

/**
 * Throttle, normalize, look up. Throws TvError: "throttled" (with retryAfterMs), "invalid" (not a
 * 6-character code; not counted), "not_found" (counted as a wrong code).
 */
function resolveCode(db: Db, rawCode: unknown, scope: CodeScope, now: number): TvPairingRow {
  const gate = checkCodeThrottle(db, scope, now);
  if (!gate.allowed) throw new TvError("throttled", tooManyCodesMessage(gate.retryAfterMs), "code", gate.retryAfterMs);
  const code = normalizePairCode(rawCode);
  if (!code) throw new TvError("invalid", BAD_CODE_FORMAT_MESSAGE, "code");
  const row = findPending(db, code, now);
  if (!row) {
    recordAttempt(db, { ip: scope.ip, kind: "tv_pair", target: sessionTarget(scope), success: false, now: new Date(now) });
    throw new TvError("not_found", UNKNOWN_CODE_MESSAGE, "code");
  }
  return row;
}

function pendingView(row: TvPairingRow): PendingPairingView {
  return { pairCode: row.pairCode, deviceName: row.deviceName, deviceModel: row.deviceModel, expiresAt: row.expiresAt };
}

/** Step 1 of "Pair a TV": what the TV showing this code sent (name, model). */
export function lookupPairing(db: Db, rawCode: unknown, scope: CodeScope, now: number = Date.now()): PendingPairingView {
  return pendingView(resolveCode(db, rawCode, scope, now));
}

export interface TvSummary {
  id: number;
  name: string;
  model: string | null;
  pairedAt: number;
  lastSeenAt: number | null;
  /** "active": the TV has its token; "waiting": approved, the TV hasn't picked it up yet. */
  status: "active" | "waiting";
}

function summary(row: TvDeviceRow): TvSummary {
  return {
    id: row.id,
    name: row.name,
    model: row.model,
    pairedAt: row.pairedAt,
    lastSeenAt: row.lastSeenAt,
    status: row.tokenHash ? "active" : "waiting",
  };
}

/** "Approve": creates the TV row; the TV picks up its token on its next poll. */
export function approvePairing(
  db: Db,
  input: { code: unknown; name?: unknown },
  scope: CodeScope,
  opts: { now?: number; actorMemberId?: number | null } = {},
): TvSummary {
  const now = opts.now ?? Date.now();
  // Outside the transaction, so a wrong code stays counted when this throws.
  const row = resolveCode(db, input.code, scope, now);
  let name = row.deviceName;
  if (typeof input.name === "string" && input.name.trim() !== "") {
    const parsed = tvNameSchema.safeParse(input.name);
    if (!parsed.success) throw new TvError("invalid", parsed.error.issues[0]?.message ?? "Enter a name for the TV.", "name");
    name = parsed.data;
  }
  return db.transaction(
    (tx) => {
      const t = tx as unknown as Db;
      const device = t
        .insert(tvDevices)
        .values({ name, model: row.deviceModel, deviceId: row.deviceId, pairedAt: now, approvedByMemberId: opts.actorMemberId ?? null })
        .returning()
        .get();
      const updated = t
        .update(tvPairings)
        .set({ status: "approved", decidedAt: now, decidedByMemberId: opts.actorMemberId ?? null, tvDeviceId: device.id })
        .where(and(eq(tvPairings.id, row.id), eq(tvPairings.status, "pending"), gt(tvPairings.expiresAt, now)))
        .run();
      if (updated.changes !== 1) throw new TvError("not_found", UNKNOWN_CODE_MESSAGE, "code");
      return summary(device);
    },
    { behavior: "immediate" },
  );
}

/** "Decline": the code stops working; the TV's next poll reads "expired" and it shows a new code. */
export function declinePairing(
  db: Db,
  input: { code: unknown },
  scope: CodeScope,
  opts: { now?: number; actorMemberId?: number | null } = {},
): PendingPairingView {
  const now = opts.now ?? Date.now();
  const row = resolveCode(db, input.code, scope, now);
  db.update(tvPairings)
    .set({ status: "declined", decidedAt: now, decidedByMemberId: opts.actorMemberId ?? null })
    .where(and(eq(tvPairings.id, row.id), eq(tvPairings.status, "pending")))
    .run();
  return pendingView(row);
}

/** Unexpired codes TVs are showing right now (Settings › People › TVs). */
export function countPendingPairings(db: Db, now: number = Date.now()): number {
  return db
    .select({ id: tvPairings.id })
    .from(tvPairings)
    .where(and(eq(tvPairings.status, "pending"), gt(tvPairings.expiresAt, now)))
    .all().length;
}

/**
 * "Cancel all waiting codes" (owner): every pending code is declined at once, e.g. after a flood of
 * codes the owner didn't ask for. TVs showing one read "expired" on their next poll and ask for a new
 * code. Approved codes waiting for their TV's poll are not touched. Returns how many were cancelled.
 */
export function cancelPendingPairings(db: Db, opts: { now?: number; actorMemberId?: number | null } = {}): number {
  const now = opts.now ?? Date.now();
  return db
    .update(tvPairings)
    .set({ status: "declined", decidedAt: now, decidedByMemberId: opts.actorMemberId ?? null })
    .where(eq(tvPairings.status, "pending"))
    .run().changes;
}

// ---------------------------------------------------------------------------
// 4. Paired TVs
// ---------------------------------------------------------------------------

/** Paired TVs (not revoked), newest first, plus approved ones still waiting for their poll. */
export function listTvs(db: Db, now: number = Date.now()): TvSummary[] {
  const rows = db.select().from(tvDevices).where(isNull(tvDevices.revokedAt)).orderBy(desc(tvDevices.pairedAt), desc(tvDevices.id)).all();
  if (!rows.length) return [];
  // A waiting row whose pairing ran out is a TV that never picked up its token: not listed.
  const waiting = rows.filter((r) => !r.tokenHash).map((r) => r.id);
  const alive = new Set(
    waiting.length
      ? db
          .select({ id: tvPairings.tvDeviceId })
          .from(tvPairings)
          .where(and(inArray(tvPairings.tvDeviceId, waiting), eq(tvPairings.status, "approved"), gt(tvPairings.expiresAt, now - APPROVED_PICKUP_GRACE_MS)))
          .all()
          .map((r) => r.id)
      : [],
  );
  return rows.filter((r) => r.tokenHash || alive.has(r.id)).map(summary);
}

function activeDevice(db: Db, id: unknown): TvDeviceRow {
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1) throw new TvError("not_found", "That TV isn't paired anymore.");
  const row = db.select().from(tvDevices).where(and(eq(tvDevices.id, id), isNull(tvDevices.revokedAt))).get();
  if (!row) throw new TvError("not_found", "That TV isn't paired anymore.");
  return row;
}

export function renameTv(db: Db, id: unknown, name: unknown): TvSummary {
  const row = activeDevice(db, id);
  const parsed = tvNameSchema.safeParse(name);
  if (!parsed.success) throw new TvError("invalid", parsed.error.issues[0]?.message ?? "Enter a name for the TV.", "name");
  return summary(db.update(tvDevices).set({ name: parsed.data }).where(eq(tvDevices.id, row.id)).returning().get()!);
}

/** "Revoke": the TV's token stops working at once; its next refresh gets 401 and shows a new code. */
export function revokeTv(db: Db, id: unknown, now: number = Date.now()): TvSummary {
  const row = activeDevice(db, id);
  db.update(tvDevices).set({ revokedAt: now, revokedReason: "owner" }).where(and(eq(tvDevices.id, row.id), isNull(tvDevices.revokedAt))).run();
  // A pairing still waiting for its poll can't hand out a token for a revoked row (the poll checks), but end it too.
  db.update(tvPairings).set({ status: "expired" }).where(and(eq(tvPairings.tvDeviceId, row.id), eq(tvPairings.status, "approved"))).run();
  return summary(row);
}

// ---------------------------------------------------------------------------
// TV token (dashboard, unpair)
// ---------------------------------------------------------------------------

/** The TV token's SHA-256 if it has the right shape (for rate-limit keys); null otherwise. */
export function tvTokenKey(token: unknown): string | null {
  return isTvTokenFormat(token) ? hashToken(token) : null;
}

/**
 * The paired, unrevoked TV for a bearer token, or null (401). Bumps last_seen_at / last_ip at most
 * once a minute. Lookup is by SHA-256 (an indexed equality on a hash leaks nothing useful).
 */
export function authenticateTvToken(db: Db, token: unknown, opts: { now?: number; ip?: string | null } = {}): TvDeviceRow | null {
  const now = opts.now ?? Date.now();
  if (!isTvTokenFormat(token)) return null;
  const row = db
    .select()
    .from(tvDevices)
    .where(and(eq(tvDevices.tokenHash, hashToken(token)), isNotNull(tvDevices.tokenHash), isNull(tvDevices.revokedAt)))
    .get();
  if (!row) return null;
  if (row.lastSeenAt === null || now - row.lastSeenAt >= LAST_SEEN_THROTTLE_MS) {
    db.update(tvDevices)
      .set({ lastSeenAt: now, lastIp: opts.ip ?? row.lastIp })
      .where(eq(tvDevices.id, row.id))
      .run();
    return { ...row, lastSeenAt: now, lastIp: opts.ip ?? row.lastIp };
  }
  return row;
}

/** POST /api/tv/unpair: the TV forgets itself. True when a live token was revoked. */
export function unpairTv(db: Db, token: unknown, now: number = Date.now()): boolean {
  if (!isTvTokenFormat(token)) return false;
  const res = db
    .update(tvDevices)
    .set({ revokedAt: now, revokedReason: "tv" })
    .where(and(eq(tvDevices.tokenHash, hashToken(token)), isNull(tvDevices.revokedAt)))
    .run();
  return res.changes > 0;
}
