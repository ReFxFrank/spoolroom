// DB-backed session logic. Pure functions over a Db handle so they run in tests without Next.
import { and, eq, isNull, lt, ne } from "drizzle-orm";
import type { Db } from "@/db/client";
import { householdMembers, sessions } from "@/db/schema/auth";
import { OWNER_ACTOR, type Actor } from "./actor";
import { SESSION_BUMP_INTERVAL_MS, SESSION_TTL_MS } from "./constants";
import { generateToken, hashToken } from "./tokens";
import type { AuthSession } from "./types";

/** Longest token we will bother hashing; real tokens are 43 chars. */
const MAX_TOKEN_LENGTH = 128;

export function isSessionExpired(session: { expiresAt: Date }, now: Date): boolean {
  return session.expiresAt.getTime() <= now.getTime();
}

/**
 * Sliding expiry: once at least an hour has passed since last_seen_at, push expires_at to
 * now + 30 days. Returns the new timestamps, or null when no write is needed.
 */
export function computeSessionSlide(
  session: { lastSeenAt: Date },
  now: Date,
): { lastSeenAt: Date; expiresAt: Date } | null {
  if (now.getTime() - session.lastSeenAt.getTime() < SESSION_BUMP_INTERVAL_MS) return null;
  return { lastSeenAt: now, expiresAt: new Date(now.getTime() + SESSION_TTL_MS) };
}

/** Creates a session row for the owner (default) or a member and returns the raw token exactly once. */
export function createSession(
  db: Db,
  opts: { userAgent?: string | null; now?: Date; actor?: Actor } = {},
): { token: string; session: AuthSession } {
  const now = opts.now ?? new Date();
  const actor = opts.actor ?? OWNER_ACTOR;
  const token = generateToken(32);
  const id = hashToken(token);
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
  deleteExpiredSessions(db, now);
  db.insert(sessions)
    .values({
      id,
      createdAt: now,
      expiresAt,
      lastSeenAt: now,
      userAgent: opts.userAgent ? opts.userAgent.slice(0, 512) : null,
      memberId: actor.kind === "member" ? actor.memberId : null,
    })
    .run();
  if (actor.kind === "member") {
    db.update(householdMembers).set({ lastSeenAt: now }).where(eq(householdMembers.id, actor.memberId)).run();
  }
  return { token, session: { sessionId: id, expiresAt, actor } };
}

/**
 * Looks a cookie token up by its hash, enforces expiry, resolves who it belongs to and applies the
 * sliding bump. A session of a removed (or missing) member is deleted and refused.
 */
export function validateSessionToken(db: Db, token: string | null | undefined, now: Date = new Date()): AuthSession | null {
  if (!token || token.length > MAX_TOKEN_LENGTH) return null;
  const id = hashToken(token);
  const row = db
    .select({
      expiresAt: sessions.expiresAt,
      lastSeenAt: sessions.lastSeenAt,
      memberId: sessions.memberId,
      memberName: householdMembers.displayName,
      memberRemovedAt: householdMembers.removedAt,
      memberRowId: householdMembers.id,
    })
    .from(sessions)
    .leftJoin(householdMembers, eq(householdMembers.id, sessions.memberId))
    .where(eq(sessions.id, id))
    .get();
  if (!row) return null;
  const memberGone = row.memberId !== null && (row.memberRowId === null || row.memberRemovedAt !== null);
  if (isSessionExpired(row, now) || memberGone) {
    db.delete(sessions).where(eq(sessions.id, id)).run();
    return null;
  }
  const actor: Actor =
    row.memberId === null ? OWNER_ACTOR : { kind: "member", memberId: row.memberId, displayName: row.memberName ?? "" };
  const slide = computeSessionSlide(row, now);
  if (slide) {
    db.update(sessions).set(slide).where(eq(sessions.id, id)).run();
    if (row.memberId !== null) {
      db.update(householdMembers).set({ lastSeenAt: now }).where(eq(householdMembers.id, row.memberId)).run();
    }
    return { sessionId: id, expiresAt: slide.expiresAt, actor };
  }
  return { sessionId: id, expiresAt: row.expiresAt, actor };
}

/**
 * Read-only check used by the proxy: the token's SHA-256 names an unexpired session row of the owner
 * or of a current (not removed) member. Never writes (no sliding bump, no delete), so it is safe to
 * run on every request.
 */
export function isSessionTokenValid(db: Db, token: string | null | undefined, now: Date = new Date()): boolean {
  if (!token || token.length > MAX_TOKEN_LENGTH) return false;
  const row = db
    .select({ expiresAt: sessions.expiresAt, memberId: sessions.memberId, memberRowId: householdMembers.id, removedAt: householdMembers.removedAt })
    .from(sessions)
    .leftJoin(householdMembers, eq(householdMembers.id, sessions.memberId))
    .where(eq(sessions.id, hashToken(token)))
    .get();
  if (!row || isSessionExpired(row, now)) return false;
  return row.memberId === null || (row.memberRowId !== null && row.removedAt === null);
}

export function deleteSessionByToken(db: Db, token: string): void {
  if (!token || token.length > MAX_TOKEN_LENGTH) return;
  db.delete(sessions).where(eq(sessions.id, hashToken(token))).run();
}

export function deleteExpiredSessions(db: Db, now: Date = new Date()): void {
  db.delete(sessions).where(lt(sessions.expiresAt, now)).run();
}

/** Signs everybody out (owner and members). */
export function deleteAllSessions(db: Db): void {
  db.delete(sessions).run();
}

/**
 * Signs one person out everywhere (e.g. after their password change), optionally keeping the
 * session id given (the browser that made the change). `memberId` null = the owner.
 */
export function deleteSessionsFor(db: Db, memberId: number | null, opts: { exceptSessionId?: string } = {}): void {
  const who = memberId === null ? isNull(sessions.memberId) : eq(sessions.memberId, memberId);
  db.delete(sessions)
    .where(opts.exceptSessionId ? and(who, ne(sessions.id, opts.exceptSessionId)) : who)
    .run();
}
