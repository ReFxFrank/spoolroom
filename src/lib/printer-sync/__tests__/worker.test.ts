// Worker lifecycle end to end: real migrations, a mocked Bambu Cloud and an aedes broker standing
// in for us.mqtt.bambulab.com. Never touches Bambu.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { completeCodeLogin, disconnectBambuAccount, markTokenRejected } from "../auth";
import { BambuHttpClient, memoryLedger } from "../cloud-http";
import { STATUS_REQUEST_PAYLOADS } from "../request-allowlist";
import { getPrinterSyncStatus, resetSyncRuntime, subscribePrinterSync, type PrinterSyncChange } from "../status";
import { getSyncSettings, lastStatusRequestAt, listSyncLog, setLastStatusRequestAt, setStatusRequestsEnabled, statusRequestPause } from "../store";
import {
  addReportListener,
  newTrayMemory,
  printerSyncSettled,
  requestPrinterRefresh,
  resetPrinterSyncForTests,
  restartPrinterSync,
  startPrinterSync,
  stopPrinterSync,
  trayChanges,
  type WorkerConfig,
} from "../worker";
import { eventually, sleep, startTestBroker, type TestBroker } from "./broker";
import { FAKE_TOKEN, FAKE_UID, fakeCloud, happyCloudRoutes } from "./fake-cloud";

const P1S = "01P00C000000001";
const P2S = "22E00C000000002";
const KEY = "3c".repeat(32);

let t: TestDb;
let broker: TestBroker;
let config: WorkerConfig;
let http: BambuHttpClient;
let cloudCalls: { path: string }[];

beforeEach(async () => {
  resetPrinterSyncForTests();
  resetSyncRuntime();
  t = openTestDb();
  broker = await startTestBroker({ username: `u_${FAKE_UID}`, password: FAKE_TOKEN });
  const cloud = fakeCloud(happyCloudRoutes());
  cloudCalls = cloud.calls;
  http = new BambuHttpClient({ baseUrl: "https://api.example.test", fetchImpl: cloud.fetchImpl, ledger: memoryLedger() });
  const env = { SPOOLROOM_SECRETS_KEY: KEY, SPOOLROOM_BAMBU_MQTT_URL: broker.url };
  config = {
    getDb: () => t.db,
    env,
    http,
    transport: { backoff: { initialMs: 50, maxMs: 200, factor: 2, jitter: 0 } },
  };
});

afterEach(async () => {
  await stopPrinterSync();
  await printerSyncSettled();
  resetPrinterSyncForTests();
  await broker.close();
  t.close();
});

async function connectAccount() {
  await completeCodeLogin(t.db, { email: "robin@example.com", code: "123456" }, { http, env: config.env });
}

const status = () => getPrinterSyncStatus(t.db, { env: config.env });

