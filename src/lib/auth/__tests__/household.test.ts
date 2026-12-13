// Household members and invites against a real migrated SQLite database: the invite lifecycle
// (create, use once, expire, revoke, reissue), joining, removal killing access at once, and the
// attribution names.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { householdInvites, householdMembers, knownDevices, sessions, webauthnCredentials } from "@/db/schema/auth";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { DAY_MS, HOUR_MS, INVITE_TTL_MS, MAX_PENDING_INVITES, MINUTE_MS } from "../constants";
import {
  HouseholdError,
  attributionName,
  attributionNames,
  canDeleteMemberPasskey,
  createInvite,
  findActiveMemberByLoginName,
  findUsableInvite,
  hasEverHadMembers,
  inviteNameConflict,
  saveOwnerDisplayName,
  inviteUrl,
  isOwnerLoginName,
  joinHousehold,
  listMembers,
  listPendingInvites,
  loginNameSchema,
  reissueInvite,
  removeMember,
  revokeInvite,
  setMemberPassword,
  type VerifiedPasskey,
} from "../household";
import { rememberDevice, isKnownDeviceToken } from "../known-device";
import { createOwner } from "../owner";
import { listPasskeys, savePasskey } from "../passkeys";
import { createSession, isSessionTokenValid, validateSessionToken } from "../session-store";
import { hashToken } from "../tokens";
import { setOwnerDisplayName } from "@/lib/inventory/settings";

const t0 = new Date("2026-12-12T15:00:00Z");
const at = (ms: number) => new Date(t0.getTime() + ms);

function passkey(id: string): VerifiedPasskey {
  return { id, publicKey: new Uint8Array([1, 2, 3]), counter: 0, transports: ["internal"], deviceType: "multiDevice", backedUp: true, nickname: "Phone" };
}

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
  createOwner(t.db, { passwordHash: "$argon2id$owner", now: t0 });
});
afterEach(() => t.close());

/** Invite + join with a password; returns the member. */
function addMember(displayName: string, loginName: string, now = t0) {
  const { token } = createInvite(t.db, { displayName, now });
  const result = joinHousehold(t.db, { token, loginName, passwordHash: "$argon2id$member", passkey: null, now });
  if (!result.ok) throw new Error(`join failed: ${JSON.stringify(result)}`);
  return result.member;
}

describe("invites", () => {
  it("issue a 32-byte token, store only its SHA-256 and expire after 24 hours", () => {
    const { token, invite } = createInvite(t.db, { displayName: "  Alex ", now: t0 });
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(invite.displayName).toBe("Alex");
    expect(invite.expiresAt).toBe(at(INVITE_TTL_MS).toISOString());
    const row = t.db.select().from(householdInvites).get()!;
    expect(row.tokenHash).toBe(hashToken(token));
    expect(JSON.stringify(row)).not.toContain(token);
    expect(row.webauthnUserId).toMatch(/^[A-Za-z0-9_-]{43}$/);

    expect(findUsableInvite(t.db, token, at(INVITE_TTL_MS - MINUTE_MS))?.id).toBe(row.id);
    expect(findUsableInvite(t.db, token, at(INVITE_TTL_MS))).toBeNull();
    expect(listPendingInvites(t.db, at(INVITE_TTL_MS + 1))).toEqual([]);
  });

  it("refuse junk, wrong and look-alike tokens with the same null", () => {
    const { token } = createInvite(t.db, { displayName: "Alex", now: t0 });
    for (const bad of [undefined, null, 42, "", "short", token + "x", token.slice(0, -1) + (token.endsWith("A") ? "B" : "A"), token.toUpperCase() === token ? token.toLowerCase() : token.toUpperCase()]) {
      expect(findUsableInvite(t.db, bad, t0)).toBeNull();
    }
  });

  it("can be revoked, and a revoked link never works again", () => {
    const { token, invite } = createInvite(t.db, { displayName: "Alex", now: t0 });
    expect(revokeInvite(t.db, invite.id, at(MINUTE_MS))).toBe(true);
    expect(revokeInvite(t.db, invite.id, at(2 * MINUTE_MS))).toBe(false);
    expect(findUsableInvite(t.db, token, at(2 * MINUTE_MS))).toBeNull();
    const join = joinHousehold(t.db, { token, loginName: "alex", passwordHash: "$argon2id$x", passkey: null, now: at(3 * MINUTE_MS) });
    expect(join).toEqual({ ok: false, reason: "invalid_invite" });
  });

  it("reissue: the old link stops working and the new one is a fresh 24 hours for the same name", () => {
    const first = createInvite(t.db, { displayName: "Alex", now: t0 });
    const second = reissueInvite(t.db, first.invite.id, at(HOUR_MS));
    expect(second.invite.displayName).toBe("Alex");
    expect(second.invite.expiresAt).toBe(at(HOUR_MS + INVITE_TTL_MS).toISOString());
    expect(findUsableInvite(t.db, first.token, at(HOUR_MS))).toBeNull();
    expect(findUsableInvite(t.db, second.token, at(HOUR_MS))).not.toBeNull();
    expect(listPendingInvites(t.db, at(HOUR_MS)).map((i) => i.id)).toEqual([second.invite.id]);
    expect(() => reissueInvite(t.db, first.invite.id, at(HOUR_MS))).toThrow(HouseholdError);
  });

  it("refuse a blank name, a current member's name and more than the open-invite cap", () => {
    expect(() => createInvite(t.db, { displayName: "   ", now: t0 })).toThrow(/Enter a name/);
    expect(() => createInvite(t.db, { displayName: "x".repeat(41), now: t0 })).toThrow(/40 characters/);
    addMember("Alex", "alex");
    expect(() => createInvite(t.db, { displayName: "ALEX", now: t0 })).toThrow(/already has an account/);
    for (let i = 0; i < MAX_PENDING_INVITES; i++) createInvite(t.db, { displayName: `Person ${i}`, now: t0 });
    expect(() => createInvite(t.db, { displayName: "One more", now: t0 })).toThrow(/open invites/);
    // Expired invites don't count against the cap.
    expect(createInvite(t.db, { displayName: "Tomorrow", now: at(DAY_MS + 1) }).invite.displayName).toBe("Tomorrow");
  });

  it("builds the join link from the app origin", () => {
    expect(inviteUrl("https://spoolroom.example", "tok")).toBe("https://spoolroom.example/join/tok");
    expect(inviteUrl("https://spoolroom.example/", "tok")).toBe("https://spoolroom.example/join/tok");
  });
});

