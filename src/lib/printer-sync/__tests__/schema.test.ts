// Printer sync tables: CHECKs, single-row rules, settings defaults, sync log pruning, and that
// none of them (token included) is part of the JSON backup.
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { BACKUP_TABLES } from "@/lib/inventory/backup";
import { BambuHttpClient } from "../cloud-http";
import { FAKE_TOKEN, fakeCloud } from "./fake-cloud";
import { appendSyncLog, dbLedger, getSyncSettings, listSyncLog, pruneSyncLog, setStatusRequestsEnabled, SYNC_LOG_MAX_AGE_MS } from "../store";

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
});
afterEach(() => t.close());

describe("printer sync schema", () => {
  it("is not in the JSON backup", () => {
    for (const table of [
      "printer_sync_account",
      "printer_sync_devices",
      "printer_sync_settings",
      "printer_sync_log",
      "printer_sync_state",
      "printer_sync_trays",
      "printer_sync_slot_assignments",
      "printer_sync_rfid_tags",
      "printer_sync_ams_baselines",
      "printer_sync_print_jobs",
      "printer_sync_print_usage",
      "printer_sync_prompts",
    ]) {
      expect(BACKUP_TABLES as readonly string[]).not.toContain(table);
    }
  });

  it("the migration only creates tables and indexes (no rebuild of existing tables)", () => {
    const dir = path.join(process.cwd(), "drizzle");
    const file = fs.readdirSync(dir).find((f) => f.endsWith(".sql") && fs.readFileSync(path.join(dir, f), "utf8").includes("printer_sync_account"));
    expect(file).toBeTruthy();
    const statements = fs
      .readFileSync(path.join(dir, file!), "utf8")
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter(Boolean);
    // Phase 5 also adds three nullable columns (usage_events.print_task_id, catalog_items.tag_color_code,
    // catalog_sources.parser_version) and an index on the catalog cache: ADD COLUMN / CREATE INDEX,
    // never a table rebuild.
    for (const s of statements) {
      expect(s).toMatch(/^(CREATE (TABLE|INDEX|UNIQUE INDEX) `printer_sync_|ALTER TABLE `(usage_events|catalog_items|catalog_sources)` ADD `[a-z_]+` (text|integer);?$|CREATE INDEX `catalog_items_tag_color_idx`)/);
      expect(s).not.toMatch(/__new_|DROP TABLE|INSERT INTO/i);
    }
  });

  it("allows one account row only and keeps tokens in the v1 ciphertext format", () => {
    const insert = (id: number, token = "v1.a.b.c") =>
      t.sqlite
        .prepare(
          "insert into printer_sync_account (id, email, uid, token_ciphertext, token_obtained_at, token_expires_at) values (?, 'a@b.co', '42', ?, 1, 2)",
        )
        .run(id, token);
    insert(1);
    expect(() => insert(2)).toThrow(/CHECK/);
    t.sqlite.prepare("delete from printer_sync_account").run();
    expect(() => insert(1, "plain-token")).toThrow(/CHECK/);
  });

  it("refuses odd serials and log kinds", () => {
    expect(() => t.sqlite.prepare("insert into printer_sync_devices (serial, name) values ('bad/serial', 'x')").run()).toThrow(/CHECK/);
    expect(() => t.sqlite.prepare("insert into printer_sync_log (at, kind) values (1, 'publish')").run()).toThrow(/CHECK/);
  });

  it("settings: status requests default OFF, client id persisted once", () => {
    const a = getSyncSettings(t.db);
    expect(a.statusRequestsEnabled).toBe(false);
    expect(a.mqttClientId).toMatch(/^spoolroom-[0-9a-f]{16}$/);
    expect(getSyncSettings(t.db).mqttClientId).toBe(a.mqttClientId);
    expect(setStatusRequestsEnabled(t.db, true)).toEqual({
      statusRequestsEnabled: true,
      mqttClientId: a.mqttClientId,
      statusRequestsPausedUntil: null,
      statusRequestsPausedReason: null,
    });
    expect(setStatusRequestsEnabled(t.db, false).statusRequestsEnabled).toBe(false);
  });

  it("sync log: one-line details, newest first, pruned by age; the HTTP ledger counts the last hour", () => {
    appendSyncLog(t.db, { at: 1000, kind: "connect", detail: "line one\nline two" });
    appendSyncLog(t.db, { at: 2000, kind: "tray_change", serial: "01P00C000000001", detail: "AMS 1 slot 1: spool inserted" });
    expect(listSyncLog(t.db).map((e) => e.detail)).toEqual(["AMS 1 slot 1: spool inserted", "line one line two"]);
    expect(listSyncLog(t.db, { serial: null }).map((e) => e.kind)).toEqual(["connect"]);

    const ledger = dbLedger(t.db);
    ledger.record({ at: 5000, method: "GET", path: "/v1/iot-service/api/user/bind", status: 200, outcome: "ok" });
    expect(ledger.countSince(4000)).toBe(1);
    expect(ledger.countSince(6000)).toBe(0);
    expect(listSyncLog(t.db, { kinds: ["http"] })[0].detail).toBe("GET /v1/iot-service/api/user/bind -> 200");

    pruneSyncLog(t.db, 3000 + SYNC_LOG_MAX_AGE_MS);
    expect(listSyncLog(t.db).map((e) => e.at)).toEqual([5000]);
  });

  it("a Cloudflare cooldown survives a restart (a new client reads it from the database)", async () => {
    let now = 1_000_000;
    const routes = {
      "GET /v1/iot-service/api/user/bind": { status: 403, body: "<html>Just a moment...</html>", headers: { "cf-mitigated": "challenge" } },
    };
    const first = fakeCloud(routes);
    const a = new BambuHttpClient({ baseUrl: "https://api.example.test", fetchImpl: first.fetchImpl, ledger: dbLedger(t.db), now: () => now });
    await expect(a.getBoundDevices(FAKE_TOKEN)).rejects.toMatchObject({ kind: "blocked" });
    expect(getSyncSettings(t.db)).toBeTruthy();

    // "Restart": a fresh client on the same database refuses automatic calls without sending.
    now += 60_000;
    const second = fakeCloud(routes);
    const b = new BambuHttpClient({ baseUrl: "https://api.example.test", fetchImpl: second.fetchImpl, ledger: dbLedger(t.db), now: () => now });
    expect(b.cooldown).toMatchObject({ kind: "blocked" });
    await expect(b.getBoundDevices(FAKE_TOKEN)).rejects.toMatchObject({ kind: "cooling_down" });
    expect(second.calls).toHaveLength(0);

    // A success clears it for good.
    now = b.cooldown!.until + 1;
    const ok = fakeCloud({ "GET /v1/iot-service/api/user/bind": { json: { devices: [] } } });
    const c = new BambuHttpClient({ baseUrl: "https://api.example.test", fetchImpl: ok.fetchImpl, ledger: dbLedger(t.db), now: () => now });
    await c.getBoundDevices(FAKE_TOKEN);
    expect(new BambuHttpClient({ baseUrl: "https://api.example.test", fetchImpl: ok.fetchImpl, ledger: dbLedger(t.db), now: () => now }).cooldown).toBeNull();
  });
});
