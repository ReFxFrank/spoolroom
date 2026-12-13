// TV pairing lifecycle (src/lib/tv/pairing.ts) on a real migrated database: start, poll pending,
// approve, the token exactly once, later polls expired, expiry, decline, the wrong-code throttle,
// revoke -> no access, unpair, and that no plaintext token or poll token is ever stored.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loginAttempts } from "@/db/schema/auth";
import { TV_PAIR_ALPHABET as SCHEMA_ALPHABET, tvDevices, tvPairings } from "@/db/schema/tv";
import { hashToken } from "@/lib/auth/tokens";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { formatPairCode, normalizePairCode, TV_PAIR_ALPHABET } from "../codes";
import {
  APPROVED_PICKUP_GRACE_MS,
  approvePairing,
  authenticateTvToken,
  BAD_CODE_FORMAT_MESSAGE,
  cancelPendingPairings,
  checkCodeThrottle,
  countPendingPairings,
  declinePairing,
  LAST_SEEN_THROTTLE_MS,
  listTvs,
  lookupPairing,
  MAX_PENDING_PER_GROUP,
  MAX_PENDING_PER_IP,
  MAX_PENDING_TOTAL,
  MIN_POLL_GAP_MS,
  PAIRING_TTL_MS,
  pollPairing,
  renameTv,
  revokeTv,
  startPairing,
  TV_CODE_LIMIT,
  TvError,
  UNKNOWN_CODE_MESSAGE,
  unpairTv,
  type StartPairingResult,
} from "../pairing";

const T0 = 1_800_000_000_000;
const OWNER = { ip: "198.51.100.20", sessionKey: "owner-session-1" };
const TV_IP = "203.0.113.50";

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
});
afterEach(() => t.close());

function start(body: unknown = { deviceName: "Bedroom Roku TV", deviceModel: "Roku TV (7000X)", deviceId: "dev-1" }, now = T0, ip = TV_IP) {
  const r = startPairing(t.db, body, { ip, now });
  if (!r.ok) throw new Error(`start failed: ${r.message}`);
  return r as Extract<StartPairingResult, { ok: true }>;
}

/** Start, approve and pick up the token (the whole happy path). */
function pairTv(deviceId = "dev-1", now = T0) {
  const s = start({ deviceName: "Bedroom Roku TV", deviceModel: "Roku TV (7000X)", deviceId }, now);
  const tv = approvePairing(t.db, { code: s.pairCode }, OWNER, { now: now + 1000 });
  const poll = pollPairing(t.db, s.pollToken, { now: now + 6000 });
  if (poll.status !== "approved") throw new Error(`poll answered ${poll.status}`);
  return { start: s, tv, token: poll.token };
}

describe("codes", () => {
  it("the alphabet matches the SQL CHECK and the contract", () => {
    expect(TV_PAIR_ALPHABET).toBe(SCHEMA_ALPHABET);
    expect(TV_PAIR_ALPHABET).toBe("ACDEFHJKMNPRTUVWXY3479");
    for (const ch of "0OQ1IL2Z5S6G8B") expect(TV_PAIR_ALPHABET).not.toContain(ch);
  });

  it("normalizes what Robin types: case, spaces, dashes; refuses look-alikes and wrong lengths", () => {
    expect(normalizePairCode("acd 479")).toBe("ACD479");
    expect(normalizePairCode(" ACD-479 ")).toBe("ACD479");
    expect(normalizePairCode("a c d 4 7 9")).toBe("ACD479");
    expect(normalizePairCode("ACD47")).toBeNull();
    expect(normalizePairCode("ACD4799")).toBeNull();
    expect(normalizePairCode("0CD479")).toBeNull();
    expect(normalizePairCode("ACD 4S9")).toBeNull();
    expect(normalizePairCode(42)).toBeNull();
    expect(formatPairCode("ACD479")).toBe("ACD 479");
  });
});