describe("joining", () => {
  it("turns an invite into a member exactly once", () => {
    const { token, invite } = createInvite(t.db, { displayName: "Alex", now: t0 });
    const joined = joinHousehold(t.db, { token, loginName: " Alex42 ", passwordHash: "$argon2id$m", passkey: null, now: at(MINUTE_MS) });
    expect(joined.ok).toBe(true);
    if (!joined.ok) return;
    expect(joined.member).toMatchObject({ displayName: "Alex", loginName: "alex42", passwordHash: "$argon2id$m", removedAt: null });
    // The member takes over the user handle fixed on the invite, so a join-page passkey matches it.
    expect(joined.member.webauthnUserId).toBe(t.db.select().from(householdInvites).get()!.webauthnUserId);
    const used = t.db.select().from(householdInvites).where(eq(householdInvites.id, invite.id)).get()!;
    expect(used.usedAt).toEqual(at(MINUTE_MS));
    expect(used.usedByMemberId).toBe(joined.member.id);

    const again = joinHousehold(t.db, { token, loginName: "someoneelse", passwordHash: "$argon2id$m", passkey: null, now: at(2 * MINUTE_MS) });
    expect(again).toEqual({ ok: false, reason: "invalid_invite" });
    expect(t.db.select().from(householdMembers).all()).toHaveLength(1);
  });

  it("stores a join-page passkey as the member's", () => {
    const { token } = createInvite(t.db, { displayName: "Sam", now: t0 });
    const joined = joinHousehold(t.db, { token, loginName: "sam", passwordHash: null, passkey: passkey("cred-sam"), now: t0 });
    expect(joined.ok).toBe(true);
    if (!joined.ok) return;
    expect(listPasskeys(t.db, joined.member.id).map((p) => p.id)).toEqual(["cred-sam"]);
    expect(listPasskeys(t.db, null)).toEqual([]);
  });

  it("refuses a bad, reserved or taken sign-in name and a join with no credential, leaving the invite usable", () => {
    addMember("Alex", "alex");
    const { token } = createInvite(t.db, { displayName: "Sam", now: t0 });
    const tryJoin = (loginName: string, passwordHash: string | null = "$argon2id$m") =>
      joinHousehold(t.db, { token, loginName, passwordHash, passkey: null, now: t0 });
    expect(tryJoin("ab")).toMatchObject({ ok: false, field: "loginName" });
    expect(tryJoin("sam smith")).toMatchObject({ ok: false, field: "loginName" });
    expect(tryJoin("spoolroom")).toMatchObject({ ok: false, field: "loginName", message: expect.stringMatching(/reserved/) });
    expect(tryJoin("OWNER")).toMatchObject({ ok: false, field: "loginName" });
    expect(tryJoin("ALEX")).toMatchObject({ ok: false, field: "loginName", message: expect.stringMatching(/taken/) });
    expect(tryJoin("sam", null)).toMatchObject({ ok: false, field: "password" });
    expect(findUsableInvite(t.db, token, t0)).not.toBeNull();
    expect(tryJoin("sam").ok).toBe(true);
  });

  it("rolls back the member when the passkey is already registered", () => {
    savePasskey(t.db, { ...passkey("dup"), now: t0 });
    const { token } = createInvite(t.db, { displayName: "Sam", now: t0 });
    const joined = joinHousehold(t.db, { token, loginName: "sam", passwordHash: null, passkey: passkey("dup"), now: t0 });
    expect(joined).toMatchObject({ ok: false, field: "passkey" });
    expect(t.db.select().from(householdMembers).all()).toEqual([]);
    expect(findUsableInvite(t.db, token, t0)).not.toBeNull();
  });

  it("refuses a second open invite for the same name, and the owner's own name", () => {
    createInvite(t.db, { displayName: "Alex", now: t0 });
    expect(() => createInvite(t.db, { displayName: " alex ", now: t0 })).toThrow(/already has an open invite/);
    // The default owner name is "Owner"; once the owner sets "Your name", that one is taken instead.
    expect(() => createInvite(t.db, { displayName: "owner", now: t0 })).toThrow(/your own name/);
    setOwnerDisplayName(t.db, "Robin");
    expect(() => createInvite(t.db, { displayName: "ROBIN", now: t0 })).toThrow(/your own name/);
    expect(createInvite(t.db, { displayName: "Owner", now: t0 }).invite.displayName).toBe("Owner");
    // A revoked or expired invite frees the name again.
    const sam = createInvite(t.db, { displayName: "Sam", now: t0 });
    revokeInvite(t.db, sam.invite.id, t0);
    expect(() => createInvite(t.db, { displayName: "Sam", now: t0 })).not.toThrow();
    expect(() => createInvite(t.db, { displayName: "Alex", now: at(INVITE_TTL_MS + 1) })).not.toThrow();
  });

  it("joining revokes any other open invite for the same name", () => {
    const a = createInvite(t.db, { displayName: "Alex", now: t0 });
    // A duplicate made before duplicates were refused.
    const legacy = "L".repeat(43);
    t.db.insert(householdInvites)
      .values({ tokenHash: hashToken(legacy), displayName: "ALEX", webauthnUserId: "legacy-handle", createdAt: t0, expiresAt: at(INVITE_TTL_MS) })
      .run();
    expect(joinHousehold(t.db, { token: a.token, loginName: "alex", passwordHash: "$argon2id$m", passkey: null, now: t0 }).ok).toBe(true);
    expect(listPendingInvites(t.db, t0)).toEqual([]);
    expect(joinHousehold(t.db, { token: legacy, loginName: "alex2", passwordHash: "$argon2id$m", passkey: null, now: t0 })).toEqual({
      ok: false,
      reason: "invalid_invite",
    });
  });

  it("refuses an invite whose name the owner took meanwhile", () => {
    const a = createInvite(t.db, { displayName: "Alex", now: t0 });
    setOwnerDisplayName(t.db, "Alex");
    expect(inviteNameConflict(t.db, { displayName: "Alex" })).toMatch(/already has an account/);
    expect(joinHousehold(t.db, { token: a.token, loginName: "alex", passwordHash: "$argon2id$m", passkey: null, now: t0 })).toMatchObject({
      ok: false,
      field: "displayName",
    });
    expect(findUsableInvite(t.db, a.token, t0)).not.toBeNull();
  });

  it("the owner's name can't be a member's or an open invite's", () => {
    addMember("Alex", "alex");
    createInvite(t.db, { displayName: "Sam", now: t0 });
    expect(() => saveOwnerDisplayName(t.db, "alex", t0)).toThrow(HouseholdError);
    expect(() => saveOwnerDisplayName(t.db, "SAM", t0)).toThrow(HouseholdError);
    expect(saveOwnerDisplayName(t.db, " Robin ", t0)).toBe("Robin");
  });

  it("treats a blank name and the old saved username as the owner", () => {
    for (const n of ["", "  ", "spoolroom", "SpoolRoom", "owner"]) expect(isOwnerLoginName(n)).toBe(true);
    for (const n of ["alex", "spoolroom2"]) expect(isOwnerLoginName(n)).toBe(false);
    expect(loginNameSchema.safeParse("Alex").data).toBe("alex");
  });
});