describe("printer sync worker", () => {
  it("SPOOLROOM_PRINTER_SYNC=0 keeps it off", async () => {
    await connectAccount();
    startPrinterSync({ ...config, env: { ...config.env, SPOOLROOM_PRINTER_SYNC: "0" } });
    await printerSyncSettled();
    await sleep(100);
    expect(broker.connects).toEqual([]);
  });

  it("without an account it idles with a clear phase and never connects", async () => {
    startPrinterSync(config);
    await printerSyncSettled();
    expect(status().phase).toBe("not_connected");
    expect(broker.connects).toEqual([]);
  });

  it("refuses to connect without SPOOLROOM_SECRETS_KEY, with a clear message, and doesn't crash", async () => {
    await connectAccount();
    startPrinterSync({ ...config, env: { SPOOLROOM_BAMBU_MQTT_URL: broker.url } });
    await printerSyncSettled();
    const s = getPrinterSyncStatus(t.db, { env: { SPOOLROOM_BAMBU_MQTT_URL: broker.url } });
    expect(s.phase).toBe("key_missing");
    expect(s.message).toMatch(/SPOOLROOM_SECRETS_KEY/);
    expect(broker.connects).toEqual([]);
  });

  it("connects once for all printers, forwards raw reports, counts frames, logs tray changes; strict mode publishes nothing", async () => {
    await connectAccount();
    const seen: { serial: string; payload: unknown; at: number }[] = [];
    const off = addReportListener((serial, payload, at) => seen.push({ serial, payload, at }));
    const changes: PrinterSyncChange[] = [];
    const unsub = subscribePrinterSync((c) => changes.push(c));
    try {
      startPrinterSync(config);
      await eventually(() => expect(status().phase).toBe("connected"));
      expect(broker.connects).toHaveLength(1);
      expect(broker.connects[0]).toMatchObject({ username: `u_${FAKE_UID}`, clientId: getSyncSettings(t.db).mqttClientId, ok: true });
      await eventually(() => expect(broker.subscriptions.map((s) => s.topic).sort()).toEqual([`device/${P1S}/report`, `device/${P2S}/report`]));

      await broker.printerSays(P1S, {
        print: { command: "push_status", msg: 0, ams: { tray_exist_bits: "1", ams: [{ id: "0", tray: [{ id: "0", tray_uuid: "0".repeat(32), tray_type: "PLA" }] }] } },
      });
      await broker.printerSays(P1S, { print: { command: "push_status", msg: 1, ams: { tray_exist_bits: "3" } } });
      await broker.printerSays(P1S, {
        print: { command: "push_status", msg: 1, ams: { ams: [{ id: "0", tray: [{ id: "1", tray_uuid: "AB".repeat(16), tray_type: "PETG" }] }] } },
      });
      await broker.printerSays(P1S, {
        print: { command: "push_status", msg: 1, ams: { ams: [{ id: "0", tray: [{ id: "1", tray_uuid: "CD".repeat(16), tray_type: "PETG" }] }] } },
      });
      await broker.printerSays(P2S, { event: { event: "client.connected" } });
      await eventually(() => expect(seen).toHaveLength(5));
      expect(seen[0]).toMatchObject({ serial: P1S, payload: { print: { msg: 0 } } });
      expect(seen[4]).toMatchObject({ serial: P2S, payload: { event: { event: "client.connected" } } });

      const s = status();
      const p1 = s.printers.find((p) => p.serial === P1S)!;
      expect(p1.counts).toMatchObject({ full: 1, delta: 3 });
      expect(p1.hasFullFrame).toBe(true);
      expect(p1.lastFullAt).not.toBeNull();
      expect(p1.lastDeltaAt).not.toBeNull();
      expect(p1.trayEvents.map((e) => e.detail)).toEqual(["AMS 1 slot 2: RFID spool read PETG", "AMS 1 slot 2: spool inserted"]);
      const p2 = s.printers.find((p) => p.serial === P2S)!;
      expect(p2).toMatchObject({ online: true, counts: { event: 1 }, hasFullFrame: false });
      expect(s.connection.connected).toBe(true);
      expect(s.statusRequestsEnabled).toBe(false);
      expect(JSON.stringify(s)).not.toContain(FAKE_TOKEN);

      const kinds = listSyncLog(t.db).map((e) => e.kind);
      expect(kinds).toEqual(expect.arrayContaining(["connect", "full_frame", "tray_change", "printer_online"]));
      expect(JSON.stringify(listSyncLog(t.db, { limit: 500 }))).not.toMatch(/fake-access-token|ABABAB|robin@example/);
      expect(changes.some((c) => c.type === "report")).toBe(true);

      // The printer came online, but the switch is off: nothing was published, ever.
      await sleep(100);
      expect(broker.publishes).toEqual([]);
      expect(requestPrinterRefresh(P2S)).toEqual({ sent: false, reason: "disabled" });
      expect(broker.publishes).toEqual([]);
    } finally {
      off();
      unsub();
    }
  });

  it("switch on: one allowlisted request per printer after connect, rate-limited, persisted across restarts", async () => {
    await broker.close();
    broker = await startTestBroker({ username: `u_${FAKE_UID}`, password: FAKE_TOKEN, refusePublishes: false });
    config = { ...config, env: { ...config.env, SPOOLROOM_BAMBU_MQTT_URL: broker.url } };
    await connectAccount();
    setStatusRequestsEnabled(t.db, true);
    startPrinterSync(config);
    await eventually(() => expect(broker.publishes).toHaveLength(4));
    const byTopic = (serial: string) => broker.publishes.filter((p) => p.topic === `device/${serial}/request`).map((p) => p.payload);
    expect(byTopic(P1S)).toEqual([STATUS_REQUEST_PAYLOADS.getVersion, STATUS_REQUEST_PAYLOADS.pushall]);
    expect(byTopic(P2S)).toEqual([STATUS_REQUEST_PAYLOADS.getVersion, STATUS_REQUEST_PAYLOADS.pushall]);
    for (const p of broker.publishes) expect(Object.values(STATUS_REQUEST_PAYLOADS)).toContain(p.payload);

    // Manual refresh and the printer-online trigger are inside the rate limit: nothing more.
    expect(requestPrinterRefresh(P2S)).toMatchObject({ sent: false, reason: "rate_limited" });
    await broker.printerSays(P1S, { event: { event: "client.connected" } });
    await sleep(100);
    expect(broker.publishes).toHaveLength(4);

    // A restart (deploy, reboot) doesn't bypass the persisted rate limit.
    await restartPrinterSync(config);
    await eventually(() => expect(broker.connects.filter((c) => c.ok)).toHaveLength(2));
    await eventually(() => expect(status().phase).toBe("connected"));
    await sleep(100);
    expect(broker.publishes).toHaveLength(4);
    expect(listSyncLog(t.db, { kinds: ["status_request"] }).some((e) => /skipped .*rate limit/.test(e.detail ?? ""))).toBe(true);

    // Once the interval passed (simulated by an old persisted time), a manual tap sends pushall only.
    // The sync log keeps the send times too (Disconnect can't bypass the limit), so age both.
    setLastStatusRequestAt(t.db, P2S, Date.now() - 6 * 60_000);
    t.sqlite.prepare("update printer_sync_log set at = at - 360000 where kind = 'status_request'").run();
    expect(requestPrinterRefresh(P2S)).toMatchObject({ sent: true });
    await eventually(() => expect(broker.publishes).toHaveLength(5));
    expect(broker.publishes[4]).toMatchObject({ topic: `device/${P2S}/request`, payload: STATUS_REQUEST_PAYLOADS.pushall });
  });

  it("a broker that drops the connection right after a status request pauses requests (listen-only) instead of looping", async () => {
    // The default test broker refuses client publishes, and aedes closes the client: the e2e bug.
    await connectAccount();
    setStatusRequestsEnabled(t.db, true);
    startPrinterSync(config);
    await eventually(() => expect(statusRequestPause(t.db)).not.toBeNull());
    const firstPublishes = broker.publishes.length;
    expect(firstPublishes).toBeGreaterThanOrEqual(1);
    // It reconnects (listen-only) and publishes nothing more, even on a manual tap.
    await eventually(() => expect(status().phase).toBe("connected"));
    setLastStatusRequestAt(t.db, P2S, Date.now() - 60 * 60_000);
    t.sqlite.prepare("update printer_sync_log set at = at - 3600000 where kind = 'status_request'").run();
    expect(requestPrinterRefresh(P2S)).toMatchObject({ sent: false, reason: "paused" });
    await sleep(300);
    expect(broker.publishes).toHaveLength(firstPublishes);
    expect(broker.connects.filter((c) => c.ok).length).toBeLessThanOrEqual(3);
    expect(status().statusRequestPause?.reason).toMatch(/closed the connection right after a status request/);
    // Turning the switch off and on is the owner deciding again: the pause is cleared.
    setStatusRequestsEnabled(t.db, false);
    setStatusRequestsEnabled(t.db, true);
    expect(statusRequestPause(t.db)).toBeNull();
  });

  it("the status-request rate limit survives Disconnect + reconnect (it is kept in the sync log)", async () => {
    await broker.close();
    broker = await startTestBroker({ username: `u_${FAKE_UID}`, password: FAKE_TOKEN, refusePublishes: false });
    config = { ...config, env: { ...config.env, SPOOLROOM_BAMBU_MQTT_URL: broker.url } };
    await connectAccount();
    setStatusRequestsEnabled(t.db, true);
    startPrinterSync(config);
    await eventually(() => expect(broker.publishes).toHaveLength(4));
    await stopPrinterSync();
    disconnectBambuAccount(t.db);
    await connectAccount();
    expect(lastStatusRequestAt(t.db, P2S)).not.toBeNull();
    await restartPrinterSync(config);
    await eventually(() => expect(status().phase).toBe("connected"));
    await sleep(150);
    expect(broker.publishes).toHaveLength(4);
    expect(requestPrinterRefresh(P2S)).toMatchObject({ sent: false, reason: "rate_limited" });
  });

  it("a broker refusal (expired/revoked token) stops retrying and asks for a reconnect", async () => {
    await connectAccount();
    broker.setRejectWith(5);
    startPrinterSync(config);
    await eventually(() => expect(status().phase).toBe("token_rejected"));
    expect(status().account?.rejected).toBe(true);
    expect(status().message).toMatch(/Connect your Bambu account again/);
    await sleep(400);
    expect(broker.connects).toHaveLength(1);
    // The owner reconnects with a fresh email code: the worker comes back.
    broker.setRejectWith(null);
    await connectAccount();
    await restartPrinterSync(config);
    await eventually(() => expect(status().phase).toBe("connected"));
  });

  it("reconnects by itself after the broker goes away and comes back", async () => {
    await connectAccount();
    const port = broker.port;
    startPrinterSync(config);
    await eventually(() => expect(status().phase).toBe("connected"));
    await broker.close();
    await eventually(() => expect(status().phase).toBe("waiting"));
    broker = await startTestBroker({ port, username: `u_${FAKE_UID}`, password: FAKE_TOKEN });
    await eventually(() => expect(status().phase).toBe("connected"), 5000);
    expect(listSyncLog(t.db, { kinds: ["disconnect"] }).length).toBeGreaterThanOrEqual(1);
  });

  it("disconnect + restart stops the connection; the device list refresh happens only when stale", async () => {
    await connectAccount();
    const bindCallsAfterConnect = cloudCalls.filter((c) => c.path === "/v1/iot-service/api/user/bind").length;
    startPrinterSync(config);
    await eventually(() => expect(broker.connectedClients()).toBe(1));
    expect(cloudCalls.filter((c) => c.path === "/v1/iot-service/api/user/bind").length).toBe(bindCallsAfterConnect);
    disconnectBambuAccount(t.db);
    await restartPrinterSync(config);
    await eventually(() => expect(broker.connectedClients()).toBe(0));
    expect(status().phase).toBe("not_connected");
  });

  it("a token marked refused by the API keeps the worker from connecting", async () => {
    await connectAccount();
    markTokenRejected(t.db, "Bambu Cloud refused the token (HTTP 401)");
    startPrinterSync(config);
    await printerSyncSettled();
    expect(status().phase).toBe("token_rejected");
    expect(broker.connects).toEqual([]);
  });

  it("a throwing report listener never breaks the connection", async () => {
    await connectAccount();
    const off = addReportListener(() => {
      throw new Error("parser bug");
    });
    const err = console.error;
    console.error = () => {};
    try {
      startPrinterSync(config);
      await eventually(() => expect(broker.subscriptions.length).toBe(2));
      await broker.printerSays(P1S, { print: { command: "push_status", msg: 1 } });
      await broker.printerSays(P1S, { print: { command: "push_status", msg: 1 } });
      await eventually(() => expect(status().printers.find((p) => p.serial === P1S)?.counts.delta).toBe(2));
      expect(status().phase).toBe("connected");
    } finally {
      console.error = err;
      off();
    }
  });
});