describe("pair/start", () => {
  it("returns a 6-character code, a poll token, about 10 minutes and a 5 s interval; stores only the hash", () => {
    const r = start();
    expect(r.pairCode).toMatch(new RegExp(`^[${TV_PAIR_ALPHABET}]{6}$`));
    expect(r.pollToken).toMatch(/^sptvp_[A-Za-z0-9_-]{43}$/);
    expect(r).toMatchObject({ expiresAt: T0 + PAIRING_TTL_MS, expiresInSec: 600, intervalMs: 5000 });
    const row = t.db.select().from(tvPairings).get()!;
    expect(row).toMatchObject({ status: "pending", deviceName: "Bedroom Roku TV", deviceModel: "Roku TV (7000X)", deviceId: "dev-1", ip: TV_IP });
    expect(row.pollTokenHash).toBe(hashToken(r.pollToken));
    expect(JSON.stringify(row)).not.toContain(r.pollToken);
  });

  it("validates the body like the contract (deviceName 1-100 required, model 100, id 128)", () => {
    expect(startPairing(t.db, {}, { ip: TV_IP })).toMatchObject({ ok: false, reason: "invalid" });
    expect(startPairing(t.db, { deviceName: "   " }, { ip: TV_IP })).toMatchObject({ ok: false, reason: "invalid" });
    expect(startPairing(t.db, { deviceName: "x".repeat(101) }, { ip: TV_IP })).toMatchObject({ ok: false, reason: "invalid" });
    expect(startPairing(t.db, { deviceName: "TV", deviceModel: "m".repeat(101) }, { ip: TV_IP })).toMatchObject({ ok: false, reason: "invalid" });
    expect(startPairing(t.db, { deviceName: "TV", deviceId: "d".repeat(129) }, { ip: TV_IP })).toMatchObject({ ok: false, reason: "invalid" });
    expect(startPairing(t.db, { deviceName: "TV\u0000\nRoku" }, { ip: TV_IP })).toMatchObject({ ok: true });
    expect(t.db.select().from(tvPairings).get()!.deviceName).toBe("TV Roku");
  });

  it("the same TV asking again gives up its older code; other TVs on one IP are capped", () => {
    const a = start({ deviceName: "TV", deviceId: "same" });
    const b = start({ deviceName: "TV", deviceId: "same" }, T0 + 1000);
    expect(pollPairing(t.db, a.pollToken, { now: T0 + 10_000 })).toEqual({ status: "expired" });
    expect(pollPairing(t.db, b.pollToken, { now: T0 + 10_000 })).toEqual({ status: "pending" });
    for (let i = 1; i < MAX_PENDING_PER_IP; i++) start({ deviceName: `TV ${i}` }, T0 + 2000 + i);
    expect(startPairing(t.db, { deviceName: "one too many" }, { ip: TV_IP, now: T0 + 3000 })).toMatchObject({ ok: false, reason: "busy" });
    // Another home (IP) still gets a code, and expired codes free the slots.
    expect(startPairing(t.db, { deviceName: "elsewhere" }, { ip: "192.0.2.1", now: T0 + 3000 })).toMatchObject({ ok: true });
    expect(startPairing(t.db, { deviceName: "later" }, { ip: TV_IP, now: T0 + PAIRING_TTL_MS + 5000 })).toMatchObject({ ok: true });
  });

  it("codes are unique among pending codes (many starts, no duplicates)", () => {
    const codes = new Set<string>();
    for (let i = 0; i < 40; i++) codes.add(start({ deviceName: `TV ${i}` }, T0 + i, `10.0.${i}.1`).pairCode);
    expect(codes.size).toBe(40);
  });
});

