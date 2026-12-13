import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { sessions } from "@/db/schema/auth";
import type { Db } from "@/db/client";
import { DAY_MS, HOUR_MS, MINUTE_MS, SESSION_TTL_MS } from "../constants";
import {
  computeSessionSlide,
  createSession,
  deleteSessionByToken,
  isSessionExpired,
  isSessionTokenValid,
  validateSessionToken,
} from "../session-store";
import { hashToken } from "../tokens";
import { createTestDb } from "./test-db";

const t0 = new Date("2026-12-01T12:00:00Z");
const at = (ms: number) => new Date(t0.getTime() + ms);

describe("sliding expiry (pure)", () => {
  it("does not bump within an hour of last_seen", () => {
    expect(computeSessionSlide({ lastSeenAt: t0 }, at(59 * MINUTE_MS))).toBeNull();
  });

  it("bumps to now + 30 days once an hour has passed", () => {
    const now = at(HOUR_MS);
    expect(computeSessionSlide({ lastSeenAt: t0 }, now)).toEqual({
      lastSeenAt: now,
      expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
    });
  });

  it("treats the expiry instant as expired", () => {
    expect(isSessionExpired({ expiresAt: t0 }, t0)).toBe(true);
    expect(isSessionExpired({ expiresAt: at(1) }, t0)).toBe(false);
  });
});

describe("session store", () => {
  let db: Db;
  beforeEach(async () => {
    db = (await createTestDb()).db;
  });

  it("stores only the SHA-256 of the token", () => {
    const { token, session } = createSession(db, { userAgent: "test-agent", now: t0 });
    const rows = db.select().from(sessions).all();
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(hashToken(token));
    expect(rows[0].id).not.toContain(token);
    expect(session).toEqual({ sessionId: hashToken(token), expiresAt: at(SESSION_TTL_MS), actor: { kind: "owner" } });
    expect(rows[0].userAgent).toBe("test-agent");
  });

  it("validates a fresh token without writing", () => {
    const { token } = createSession(db, { now: t0 });
    const result = validateSessionToken(db, token, at(10 * MINUTE_MS));
    expect(result?.expiresAt).toEqual(at(SESSION_TTL_MS));
    expect(db.select().from(sessions).get()?.lastSeenAt).toEqual(t0);
  });

  it("slides the expiry at most once per hour", () => {
    const { token } = createSession(db, { now: t0 });
    const later = at(2 * DAY_MS);
    expect(validateSessionToken(db, token, later)?.expiresAt).toEqual(new Date(later.getTime() + SESSION_TTL_MS));
    const row = db.select().from(sessions).get();
    expect(row?.lastSeenAt).toEqual(later);
    // 30 minutes later: no further write.
    validateSessionToken(db, token, new Date(later.getTime() + 30 * MINUTE_MS));
    expect(db.select().from(sessions).get()?.lastSeenAt).toEqual(later);
  });

  it("keeps an active session alive past the original 30 days", () => {
    const { token } = createSession(db, { now: t0 });
    for (let day = 20; day <= 80; day += 20) {
      expect(validateSessionToken(db, token, at(day * DAY_MS))).not.toBeNull();
    }
  });

  it("rejects and deletes an expired session", () => {
    const { token } = createSession(db, { now: t0 });
    expect(validateSessionToken(db, token, at(SESSION_TTL_MS))).toBeNull();
    expect(db.select().from(sessions).where(eq(sessions.id, hashToken(token))).get()).toBeUndefined();
  });

  it("rejects unknown, empty and oversized tokens", () => {
    createSession(db, { now: t0 });
    expect(validateSessionToken(db, "nope", t0)).toBeNull();
    expect(validateSessionToken(db, "", t0)).toBeNull();
    expect(validateSessionToken(db, undefined, t0)).toBeNull();
    expect(validateSessionToken(db, "x".repeat(10_000), t0)).toBeNull();
  });

  it("isSessionTokenValid is a read-only hash + expiry check", () => {
    const { token } = createSession(db, { now: t0 });
    expect(isSessionTokenValid(db, token, at(2 * DAY_MS))).toBe(true);
    // No sliding bump, unlike validateSessionToken.
    expect(db.select().from(sessions).get()?.lastSeenAt).toEqual(t0);
    expect(isSessionTokenValid(db, token, at(SESSION_TTL_MS))).toBe(false);
    // ...and no delete of the expired row either.
    expect(db.select().from(sessions).all()).toHaveLength(1);
    expect(isSessionTokenValid(db, "junk", t0)).toBe(false);
    expect(isSessionTokenValid(db, undefined, t0)).toBe(false);
    expect(isSessionTokenValid(db, "x".repeat(10_000), t0)).toBe(false);
  });

  it("logout deletes the row", () => {
    const { token } = createSession(db, { now: t0 });
    deleteSessionByToken(db, token);
    expect(validateSessionToken(db, token, t0)).toBeNull();
    expect(db.select().from(sessions).all()).toHaveLength(0);
  });

  it("prunes expired sessions when a new one is created", () => {
    createSession(db, { now: t0 });
    createSession(db, { now: at(SESSION_TTL_MS + DAY_MS) });
    expect(db.select().from(sessions).all()).toHaveLength(1);
  });
});