describe("tray change detection (sync log)", () => {
  it("baseline first, then inserts/removals from tray_exist_bits and identity changes", () => {
    const m = newTrayMemory();
    const frame = (ams: unknown) => ({ print: { command: "push_status", ams } });
    expect(trayChanges(m, frame({ tray_exist_bits: "5", ams: [{ id: "0", tray: [{ id: "0", tray_uuid: "11".repeat(16), tray_type: "PLA" }] }] }))).toEqual([]);
    expect(trayChanges(m, frame({ tray_exist_bits: "4" }))).toEqual(["AMS 1 slot 1: spool removed"]);
    expect(trayChanges(m, frame({ tray_exist_bits: "14" }))).toEqual(["AMS 2 slot 1: spool inserted"]);
    expect(trayChanges(m, frame({ ams: [{ id: "0", tray: [{ id: "0", remain: 40 }] }] }))).toEqual([]);
    expect(trayChanges(m, frame({ ams: [{ id: "0", tray: [{ id: "0", tray_uuid: "0".repeat(32), tray_type: "PLA", tray_color: "FF0000FF" }] }] }))).toEqual([
      "AMS 1 slot 1: tray settings changed PLA",
    ]);
    expect(trayChanges(m, frame({ ams: [{ id: "128", tray: [{ id: "0", tray_uuid: "22".repeat(16) }] }] }))).toEqual([]);
    expect(trayChanges(m, { print: { command: "push_status" } })).toEqual([]);
    expect(trayChanges(m, null)).toEqual([]);
  });
});
