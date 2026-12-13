import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { loginAttempts } from "@/db/schema/auth";
import { DAY_MS, MINUTE_MS } from "../constants";
import {
  DEFAULT_RATE_LIMIT,
  beginAttempt,
  checkRateLimit,
  decideFromFailures,
  formatRetryAfter,
  markAttemptSucceeded,
  memberAttemptTarget,
  ownerAttemptTarget,
  recordAttempt,
  unknownNameAttemptTarget,
} from "../rate-limit";
import { createTestDb } from "./test-db";

const t0 = new Date("2026-12-01T12:00:00Z");
const at = (ms: number) => new Date(t0.getTime() + ms);

describe("decideFromFailures", () => {
  it("allows below the limit", () => {
    expect(decideFromFailures([1, 2, 3, 4], 5, 1000, 10)).toEqual({ allowed: true });
  });

  it("blocks at the limit until the oldest counted failure ages out", () => {
    expect(decideFromFailures([0, 100, 200, 300, 400], 5, 1000, 500)).toEqual({ allowed: false, retryAfterMs: 1000 });
    expect(decideFromFailures([0, 1_000, 2_000, 3_000, 4_000, 5_000], 5, 10_000, 6_000)).toEqual({
      allowed: false,
      retryAfterMs: 5_000,
    });
  });
});