describe("the pending-code pool (review fix auth-1)", () => {
  it("caps a network block (IPv4 /24, IPv6 /48), not just one address or /64", () => {
    // One attacker with many IPv4 addresses in one /24: the block fills, the next address is refused.
    for (let i = 0; i < MAX_PENDING_PER_GROUP; i++) start({ deviceName: `spam ${i}` }, T0 + i, `198.18.7.${i + 1}`);
    expect(startPairing(t.db, { deviceName: "spam" }, { ip: "198.18.7.200", now: T0 + 100 })).toMatchObject({ ok: false, reason: "busy" });
    // IPv6: /64 keys inside one /48 share the block cap.
    for (let i = 0; i < MAX_PENDING_PER_GROUP; i++) start({ deviceName: `v6 ${i}` }, T0 + i, `2001:db8:aa:${i.toString(16)}::/64`);
    expect(startPairing(t.db, { deviceName: "v6" }, { ip: "2001:db8:aa:ff::/64", now: T0 + 100 })).toMatchObject({ ok: false, reason: "busy" });
    // The owner at home (another block) still gets a code.
    expect(startPairing(t.db, { deviceName: "Robin TV" }, { ip: TV_IP, now: T0 + 100 })).toMatchObject({ ok: true });
  });

  it("a full pool retires the oldest code of the busiest block instead of refusing everyone", () => {
    // Fill the pool from many blocks (8 codes each), all older than the owner's request.
    let n = 0;
    let oldest = "";
    for (let b = 0; n < MAX_PENDING_TOTAL; b++) {
      for (let i = 0; i < 8 && n < MAX_PENDING_TOTAL; i++, n++) {
        const r = start({ deviceName: `flood ${n}` }, T0 + n, `10.${b >> 8}.${b & 255}.${i + 1}`);
        if (n === 0) oldest = r.pollToken;
      }
    }
    expect(countPendingPairings(t.db, T0 + n)).toBe(MAX_PENDING_TOTAL);
    // The owner's TV gets a code; the oldest code of a busiest block (8 codes) made room.
    const robin = start({ deviceName: "Robin TV", deviceId: "robin" }, T0 + n + 1);
    expect(robin.pairCode).toMatch(/^[ACDEFHJKMNPRTUVWXY3479]{6}$/);
    expect(countPendingPairings(t.db, T0 + n + 1)).toBe(MAX_PENDING_TOTAL);
    expect(pollPairing(t.db, oldest, { now: T0 + n + 10_000 })).toEqual({ status: "expired" });
    expect(pollPairing(t.db, robin.pollToken, { now: T0 + n + 10_000 })).toEqual({ status: "pending" });
  });

  it("at the full pool, a request from the busiest block itself is refused", () => {
    for (let n = 0; n < MAX_PENDING_TOTAL; n++) {
      // Every block holds 1 code except 10.250.0.0/24, which holds MAX_PENDING_PER_GROUP - 1.
      const busy = n < MAX_PENDING_PER_GROUP - 1;
      start({ deviceName: `flood ${n}` }, T0 + n, busy ? `10.250.0.${n + 1}` : `10.${n >> 8}.${n & 255}.1`);
    }
    expect(startPairing(t.db, { deviceName: "more" }, { ip: "10.250.0.99", now: T0 + 5000 })).toMatchObject({ ok: false, reason: "busy" });
    expect(startPairing(t.db, { deviceName: "Robin TV" }, { ip: TV_IP, now: T0 + 5000 })).toMatchObject({ ok: true });
  });

  it("the owner cancels every waiting code at once; approved codes waiting for their TV stay", () => {
    const a = start({ deviceName: "A", deviceId: "a" });
    const b = start({ deviceName: "B", deviceId: "b" }, T0 + 1, "192.0.2.10");
    const c = start({ deviceName: "C", deviceId: "c" }, T0 + 2, "198.51.100.11");
    approvePairing(t.db, { code: c.pairCode }, OWNER, { now: T0 + 3 });
    expect(countPendingPairings(t.db, T0 + 4)).toBe(2);
    expect(cancelPendingPairings(t.db, { now: T0 + 5 })).toBe(2);
    expect(countPendingPairings(t.db, T0 + 6)).toBe(0);
    expect(pollPairing(t.db, a.pollToken, { now: T0 + 10_000 })).toEqual({ status: "expired" });
    expect(pollPairing(t.db, b.pollToken, { now: T0 + 10_000 })).toEqual({ status: "expired" });
    expect(pollPairing(t.db, c.pollToken, { now: T0 + 10_000 })).toMatchObject({ status: "approved" });
    expect(t.db.select().from(tvPairings).all().filter((p) => p.status === "declined")).toHaveLength(2);
  });
});

