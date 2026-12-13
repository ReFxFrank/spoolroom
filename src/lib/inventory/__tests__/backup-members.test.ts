// Backups and household members: member/invite tables and the new auth columns stay out of the
// JSON backup (like every auth table), a restore leaves members, their sessions and passkeys
// alone, attribution survives the round trip, and a backup from before members restores cleanly.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { householdInvites, householdMembers, sessions, webauthnCredentials } from "@/db/schema/auth";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { createInvite, joinHousehold, listMembers } from "@/lib/auth/household";
import { createOwner } from "@/lib/auth/owner";
import { savePasskey } from "@/lib/auth/passkeys";
import { createSession, validateSessionToken } from "@/lib/auth/session-store";
import { BACKUP_TABLES, exportBackup, parseBackup, restoreBackup } from "../backup";
import { createPurchase } from "../purchases";
import { getOwnerDisplayName, setOwnerDisplayName } from "../settings";
import { createSpools, recordWeighIn } from "../spools";
import { bambuJadeWhite } from "./fixtures";

let t: TestDb;
let memberId: number;
beforeEach(() => {
  t = openTestDb({ file: true });
  createOwner(t.db, { passwordHash: "$argon2id$owner" });
  const { token } = createInvite(t.db, { displayName: "Alex" });
  const joined = joinHousehold(t.db, { token, loginName: "alex", passwordHash: "$argon2id$m", passkey: null });
  if (!joined.ok) throw new Error("join failed");
  memberId = joined.member.id;
  createInvite(t.db, { displayName: "Sam" });
});
afterEach(() => t.close());

describe("backups and household members", () => {
  it("never contain members, invites or sign-in details", () => {
    expect(BACKUP_TABLES).not.toContain("household_members");
    expect(BACKUP_TABLES).not.toContain("household_invites");
    const json = JSON.stringify(exportBackup(t.db));
    expect(json).not.toContain("household");
    expect(json).not.toContain("$argon2id$");
    expect(json).not.toContain("alex");
  });

  it("restore keeps members, their sessions and passkeys, and the attribution in the data", () => {
    const product = bambuJadeWhite(t.db);
    const [spool] = createSpools(t.db, { productId: product.id }, new Date(), memberId);
    recordWeighIn(t.db, { spoolId: spool.id, grossG: 900 }, new Date(), memberId);
    createPurchase(t.db, { vendor: "Store" }, memberId);
    setOwnerDisplayName(t.db, "Robin");
    savePasskey(t.db, { id: "alex-key", publicKey: new Uint8Array([1]), counter: 0, transports: [], deviceType: "multiDevice", backedUp: true, nickname: "Phone", memberId });
    const { token } = createSession(t.db, { actor: { kind: "member", memberId, displayName: "Alex" } });

    const backup = parseBackup(JSON.parse(JSON.stringify(exportBackup(t.db))));
    expect(backup.tables.spools[0].created_by_member_id).toBe(memberId);
    const authBefore = {
      members: t.db.select().from(householdMembers).all(),
      invites: t.db.select().from(householdInvites).all(),
      passkeys: t.db.select().from(webauthnCredentials).all(),
      sessions: t.db.select().from(sessions).all(),
    };

    restoreBackup(t.db, backup);

    expect(t.db.select().from(householdMembers).all()).toEqual(authBefore.members);
    expect(t.db.select().from(householdInvites).all()).toEqual(authBefore.invites);
    expect(t.db.select().from(webauthnCredentials).all()).toEqual(authBefore.passkeys);
    expect(validateSessionToken(t.db, token)?.actor).toEqual({ kind: "member", memberId, displayName: "Alex" });
    expect(listMembers(t.db).map((m) => m.loginName)).toEqual(["alex"]);
    const restored = exportBackup(t.db);
    expect(restored.tables.spools.map((s) => s.created_by_member_id)).toEqual([memberId]);
    expect(restored.tables.usage_events.map((e) => e.created_by_member_id)).toEqual([memberId, memberId]);
    expect(restored.tables.purchases.map((p) => p.created_by_member_id)).toEqual([memberId]);
    expect(getOwnerDisplayName(t.db)).toBe("Robin");
  });

  it("restores a backup made before members existed (no created_by_member_id): rows read as the owner's", () => {
    const product = bambuJadeWhite(t.db);
    createSpools(t.db, { productId: product.id, quantity: 2 }, new Date(), memberId);
    createPurchase(t.db, { vendor: "Store" }, memberId);
    const old = JSON.parse(JSON.stringify(exportBackup(t.db)));
    for (const table of ["spools", "usage_events", "purchases"]) {
      for (const row of old.tables[table]) delete row.created_by_member_id;
    }
    old.tables.app_settings = old.tables.app_settings.filter((r: { key: string }) => r.key !== "owner_display_name");

    restoreBackup(t.db, parseBackup(old));
    const after = exportBackup(t.db);
    expect(after.tables.spools.map((s) => s.created_by_member_id)).toEqual([null, null]);
    expect(after.tables.usage_events.every((e) => e.created_by_member_id === null)).toBe(true);
    expect(after.tables.purchases.map((p) => p.created_by_member_id)).toEqual([null]);
    expect(getOwnerDisplayName(t.db)).toBe("Owner");
    expect(listMembers(t.db)).toHaveLength(1);
  });
});