describe("removing a member", () => {
  it("deletes their sessions, known devices and passkeys at once and blocks sign-in", () => {
    const alex = addMember("Alex", "alex");
    const sam = addMember("Sam", "sam");
    savePasskey(t.db, { ...passkey("alex-key"), memberId: alex.id, now: t0 });
    savePasskey(t.db, { ...passkey("owner-key"), now: t0 });
    const alexSession = createSession(t.db, { now: t0, actor: { kind: "member", memberId: alex.id, displayName: "Alex" } });
    const samSession = createSession(t.db, { now: t0, actor: { kind: "member", memberId: sam.id, displayName: "Sam" } });
    const ownerSession = createSession(t.db, { now: t0 });
    const alexDevice = rememberDevice(t.db, { now: t0, memberId: alex.id });
    const ownerDevice = rememberDevice(t.db, { now: t0 });

    expect(validateSessionToken(t.db, alexSession.token, at(MINUTE_MS))?.actor).toEqual({ kind: "member", memberId: alex.id, displayName: "Alex" });
    expect(removeMember(t.db, alex.id, at(MINUTE_MS))).toBe(true);

    expect(isSessionTokenValid(t.db, alexSession.token, at(2 * MINUTE_MS))).toBe(false);
    expect(validateSessionToken(t.db, alexSession.token, at(2 * MINUTE_MS))).toBeNull();
    expect(isKnownDeviceToken(t.db, alexDevice, at(2 * MINUTE_MS))).toBe(false);
    expect(t.db.select().from(webauthnCredentials).all().map((c) => c.id)).toEqual(["owner-key"]);
    expect(findActiveMemberByLoginName(t.db, "alex")).toBeUndefined();
    const row = t.db.select().from(householdMembers).where(eq(householdMembers.id, alex.id)).get()!;
    expect(row.removedAt).toEqual(at(MINUTE_MS));
    expect(row.passwordHash).toBeNull();

    // Everybody else is untouched.
    expect(validateSessionToken(t.db, samSession.token, at(2 * MINUTE_MS))?.actor).toMatchObject({ memberId: sam.id });
    expect(validateSessionToken(t.db, ownerSession.token, at(2 * MINUTE_MS))?.actor).toEqual({ kind: "owner" });
    expect(isKnownDeviceToken(t.db, ownerDevice, at(2 * MINUTE_MS))).toBe(true);
    expect(listMembers(t.db).map((m) => m.loginName)).toEqual(["sam"]);
    expect(removeMember(t.db, alex.id, at(3 * MINUTE_MS))).toBe(false);
  });

  it("also refuses a session row that somehow outlived the removal", () => {
    const alex = addMember("Alex", "alex");
    const s = createSession(t.db, { now: t0, actor: { kind: "member", memberId: alex.id, displayName: "Alex" } });
    t.db.update(householdMembers).set({ removedAt: at(1) }).where(eq(householdMembers.id, alex.id)).run();
    expect(isSessionTokenValid(t.db, s.token, at(2))).toBe(false);
    expect(validateSessionToken(t.db, s.token, at(2))).toBeNull();
    expect(t.db.select().from(sessions).all()).toEqual([]);
  });

  it("frees the names for a new invite but keeps the old name for attribution", () => {
    const alex = addMember("Alex", "alex");
    removeMember(t.db, alex.id, at(1));
    const again = addMember("Alex", "alex", at(2));
    expect(again.id).not.toBe(alex.id);
    const names = attributionNames(t.db, "Robin");
    expect(names.show).toBe(true);
    expect(attributionName(names, null)).toBe("Robin");
    expect(attributionName(names, alex.id)).toBe("Alex");
    expect(attributionName(names, 999)).toBe("a former member");
  });
});