describe("the pairing lifecycle", () => {
  it("pending -> approve -> token exactly once -> expired; the TV token opens the dashboard", () => {
    const s = start();
    expect(pollPairing(t.db, s.pollToken, { now: T0 + 5000 })).toEqual({ status: "pending" });

    // Owner: look up (shows what the TV sent), then approve with a name.
    expect(lookupPairing(t.db, s.pairCode.toLowerCase(), OWNER, T0 + 6000)).toEqual({
      pairCode: s.pairCode,
      deviceName: "Bedroom Roku TV",
      deviceModel: "Roku TV (7000X)",
      expiresAt: T0 + PAIRING_TTL_MS,
    });
    const tv = approvePairing(t.db, { code: formatPairCode(s.pairCode), name: "Bedroom" }, OWNER, { now: T0 + 7000 });
    expect(tv).toMatchObject({ name: "Bedroom", model: "Roku TV (7000X)", status: "waiting", lastSeenAt: null });
    expect(listTvs(t.db, T0 + 7000).map((x) => x.status)).toEqual(["waiting"]);
    expect(t.db.select().from(tvDevices).get()!.tokenHash).toBeNull();

    const approved = pollPairing(t.db, s.pollToken, { now: T0 + 10_000 });
    expect(approved.status).toBe("approved");
    const token = (approved as { token: string }).token;
    expect(token).toMatch(/^sptv_[A-Za-z0-9_-]{43}$/);
    // Only the hash is stored, and the pairing is consumed: later polls read "expired".
    const row = t.db.select().from(tvDevices).get()!;
    expect(row.tokenHash).toBe(hashToken(token));
    expect(row.tokenIssuedAt).toBe(T0 + 10_000);
    const allRows = JSON.stringify([t.db.select().from(tvDevices).all(), t.db.select().from(tvPairings).all()]);
    expect(allRows).not.toContain(token);
    expect(allRows).not.toContain(s.pollToken);
    expect(t.db.select().from(tvPairings).get()).toMatchObject({ status: "consumed", consumedAt: T0 + 10_000, tvDeviceId: row.id });
    expect(pollPairing(t.db, s.pollToken, { now: T0 + 20_000 })).toEqual({ status: "expired" });
    expect(pollPairing(t.db, s.pollToken, { now: T0 + 30_000 })).toEqual({ status: "expired" });

    expect(authenticateTvToken(t.db, token, { now: T0 + 40_000, ip: TV_IP })).toMatchObject({ id: row.id, name: "Bedroom" });
    expect(listTvs(t.db, T0 + 40_000)).toEqual([
      { id: row.id, name: "Bedroom", model: "Roku TV (7000X)", pairedAt: T0 + 7000, lastSeenAt: T0 + 40_000, status: "active" },
    ]);
    // The code can't be used twice.
    expect(() => approvePairing(t.db, { code: s.pairCode }, OWNER, { now: T0 + 41_000 })).toThrow(UNKNOWN_CODE_MESSAGE);
  });

  it("polling faster than intervalMs / 2 is told to slow down (429)", () => {
    const s = start();
    expect(pollPairing(t.db, s.pollToken, { now: T0 + 1000 })).toEqual({ status: "pending" });
    expect(pollPairing(t.db, s.pollToken, { now: T0 + 1000 + MIN_POLL_GAP_MS - 1 })).toMatchObject({ status: "too_fast" });
    expect(pollPairing(t.db, s.pollToken, { now: T0 + 1000 + MIN_POLL_GAP_MS })).toEqual({ status: "pending" });
  });

  it("unknown and malformed poll tokens read expired", () => {
    expect(pollPairing(t.db, "nope")).toEqual({ status: "expired" });
    expect(pollPairing(t.db, `sptvp_${"A".repeat(43)}`)).toEqual({ status: "expired" });
    expect(pollPairing(t.db, undefined)).toEqual({ status: "expired" });
  });

  it("a code past its expiry reads expired and can't be approved", () => {
    const s = start();
    const later = T0 + PAIRING_TTL_MS + 1;
    expect(() => lookupPairing(t.db, s.pairCode, OWNER, later)).toThrow(UNKNOWN_CODE_MESSAGE);
    expect(pollPairing(t.db, s.pollToken, { now: later })).toEqual({ status: "expired" });
    expect(t.db.select().from(tvPairings).get()!.status).toBe("expired");
  });

  it("an approved code the TV never picks up ends after the grace period and its row goes away", () => {
    const s = start();
    approvePairing(t.db, { code: s.pairCode }, OWNER, { now: T0 + 1000 });
    const late = T0 + PAIRING_TTL_MS + APPROVED_PICKUP_GRACE_MS;
    expect(listTvs(t.db, late)).toEqual([]);
    expect(pollPairing(t.db, s.pollToken, { now: late })).toEqual({ status: "expired" });
    expect(t.db.select().from(tvDevices).get()).toMatchObject({ tokenHash: null, revokedReason: "unfinished" });
  });

  it("decline: the TV's next poll reads expired; nothing is created", () => {
    const s = start();
    expect(declinePairing(t.db, { code: s.pairCode }, OWNER, { now: T0 + 1000 })).toMatchObject({ deviceName: "Bedroom Roku TV" });
    expect(pollPairing(t.db, s.pollToken, { now: T0 + 6000 })).toEqual({ status: "expired" });
    expect(t.db.select().from(tvDevices).all()).toEqual([]);
    expect(t.db.select().from(tvPairings).get()!.status).toBe("declined");
  });

  it("revoked between approval and the poll: no token is handed out", () => {
    const s = start();
    const tv = approvePairing(t.db, { code: s.pairCode }, OWNER, { now: T0 + 1000 });
    revokeTv(t.db, tv.id, T0 + 2000);
    expect(pollPairing(t.db, s.pollToken, { now: T0 + 6000 })).toEqual({ status: "expired" });
    expect(t.db.select().from(tvDevices).get()!.tokenHash).toBeNull();
  });
});

