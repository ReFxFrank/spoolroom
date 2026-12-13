import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { authChallenges } from "@/db/schema/auth";
import { CHALLENGE_TTL_MS } from "../constants";
import {
  MAX_PENDING_CHALLENGES_PER_GROUP,
  MAX_PENDING_CHALLENGES_PER_IP,
  MAX_STORED_CHALLENGES,
  consumeChallenge,
  pendingChallengeCount,
  pendingChallengeCountForGroup,
  pendingChallengeCountForIp,
  storeChallenge,
} from "../challenges";
import { ipGroupKey } from "../client-ip";
import { createOwner, getOwner, ownerExists } from "../owner";
import {
  countPasskeys,
  defaultPasskeyNickname,
  deletePasskey,
  getCredential,
  listPasskeys,
  passkeyNicknameSchema,
  recordPasskeyUse,
  renamePasskey,
  savePasskey,
} from "../passkeys";
import { createTestDb } from "./test-db";

const t0 = new Date("2026-12-01T12:00:00Z");

describe("owner", () => {
  let db: Db;
  beforeEach(async () => {
    db = (await createTestDb()).db;
  });

  it("can be created exactly once", () => {
    expect(ownerExists(db)).toBe(false);
    expect(createOwner(db, { passwordHash: "$argon2id$first", now: t0 })).toBe(true);
    expect(createOwner(db, { passwordHash: "$argon2id$second", now: t0 })).toBe(false);
    const owner = getOwner(db);
    expect(owner?.passwordHash).toBe("$argon2id$first");
    expect(owner?.webauthnUserId).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("rejects a second row even with a different id at the SQL level", async () => {
    const { sqlite } = await createTestDb();
    expect(() =>
      sqlite.exec("INSERT INTO owner (id, password_hash, webauthn_user_id, created_at, updated_at) VALUES (2, 'x', 'y', 0, 0)"),
    ).toThrow(/CHECK constraint/);
  });
});

describe("challenges", () => {
  let db: Db;
  beforeEach(async () => {
    db = (await createTestDb()).db;
  });

  it("can be consumed once", () => {
    const id = storeChallenge(db, { challenge: "abc", purpose: "authenticate", ip: "1.1.1.1", now: t0 });
    expect(pendingChallengeCount(db, t0)).toBe(1);
    expect(consumeChallenge(db, { id, purpose: "authenticate", now: t0 })).toBe("abc");
    expect(consumeChallenge(db, { id, purpose: "authenticate", now: t0 })).toBeNull();
  });

  it("is burned by a purpose mismatch", () => {
    const id = storeChallenge(db, { challenge: "abc", purpose: "register", ip: "1.1.1.1", now: t0 });
    expect(consumeChallenge(db, { id, purpose: "authenticate", now: t0 })).toBeNull();
    expect(consumeChallenge(db, { id, purpose: "register", now: t0 })).toBeNull();
  });

  it("expires after five minutes", () => {
    const id = storeChallenge(db, { challenge: "abc", purpose: "register", ip: "1.1.1.1", now: t0 });
    expect(consumeChallenge(db, { id, purpose: "register", now: new Date(t0.getTime() + CHALLENGE_TTL_MS) })).toBeNull();
  });

  it("prunes expired rows on insert", () => {
    storeChallenge(db, { challenge: "old", purpose: "register", ip: "1.1.1.1", now: t0 });
    storeChallenge(db, { challenge: "new", purpose: "register", ip: "1.1.1.1", now: new Date(t0.getTime() + 2 * CHALLENGE_TTL_MS) });
    expect(db.select().from(authChallenges).all().map((r) => r.challenge)).toEqual(["new"]);
  });

  it("caps unexpired challenges per IP without affecting other IPs", () => {
    const issue = (ip: string, now = t0) =>
      storeChallenge(db, { challenge: "c", purpose: "authenticate", ip, maxPerIp: MAX_PENDING_CHALLENGES_PER_IP, now });
    for (let i = 0; i < MAX_PENDING_CHALLENGES_PER_IP; i++) expect(issue("6.6.6.6")).not.toBeNull();
    // The flooding IP is refused...
    expect(issue("6.6.6.6")).toBeNull();
    expect(pendingChallengeCountForIp(db, "6.6.6.6", t0)).toBe(MAX_PENDING_CHALLENGES_PER_IP);
    // ...while the owner's IP still gets a challenge.
    expect(issue("203.0.113.7")).not.toBeNull();
    // Once the flood's challenges expire, that IP may try again.
    expect(issue("6.6.6.6", new Date(t0.getTime() + CHALLENGE_TTL_MS + 1))).not.toBeNull();
  });

  it("has no global rejection: many IPs can each hold their quota", () => {
    for (let ip = 0; ip < 60; ip++) {
      for (let i = 0; i < MAX_PENDING_CHALLENGES_PER_IP; i++) {
        storeChallenge(db, { challenge: "c", purpose: "authenticate", ip: `10.${ip}.0.1`, maxPerIp: MAX_PENDING_CHALLENGES_PER_IP, now: t0 });
      }
    }
    expect(pendingChallengeCount(db, t0)).toBe(600); // more than the old global cap of 500
    expect(storeChallenge(db, { challenge: "owner", purpose: "authenticate", ip: "203.0.113.7", maxPerIp: 10, now: t0 })).not.toBeNull();
  });

  it("caps a network block so one attacker cannot rotate through their /64s", () => {
    const issue = (ip: string) =>
      storeChallenge(db, {
        challenge: "c",
        purpose: "authenticate",
        ip,
        maxPerIp: MAX_PENDING_CHALLENGES_PER_IP,
        maxPerGroup: MAX_PENDING_CHALLENGES_PER_GROUP,
        now: t0,
      });
    // Rotate /64s inside one /48: each /64 stays under its own cap, but the /48 fills up.
    let issued = 0;
    for (let n = 0; n < 20; n++) {
      for (let i = 0; i < MAX_PENDING_CHALLENGES_PER_IP; i++) if (issue(`2001:db8:1:${n.toString(16)}::/64`)) issued++;
    }
    expect(issued).toBe(MAX_PENDING_CHALLENGES_PER_GROUP);
    expect(pendingChallengeCountForGroup(db, "2001:db8:1::/48", t0)).toBe(MAX_PENDING_CHALLENGES_PER_GROUP);
    // A different /48 is unaffected.
    expect(issue("2001:db8:2:0::/64")).not.toBeNull();
  });

  it("never evicts an in-flight challenge; at the ceiling strangers are refused and known devices pass", () => {
    const owner = storeChallenge(db, { challenge: "owner", purpose: "authenticate", ip: "203.0.113.7", now: t0 });
    expect(owner).not.toBeNull();
    // Fill the table to the untrusted ceiling from many distinct networks (raw insert keeps the test fast).
    const rows = Array.from({ length: MAX_STORED_CHALLENGES }, (_, i) => ({
      id: `flood-${i}`,
      challenge: "x",
      purpose: "authenticate" as const,
      ip: `10.${i >> 8}.${i & 255}.1`,
      ipGroup: ipGroupKey(`10.${i >> 8}.${i & 255}.1`),
      expiresAt: new Date(t0.getTime() + CHALLENGE_TTL_MS),
    }));
    for (let i = 0; i < rows.length; i += 500) db.insert(authChallenges).values(rows.slice(i, i + 500)).run();

    // A stranger is refused rather than pushing anything out...
    expect(storeChallenge(db, { challenge: "s", purpose: "authenticate", ip: "198.51.100.9", now: t0 })).toBeNull();
    // ...the owner's in-flight challenge is still there and consumable...
    expect(consumeChallenge(db, { id: owner, purpose: "authenticate", now: t0 })).toBe("owner");
    // ...and a known device still gets a new challenge.
    expect(
      storeChallenge(db, { challenge: "known", purpose: "authenticate", ip: "198.51.100.9", trusted: true, now: t0 }),
    ).not.toBeNull();
  });

  it("stores the IP key on the row", () => {
    const id = storeChallenge(db, { challenge: "abc", purpose: "authenticate", ip: "2001:db8:1:2::/64", now: t0 });
    expect(db.select().from(authChallenges).get()).toMatchObject({ id, ip: "2001:db8:1:2::/64", ipGroup: "2001:db8:1::/48" });
  });

  it("ignores missing ids", () => {
    expect(consumeChallenge(db, { id: undefined, purpose: "register" })).toBeNull();
    expect(consumeChallenge(db, { id: "", purpose: "register" })).toBeNull();
  });
});

describe("passkeys", () => {
  let db: Db;
  beforeEach(async () => {
    db = (await createTestDb()).db;
  });

  const add = (id: string, nickname: string, now = t0) =>
    savePasskey(db, {
      id,
      publicKey: new Uint8Array([1, 2, 3, 4]),
      counter: 0,
      transports: ["internal", "hybrid"],
      deviceType: "multiDevice",
      backedUp: true,
      nickname,
      now,
    });

  it("stores, lists, renames and deletes", () => {
    add("cred-a", "iPhone passkey");
    add("cred-b", "Windows passkey", new Date(t0.getTime() + 1000));
    expect(countPasskeys(db)).toBe(2);
    expect(listPasskeys(db).map((p) => p.nickname)).toEqual(["iPhone passkey", "Windows passkey"]);
    expect(listPasskeys(db)[0]).toEqual({
      id: "cred-a",
      nickname: "iPhone passkey",
      deviceType: "multiDevice",
      backedUp: true,
      transports: ["internal", "hybrid"],
      createdAt: t0.toISOString(),
      lastUsedAt: null,
    });
    expect(Buffer.from(getCredential(db, "cred-a")!.publicKey)).toEqual(Buffer.from([1, 2, 3, 4]));

    expect(renamePasskey(db, "cred-a", "Phone")?.nickname).toBe("Phone");
    expect(renamePasskey(db, "missing", "x")).toBeNull();

    expect(deletePasskey(db, "cred-a")).toBe(true);
    expect(deletePasskey(db, "cred-a")).toBe(false);
    expect(countPasskeys(db)).toBe(1);
  });

  it("returns null instead of throwing for a duplicate credential id (registration race)", () => {
    expect(add("cred-a", "First")).not.toBeNull();
    expect(add("cred-a", "Second")).toBeNull();
    expect(countPasskeys(db)).toBe(1);
    expect(getCredential(db, "cred-a")?.nickname).toBe("First");
  });

  it("records use", () => {
    add("cred-a", "Key");
    const used = new Date(t0.getTime() + 5000);
    recordPasskeyUse(db, "cred-a", { counter: 7, backedUp: false, now: used });
    const row = getCredential(db, "cred-a")!;
    expect(row.counter).toBe(7);
    expect(row.backedUp).toBe(false);
    expect(row.lastUsedAt).toEqual(used);
  });

  it("validates nicknames", () => {
    expect(passkeyNicknameSchema.safeParse("  Phone  ").data).toBe("Phone");
    expect(passkeyNicknameSchema.safeParse("   ").success).toBe(false);
    expect(passkeyNicknameSchema.safeParse("x".repeat(65)).success).toBe(false);
  });

  it("derives a default nickname from the user agent", () => {
    expect(defaultPasskeyNickname("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)")).toBe("iPhone passkey");
    expect(defaultPasskeyNickname("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140")).toBe("Windows passkey");
    expect(defaultPasskeyNickname(null)).toBe("Passkey");
  });
});