describe("member credentials", () => {
  it("a password change forgets only that member's known devices", () => {
    const alex = addMember("Alex", "alex");
    const alexDevice = rememberDevice(t.db, { now: t0, memberId: alex.id });
    const ownerDevice = rememberDevice(t.db, { now: t0 });
    setMemberPassword(t.db, alex.id, "$argon2id$new");
    expect(findActiveMemberByLoginName(t.db, "alex")?.passwordHash).toBe("$argon2id$new");
    expect(isKnownDeviceToken(t.db, alexDevice, t0)).toBe(false);
    expect(isKnownDeviceToken(t.db, ownerDevice, t0)).toBe(true);
    expect(t.db.select().from(knownDevices).all()).toHaveLength(1);
  });

  it("a passkey-only member keeps their last passkey", () => {
    const { token } = createInvite(t.db, { displayName: "Sam", now: t0 });
    const joined = joinHousehold(t.db, { token, loginName: "sam", passwordHash: null, passkey: passkey("k1"), now: t0 });
    if (!joined.ok) throw new Error("join failed");
    expect(canDeleteMemberPasskey(t.db, joined.member.id)).toBe(false);
    savePasskey(t.db, { ...passkey("k2"), memberId: joined.member.id, now: t0 });
    expect(canDeleteMemberPasskey(t.db, joined.member.id)).toBe(true);
  });

  it("attribution stays hidden until someone has joined", () => {
    expect(hasEverHadMembers(t.db)).toBe(false);
    expect(attributionNames(t.db, "Owner").show).toBe(false);
    addMember("Alex", "alex");
    expect(hasEverHadMembers(t.db)).toBe(true);
  });
});