describe("wrong codes", () => {
  it("a malformed code is explained and not counted; an unknown code is counted", () => {
    start();
    expect(() => lookupPairing(t.db, "12", OWNER, T0)).toThrow(BAD_CODE_FORMAT_MESSAGE);
    expect(t.db.select().from(loginAttempts).all()).toEqual([]);
    expect(() => lookupPairing(t.db, "XXXXXX", OWNER, T0)).toThrow(UNKNOWN_CODE_MESSAGE);
    expect(t.db.select().from(loginAttempts).all()).toMatchObject([{ kind: "tv_pair", ip: OWNER.ip, success: false }]);
  });

  it("10 wrong codes in 15 minutes block more tries from that IP and that session, even the right code", () => {
    const s = start();
    const wrong = s.pairCode === "AAAAAA" ? "CCCCCC" : "AAAAAA";
    for (let i = 0; i < TV_CODE_LIMIT.maxFailures; i++) {
      expect(() => approvePairing(t.db, { code: wrong }, OWNER, { now: T0 + i })).toThrow(UNKNOWN_CODE_MESSAGE);
    }
    const blocked = (() => {
      try {
        lookupPairing(t.db, s.pairCode, OWNER, T0 + 100);
        return null;
      } catch (e) {
        return e as TvError;
      }
    })();
    expect(blocked).toBeInstanceOf(TvError);
    expect(blocked).toMatchObject({ code: "throttled", field: "code" });
    expect(blocked!.message).toMatch(/Too many wrong codes/);
    // The same session from another IP is still blocked, and so is another session on this IP.
    expect(checkCodeThrottle(t.db, { ip: "192.0.2.99", sessionKey: OWNER.sessionKey }, T0 + 100).allowed).toBe(false);
    expect(checkCodeThrottle(t.db, { ip: OWNER.ip, sessionKey: "other-session" }, T0 + 100).allowed).toBe(false);
    expect(checkCodeThrottle(t.db, { ip: "192.0.2.99", sessionKey: "other-session" }, T0 + 100).allowed).toBe(true);
    // After the window a right code works again.
    const later = T0 + TV_CODE_LIMIT.windowMs + 10;
    const fresh = start({ deviceName: "Bedroom Roku TV" }, later);
    expect(lookupPairing(t.db, fresh.pairCode, OWNER, later + 1)).toMatchObject({ pairCode: fresh.pairCode });
  });
});

