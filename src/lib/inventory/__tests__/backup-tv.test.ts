// Backups and paired TVs: tv_devices and tv_pairings stay out of the JSON backup (they hold token
// hashes, like the auth tables), and a restore never touches them, so a paired TV keeps working.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tvDevices, tvPairings } from "@/db/schema/tv";
import { approvePairing, authenticateTvToken, pollPairing, startPairing } from "@/lib/tv/pairing";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { BACKUP_TABLES, exportBackup, parseBackup, restoreBackup, wipeInventory } from "../backup";
import { createSpools } from "../spools";
import { bambuJadeWhite } from "./fixtures";

let t: TestDb;
let token: string;
beforeEach(() => {
  t = openTestDb({ file: true });
  const started = startPairing(t.db, { deviceName: "Living room Roku", deviceId: "roku-1" }, { ip: "203.0.113.5" });
  if (!started.ok) throw new Error(started.message);
  approvePairing(t.db, { code: started.pairCode }, { ip: "198.51.100.1", sessionKey: "s" });
  const polled = pollPairing(t.db, started.pollToken);
  if (polled.status !== "approved") throw new Error(polled.status);
  token = polled.token;
});
afterEach(() => t.close());

describe("backups and paired TVs", () => {
  it("never contain TV devices, pairings or token hashes", () => {
    for (const table of BACKUP_TABLES) expect(table.startsWith("tv_")).toBe(false);
    const json = JSON.stringify(exportBackup(t.db));
    expect(json).not.toContain("Living room Roku");
    expect(json).not.toContain(t.db.select().from(tvDevices).get()!.tokenHash!);
  });

  it("restore and wipe leave TVs alone; the token still works", () => {
    createSpools(t.db, { productId: bambuJadeWhite(t.db).id });
    const backup = parseBackup(JSON.parse(JSON.stringify(exportBackup(t.db))));
    const before = { devices: t.db.select().from(tvDevices).all(), pairings: t.db.select().from(tvPairings).all() };
    restoreBackup(t.db, backup);
    wipeInventory(t.db);
    restoreBackup(t.db, backup);
    expect(t.db.select().from(tvDevices).all()).toEqual(before.devices);
    expect(t.db.select().from(tvPairings).all()).toEqual(before.pairings);
    expect(authenticateTvToken(t.db, token)).not.toBeNull();
  });
});
