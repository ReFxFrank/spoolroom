// Home Assistant tokens (src/lib/ha/tokens.ts): shown once, only the SHA-256 stored, named, capped,
// renamed, revoked; authentication bumps the last-used time at most once a minute; tokens stay out
// of the JSON backup and a restore or wipe never touches them.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { haTokens } from "@/db/schema/home-assistant";
import { hashToken } from "@/lib/auth/tokens";
import { BACKUP_TABLES, exportBackup, parseBackup, restoreBackup, wipeInventory } from "@/lib/inventory/backup";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { isHaTokenFormat } from "../format";
import {
  authenticateHaToken,
  createHaToken,
  HA_LAST_USED_THROTTLE_MS,
  HaTokenError,
  haTokenKey,
  listHaTokens,
  MAX_HA_TOKENS,
  renameHaToken,
  revokeHaToken,
} from "../tokens";

const NOW = 1_800_000_000_000;

let t: TestDb;
beforeEach(() => {
  t = openTestDb({ file: true });
});
afterEach(() => t.close());

describe("making a token", () => {
  it("returns spha_ + 43 characters once and stores only its SHA-256", () => {
    const { token, summary } = createHaToken(t.db, "  Home\tAssistant ", NOW);
    expect(isHaTokenFormat(token)).toBe(true);
    expect(summary).toEqual({ id: expect.any(Number), name: "Home Assistant", createdAt: NOW, lastUsedAt: null });
    const row = t.db.select().from(haTokens).get()!;
    expect(row.tokenHash).toBe(hashToken(token));
    expect(JSON.stringify(t.db.select().from(haTokens).all())).not.toContain(token.slice(5));
    expect(haTokenKey(token)).toBe(row.tokenHash);
    expect(haTokenKey("spha_short")).toBeNull();
  });

  it("every token is different", () => {
    const a = createHaToken(t.db, "A", NOW).token;
    const b = createHaToken(t.db, "B", NOW).token;
    expect(a).not.toBe(b);
  });

  it("needs a name of 1 to 60 characters", () => {
    for (const bad of ["", "   ", "x".repeat(61), 42, null]) {
      expect(() => createHaToken(t.db, bad, NOW)).toThrow(HaTokenError);
    }
    expect(t.db.select().from(haTokens).all()).toEqual([]);
  });

  it(`at most ${MAX_HA_TOKENS} live tokens; revoking one makes room`, () => {
    const ids = Array.from({ length: MAX_HA_TOKENS }, (_, i) => createHaToken(t.db, `HA ${i}`, NOW + i).summary.id);
    expect(() => createHaToken(t.db, "One more", NOW)).toThrow(/Revoke one/);
    revokeHaToken(t.db, ids[0], NOW);
    expect(createHaToken(t.db, "One more", NOW).summary.name).toBe("One more");
  });
});

describe("listing, renaming, revoking", () => {
  it("lists live tokens newest first, never the hash", () => {
    createHaToken(t.db, "Old", NOW);
    const newer = createHaToken(t.db, "New", NOW + 1000).summary;
    const listed = listHaTokens(t.db);
    expect(listed.map((x) => x.name)).toEqual(["New", "Old"]);
    expect(Object.keys(listed[0]).sort()).toEqual(["createdAt", "id", "lastUsedAt", "name"]);
    revokeHaToken(t.db, newer.id, NOW + 2000);
    expect(listHaTokens(t.db).map((x) => x.name)).toEqual(["Old"]);
  });

  it("rename and revoke; a revoked token can't be renamed or revoked again", () => {
    const { token, summary } = createHaToken(t.db, "HA", NOW);
    expect(renameHaToken(t.db, summary.id, "Cabin HA").name).toBe("Cabin HA");
    expect(() => renameHaToken(t.db, summary.id, "")).toThrow(HaTokenError);
    revokeHaToken(t.db, summary.id, NOW + 5);
    expect(t.db.select().from(haTokens).get()).toMatchObject({ revokedAt: NOW + 5 });
    expect(authenticateHaToken(t.db, token, { now: NOW + 10 })).toBeNull();
    expect(() => renameHaToken(t.db, summary.id, "Again")).toThrow(/already revoked/);
    expect(() => revokeHaToken(t.db, summary.id)).toThrow(/already revoked/);
    expect(() => revokeHaToken(t.db, "1")).toThrow(HaTokenError);
  });
});

describe("authenticating", () => {
  it("accepts a live token, refuses malformed, unknown and other kinds of tokens", () => {
    const { token } = createHaToken(t.db, "HA", NOW);
    expect(authenticateHaToken(t.db, token, { now: NOW })).toMatchObject({ name: "HA" });
    for (const bad of [undefined, "", token.toUpperCase(), `${token}x`, `spha_${"A".repeat(43)}`, `sptv_${token.slice(5)}`]) {
      expect(authenticateHaToken(t.db, bad, { now: NOW })).toBeNull();
    }
  });

  it("writes last_used_at / last_ip at most once a minute", () => {
    const { token } = createHaToken(t.db, "HA", NOW);
    authenticateHaToken(t.db, token, { now: NOW, ip: "203.0.113.5" });
    expect(t.db.select().from(haTokens).get()).toMatchObject({ lastUsedAt: NOW, lastIp: "203.0.113.5" });
    authenticateHaToken(t.db, token, { now: NOW + HA_LAST_USED_THROTTLE_MS - 1, ip: "203.0.113.6" });
    expect(t.db.select().from(haTokens).get()).toMatchObject({ lastUsedAt: NOW, lastIp: "203.0.113.5" });
    authenticateHaToken(t.db, token, { now: NOW + HA_LAST_USED_THROTTLE_MS, ip: "203.0.113.6" });
    expect(t.db.select().from(haTokens).get()).toMatchObject({ lastUsedAt: NOW + HA_LAST_USED_THROTTLE_MS, lastIp: "203.0.113.6" });
    expect(listHaTokens(t.db)[0].lastUsedAt).toBe(NOW + HA_LAST_USED_THROTTLE_MS);
  });
});

describe("backups", () => {
  it("never contain tokens; restore and wipe leave them alone and they keep working", () => {
    const { token } = createHaToken(t.db, "Garage Home Assistant", NOW);
    for (const table of BACKUP_TABLES) expect(table.startsWith("ha_")).toBe(false);
    const json = JSON.stringify(exportBackup(t.db));
    expect(json).not.toContain("Garage Home Assistant");
    expect(json).not.toContain(hashToken(token));
    const before = t.db.select().from(haTokens).all();
    const backup = parseBackup(JSON.parse(json));
    wipeInventory(t.db);
    restoreBackup(t.db, backup);
    expect(t.db.select().from(haTokens).all()).toEqual(before);
    expect(authenticateHaToken(t.db, token, { now: NOW })).not.toBeNull();
  });
});