describe("checkRateLimit", () => {
  let db: Db;
  beforeEach(async () => {
    db = (await createTestDb()).db;
  });

  const fail = (ip: string, when: Date, kind: "password" | "passkey" | "setup" = "password") =>
    recordAttempt(db, { ip, kind, success: false, now: when });

  it("allows 5 failures per IP per 15 minutes, then blocks", () => {
    for (let i = 0; i < 4; i++) fail("1.1.1.1", at(i * MINUTE_MS));
    expect(checkRateLimit(db, { ip: "1.1.1.1", kind: "password", now: at(5 * MINUTE_MS) }).allowed).toBe(true);
    fail("1.1.1.1", at(5 * MINUTE_MS));
    const blocked = checkRateLimit(db, { ip: "1.1.1.1", kind: "password", now: at(6 * MINUTE_MS) });
    expect(blocked).toEqual({ allowed: false, retryAfterMs: 9 * MINUTE_MS });
  });

  it("unblocks once failures leave the window", () => {
    for (let i = 0; i < 5; i++) fail("1.1.1.1", at(i * 1000));
    expect(checkRateLimit(db, { ip: "1.1.1.1", kind: "password", now: at(15 * MINUTE_MS) }).allowed).toBe(true);
  });

  it("counts each kind separately toward the per-IP limit", () => {
    for (let i = 0; i < 5; i++) recordAttempt(db, { ip: "1.1.1.1", kind: "join", success: false, now: at(i) });
    for (let i = 0; i < 4; i++) fail("1.1.1.1", at(10 + i), "passkey");
    expect(checkRateLimit(db, { ip: "1.1.1.1", kind: "join", now: at(20) }).allowed).toBe(false);
    // Invite probing and passkey failures don't block password, passkey or setup attempts.
    expect(checkRateLimit(db, { ip: "1.1.1.1", kind: "passkey", now: at(20) }).allowed).toBe(true);
    expect(checkRateLimit(db, { ip: "1.1.1.1", kind: "password", target: ownerAttemptTarget(), now: at(20) }).allowed).toBe(true);
    expect(checkRateLimit(db, { ip: "1.1.1.1", kind: "setup", now: at(20) }).allowed).toBe(true);
  });

  it("counts password failures per target account", () => {
    const owner = ownerAttemptTarget();
    const alex = memberAttemptTarget(1);
    for (let i = 0; i < 5; i++) recordAttempt(db, { ip: "1.1.1.1", kind: "password", target: alex, success: false, now: at(i) });
    expect(checkRateLimit(db, { ip: "1.1.1.1", kind: "password", target: alex, now: at(10) }).allowed).toBe(false);
    expect(checkRateLimit(db, { ip: "1.1.1.1", kind: "password", target: owner, now: at(10) }).allowed).toBe(true);
    // Every unknown name has its own bucket too (so the limiter can't tell which names exist).
    expect(unknownNameAttemptTarget("Bob ")).toBe(unknownNameAttemptTarget("bob"));
    expect(unknownNameAttemptTarget("bob")).not.toBe(unknownNameAttemptTarget("bobby"));
  });

  it("a success clears only failures of the same kind and target", () => {
    const owner = ownerAttemptTarget();
    const alex = memberAttemptTarget(1);
    for (let i = 0; i < 4; i++) recordAttempt(db, { ip: "1.1.1.1", kind: "password", target: owner, success: false, now: at(i) });
    recordAttempt(db, { ip: "1.1.1.1", kind: "password", target: alex, success: true, now: at(10) });
    recordAttempt(db, { ip: "1.1.1.1", kind: "passkey", success: true, now: at(11) });
    recordAttempt(db, { ip: "1.1.1.1", kind: "join", success: true, now: at(12) });
    recordAttempt(db, { ip: "1.1.1.1", kind: "password", target: owner, success: false, now: at(20) });
    expect(checkRateLimit(db, { ip: "1.1.1.1", kind: "password", target: owner, now: at(30) }).allowed).toBe(false);
    recordAttempt(db, { ip: "2.2.2.2", kind: "password", target: owner, success: true, now: at(31) });
    expect(checkRateLimit(db, { ip: "1.1.1.1", kind: "password", target: owner, now: at(32) }).allowed).toBe(false);
  });

  it("does not punish other IPs", () => {
    for (let i = 0; i < 5; i++) fail("1.1.1.1", at(i));
    expect(checkRateLimit(db, { ip: "2.2.2.2", kind: "password", now: at(10) }).allowed).toBe(true);
  });

  it("a success from the IP clears its earlier failures", () => {
    for (let i = 0; i < 4; i++) fail("1.1.1.1", at(i));
    recordAttempt(db, { ip: "1.1.1.1", kind: "password", success: true, now: at(10) });
    fail("1.1.1.1", at(20));
    expect(checkRateLimit(db, { ip: "1.1.1.1", kind: "password", now: at(30) }).allowed).toBe(true);
  });

  it("applies a global cap across IPs to password attempts only", () => {
    for (let i = 0; i < DEFAULT_RATE_LIMIT.globalMaxFailures; i++) fail(`10.0.${Math.floor(i / 200)}.${i % 200}`, at(i));
    const fresh = { ip: "203.0.113.50", now: at(1000) };
    expect(checkRateLimit(db, { ...fresh, kind: "password" }).allowed).toBe(false);
    // Setup is per-IP only (SETUP_TOKEN is 256-bit), so a flood can't block first-run setup.
    expect(checkRateLimit(db, { ...fresh, kind: "setup" }).allowed).toBe(true);
    // Passkeys stay usable during a password-spraying flood.
    expect(checkRateLimit(db, { ...fresh, kind: "passkey" }).allowed).toBe(true);
  });

  it("does not count setup failures toward the global cap", () => {
    for (let i = 0; i < DEFAULT_RATE_LIMIT.globalMaxFailures; i++) fail(`10.2.0.${i}`, at(i), "setup");
    expect(checkRateLimit(db, { ip: "203.0.113.50", kind: "password", now: at(1000) }).allowed).toBe(true);
  });

  it("exempts a known device from the global cap, but not from the per-IP limit", () => {
    for (let i = 0; i < DEFAULT_RATE_LIMIT.globalMaxFailures; i++) fail(`10.0.0.${i}`, at(i));
    const owner = { ip: "203.0.113.50", kind: "password" as const, now: at(1000) };
    expect(checkRateLimit(db, owner).allowed).toBe(false);
    expect(checkRateLimit(db, { ...owner, knownDevice: true }).allowed).toBe(true);

    // The same known device still gets the normal 5-per-IP limit.
    for (let i = 0; i < DEFAULT_RATE_LIMIT.perIpMaxFailures; i++) fail("203.0.113.50", at(2000 + i));
    expect(checkRateLimit(db, { ...owner, knownDevice: true, now: at(3000) }).allowed).toBe(false);
  });

  it("does not count passkey failures toward the global cap", () => {
    for (let i = 0; i < DEFAULT_RATE_LIMIT.globalMaxFailures; i++) fail(`10.1.0.${i}`, at(i), "passkey");
    expect(checkRateLimit(db, { ip: "203.0.113.50", kind: "password", now: at(1000) }).allowed).toBe(true);
  });

  it("beginAttempt records a pending failure before the caller awaits, so concurrent attempts are counted", () => {
    // Five requests pass the gate back to back with no verification finished yet...
    const gates = Array.from({ length: 5 }, () => beginAttempt(db, { ip: "1.1.1.1", kind: "password", now: at(0) }));
    expect(gates.every((g) => g.allowed)).toBe(true);
    // ...so the sixth concurrent request is already refused.
    expect(beginAttempt(db, { ip: "1.1.1.1", kind: "password", now: at(1) }).allowed).toBe(false);
    expect(db.select().from(loginAttempts).all().every((r) => r.success === false)).toBe(true);
  });

  it("markAttemptSucceeded flips the pending row to a success, which clears the IP's failures", () => {
    for (let i = 0; i < 4; i++) fail("1.1.1.1", at(i));
    const gate = beginAttempt(db, { ip: "1.1.1.1", kind: "password", now: at(10) });
    if (!gate.allowed) throw new Error("expected allowed");
    markAttemptSucceeded(db, gate.attemptId);
    expect(db.select().from(loginAttempts).all().filter((r) => r.success)).toHaveLength(1);
    fail("1.1.1.1", at(20));
    expect(checkRateLimit(db, { ip: "1.1.1.1", kind: "password", now: at(30) }).allowed).toBe(true);
  });

  it("beginAttempt honours the known-device exemption", () => {
    for (let i = 0; i < DEFAULT_RATE_LIMIT.globalMaxFailures; i++) fail(`10.0.0.${i}`, at(i));
    expect(beginAttempt(db, { ip: "203.0.113.50", kind: "password", now: at(1000) }).allowed).toBe(false);
    expect(beginAttempt(db, { ip: "203.0.113.50", kind: "password", knownDevice: true, now: at(1000) }).allowed).toBe(true);
  });

  it("prunes attempts older than a day", () => {
    fail("1.1.1.1", at(0));
    fail("1.1.1.1", at(DAY_MS + 1));
    expect(db.select().from(loginAttempts).all()).toHaveLength(1);
  });

  it("formats the wait for humans", () => {
    expect(formatRetryAfter(1000)).toBe("a minute");
    expect(formatRetryAfter(9 * MINUTE_MS)).toBe("9 minutes");
    expect(formatRetryAfter(9 * MINUTE_MS + 1)).toBe("10 minutes");
  });
});
