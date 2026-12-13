// Single-use WebAuthn challenges stored server-side.
import { and, count, eq, gt, lt } from "drizzle-orm";
import type { Db } from "@/db/client";
import { authChallenges, type AuthChallenge } from "@/db/schema/auth";
import { ipGroupKey } from "./client-ip";
import { CHALLENGE_TTL_MS } from "./constants";
import { generateToken } from "./tokens";

export type ChallengePurpose = AuthChallenge["purpose"];

/**
 * Unexpired challenges one client IP key (IPv4 address or IPv6 /64) may hold at once. Beyond this,
 * that IP gets 429 while every other client is unaffected.
 */
export const MAX_PENDING_CHALLENGES_PER_IP = 10;

/**
 * Unexpired challenges one network block (IPv6 /48, IPv4 /24; see ipGroupKey) may hold at once, so
 * one attacker cannot rotate through the many /64s or addresses they control.
 */
export const MAX_PENDING_CHALLENGES_PER_GROUP = 50;

/**
 * Table-size ceiling for untrusted requests. At the ceiling, new challenges from strangers are
 * refused (429). Existing challenges are NEVER evicted early: evicting would let a flood delete the
 * owner's in-flight sign-in challenge. Trusted requests (a known-device cookie, or a signed-in owner
 * adding a passkey) are not subject to the caps, only to TRUSTED_HARD_CEILING.
 */
export const MAX_STORED_CHALLENGES = 10_000;

/** Absolute safety bound on table size, including trusted requests. */
export const TRUSTED_HARD_CEILING = 20_000;

export function pendingChallengeCount(db: Db, now: Date = new Date()): number {
  return db.select({ n: count() }).from(authChallenges).where(gt(authChallenges.expiresAt, now)).get()?.n ?? 0;
}

export function pendingChallengeCountForIp(db: Db, ip: string, now: Date = new Date()): number {
  return (
    db
      .select({ n: count() })
      .from(authChallenges)
      .where(and(eq(authChallenges.ip, ip), gt(authChallenges.expiresAt, now)))
      .get()?.n ?? 0
  );
}

export function pendingChallengeCountForGroup(db: Db, ipGroup: string, now: Date = new Date()): number {
  return (
    db
      .select({ n: count() })
      .from(authChallenges)
      .where(and(eq(authChallenges.ipGroup, ipGroup), gt(authChallenges.expiresAt, now)))
      .get()?.n ?? 0
  );
}

/**
 * Stores a challenge and returns the row id to put in the challenge cookie, or null when the request
 * is refused. Untrusted requests are refused when their IP holds `maxPerIp`, their network block holds
 * `maxPerGroup`, or the table holds MAX_STORED_CHALLENGES unexpired challenges. Trusted requests skip
 * those caps. The counts and the insert run synchronously together (better-sqlite3, no await between),
 * so concurrent requests cannot overshoot a cap.
 */
export function storeChallenge(
  db: Db,
  opts: {
    challenge: string;
    purpose: ChallengePurpose;
    ip: string;
    trusted?: boolean;
    maxPerIp?: number;
    maxPerGroup?: number;
    now?: Date;
  },
): string | null {
  const now = opts.now ?? new Date();
  const ipGroup = ipGroupKey(opts.ip);
  db.delete(authChallenges).where(lt(authChallenges.expiresAt, now)).run();

  const total = pendingChallengeCount(db, now);
  if (total >= TRUSTED_HARD_CEILING) return null;
  if (!opts.trusted) {
    if (opts.maxPerIp !== undefined && pendingChallengeCountForIp(db, opts.ip, now) >= opts.maxPerIp) return null;
    if (opts.maxPerGroup !== undefined && pendingChallengeCountForGroup(db, ipGroup, now) >= opts.maxPerGroup) return null;
    if (total >= MAX_STORED_CHALLENGES) return null;
  }

  const id = generateToken(24);
  db.insert(authChallenges)
    .values({
      id,
      challenge: opts.challenge,
      purpose: opts.purpose,
      ip: opts.ip,
      ipGroup,
      expiresAt: new Date(now.getTime() + CHALLENGE_TTL_MS),
    })
    .run();
  return id;
}

/**
 * Deletes the challenge row and returns its value if it is unexpired and for the right purpose.
 * The row is removed even when the checks fail, so every challenge is usable at most once.
 */
export function consumeChallenge(
  db: Db,
  opts: { id: string | null | undefined; purpose: ChallengePurpose; now?: Date },
): string | null {
  if (!opts.id || opts.id.length > 64) return null;
  const now = opts.now ?? new Date();
  const row = db.delete(authChallenges).where(eq(authChallenges.id, opts.id)).returning().get();
  if (!row) return null;
  if (row.purpose !== opts.purpose) return null;
  if (row.expiresAt.getTime() <= now.getTime()) return null;
  return row.challenge;
}