describe("paired TVs", () => {
  it("rename and revoke; a revoked token gets nothing", () => {
    const { tv, token } = pairTv();
    expect(renameTv(t.db, tv.id, "  Den TV ")).toMatchObject({ name: "Den TV" });
    expect(() => renameTv(t.db, tv.id, "")).toThrow(TvError);
    expect(() => renameTv(t.db, tv.id, "x".repeat(61))).toThrow(TvError);
    expect(authenticateTvToken(t.db, token, { now: T0 + 60_000 })).not.toBeNull();
    revokeTv(t.db, tv.id, T0 + 70_000);
    expect(authenticateTvToken(t.db, token, { now: T0 + 80_000 })).toBeNull();
    expect(listTvs(t.db, T0 + 80_000)).toEqual([]);
    expect(() => revokeTv(t.db, tv.id)).toThrow("That TV isn't paired anymore.");
    expect(() => renameTv(t.db, 9999, "x")).toThrow(TvError);
  });

  it("unpair (the TV itself) revokes its token; again is a no-op; junk tokens are refused", () => {
    const { token } = pairTv();
    expect(unpairTv(t.db, token, T0 + 60_000)).toBe(true);
    expect(unpairTv(t.db, token, T0 + 61_000)).toBe(false);
    expect(authenticateTvToken(t.db, token)).toBeNull();
    expect(t.db.select().from(tvDevices).get()).toMatchObject({ revokedAt: T0 + 60_000, revokedReason: "tv" });
    expect(unpairTv(t.db, "sptv_short")).toBe(false);
    expect(authenticateTvToken(t.db, `sptv_${"B".repeat(43)}`)).toBeNull();
    expect(authenticateTvToken(t.db, undefined)).toBeNull();
  });

  it("the same TV pairing again replaces its older row", () => {
    const first = pairTv("roku-abc", T0);
    const second = pairTv("roku-abc", T0 + 3_600_000);
    expect(authenticateTvToken(t.db, first.token)).toBeNull();
    expect(authenticateTvToken(t.db, second.token)).not.toBeNull();
    expect(t.db.select().from(tvDevices).all().map((d) => d.revokedReason)).toEqual(["replaced", null]);
    // Another TV (other device id) is untouched.
    const other = pairTv("roku-xyz", T0 + 7_200_000);
    expect(authenticateTvToken(t.db, second.token)).not.toBeNull();
    expect(authenticateTvToken(t.db, other.token)).not.toBeNull();
  });

  it("last_seen_at is written at most once a minute", () => {
    const { token, tv } = pairTv();
    const seen = () => t.db.select().from(tvDevices).get()!.lastSeenAt;
    authenticateTvToken(t.db, token, { now: T0 + 100_000, ip: TV_IP });
    expect(seen()).toBe(T0 + 100_000);
    authenticateTvToken(t.db, token, { now: T0 + 100_000 + LAST_SEEN_THROTTLE_MS - 1, ip: "192.0.2.5" });
    expect(seen()).toBe(T0 + 100_000);
    authenticateTvToken(t.db, token, { now: T0 + 100_000 + LAST_SEEN_THROTTLE_MS, ip: "192.0.2.5" });
    expect(seen()).toBe(T0 + 100_000 + LAST_SEEN_THROTTLE_MS);
    expect(t.db.select().from(tvDevices).get()).toMatchObject({ id: tv.id, lastIp: "192.0.2.5" });
  });
});
