// Bambu account connect/disconnect against the real migrations and a mocked Bambu Cloud.
import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import {
  completeCodeLogin,
  disconnectBambuAccount,
  getAccountSummary,
  isPrinterSyncError,
  loadCredentials,
  MANUAL_DEVICE_REFRESH_MIN_MS,
  markTokenRejected,
  PrinterSyncError,
  refreshBoundDevices,
  sendLoginCode,
  TOKEN_WARNING_MS,
  withCloudAccess,
} from "../auth";
import { BambuHttpClient, memoryLedger } from "../cloud-http";
import { getAccountRow, listDevices, listSyncLog } from "../store";
import { FAKE_TOKEN, FAKE_UID, fakeCloud, happyCloudRoutes, type FakeRoute } from "./fake-cloud";

const ENV = { SPOOLROOM_SECRETS_KEY: "1f".repeat(32) };
let t: TestDb;
let clock = 1_800_000_000_000;
const now = () => clock;

beforeEach(() => {
  t = openTestDb({ file: true });
  clock += 10 * 60_000; // past the resend spacing of the previous test
});
afterEach(() => t.close());

function deps(routes: Record<string, FakeRoute> = happyCloudRoutes(), env: Record<string, string | undefined> = ENV) {
  const cloud = fakeCloud(routes);
  const http = new BambuHttpClient({ baseUrl: "https://api.example.test", fetchImpl: cloud.fetchImpl, ledger: memoryLedger(), now });
  return { cloud, deps: { http, env, now } };
}

async function errorOf(p: Promise<unknown>): Promise<PrinterSyncError> {
  try {
    await p;
  } catch (e) {
    if (isPrinterSyncError(e)) return e;
    throw e;
  }
  throw new Error("expected a PrinterSyncError");
}

describe("connect with an email code", () => {
  it("refuses before any request when SPOOLROOM_SECRETS_KEY is missing or malformed", async () => {
    for (const env of [{}, { SPOOLROOM_SECRETS_KEY: "short" }]) {
      const { cloud, deps: d } = deps(happyCloudRoutes(), env);
      const e1 = await errorOf(sendLoginCode(t.db, { email: "robin@example.com" }, d));
      expect(e1.reason).toBe("secrets_key");
      expect(e1.message).toMatch(/SPOOLROOM_SECRETS_KEY/);
      const e2 = await errorOf(completeCodeLogin(t.db, { email: "robin@example.com", code: "123456" }, d));
      expect(e2.reason).toBe("secrets_key");
      expect(cloud.calls).toEqual([]);
    }
  });

  it("validates the email and code", async () => {
    const { deps: d } = deps();
    expect((await errorOf(sendLoginCode(t.db, { email: "nope" }, d))).field).toBe("email");
    expect((await errorOf(completeCodeLogin(t.db, { email: "robin@example.com", code: "abc" }, d))).field).toBe("code");
  });

  it("sends a code, then refuses a second send within a minute", async () => {
    const { cloud, deps: d } = deps();
    const r = await sendLoginCode(t.db, { email: " robin@example.com " }, d);
    expect(r).toMatchObject({ email: "robin@example.com", sentAt: clock, resendAfter: clock + 60_000 });
    const e = await errorOf(sendLoginCode(t.db, { email: "robin@example.com" }, d));
    expect(e.reason).toBe("resend_too_soon");
    expect(cloud.calls).toHaveLength(1);
    clock += 61_000;
    await sendLoginCode(t.db, { email: "robin@example.com" }, d);
    expect(cloud.calls).toHaveLength(2);
  });

  it("stores the token encrypted with its expiry, the uid and the printers (no access codes, no plaintext)", async () => {
    const { deps: d, cloud } = deps();
    const result = await completeCodeLogin(t.db, { email: "robin@example.com", code: "123 456" }, d);
    expect(result.expiresAt).toBe(clock + 7_776_000_000);
    expect(result.devices.map((x) => x.serial)).toEqual(["01P00C000000001", "22E00C000000002"]);
    expect(cloud.calls.find((c) => c.path === "/v1/user-service/user/login")?.body).toEqual({ account: "robin@example.com", code: "123456" });

    const row = getAccountRow(t.db)!;
    expect(row).toMatchObject({ email: "robin@example.com", uid: FAKE_UID, region: "us", authState: "ok", tokenObtainedAt: clock });
    expect(row.tokenCiphertext.startsWith("v1.")).toBe(true);
    expect(row.tokenCiphertext).not.toContain(FAKE_TOKEN);
    expect(listDevices(t.db).map((x) => [x.serial, x.name, x.productName])).toEqual([
      ["22E00C000000002", "Office P2S", "P2S"],
      ["01P00C000000001", "Workshop P1S", "P1S"],
    ]);

    // Nothing secret anywhere in the database file (token, access codes).
    t.sqlite.pragma("wal_checkpoint(TRUNCATE)");
    const raw = fs.readFileSync(t.file).toString("latin1");
    expect(raw).not.toContain(FAKE_TOKEN);
    expect(raw).not.toContain("ACC0DE11");
    expect(raw).not.toContain("ACC0DE22");

    const creds = loadCredentials(t.db, ENV, clock);
    expect(creds).toEqual({ ok: true, uid: FAKE_UID, token: FAKE_TOKEN, region: "us", expiresAt: clock + 7_776_000_000 });
    expect(listSyncLog(t.db, { kinds: ["account"] })[0].detail).toMatch(/connected \(2 printers\)/);
    expect(JSON.stringify(listSyncLog(t.db))).not.toMatch(/robin@example\.com|fake-access-token/);
  });

  it("expired and wrong codes are field errors; nothing is stored", async () => {
    for (const [code, reason] of [
      [1, "code_expired"],
      [2, "code_wrong"],
    ] as const) {
      const { deps: d } = deps(happyCloudRoutes({ "POST /v1/user-service/user/login": { status: 400, json: { code } } }));
      const e = await errorOf(completeCodeLogin(t.db, { email: "robin@example.com", code: "123456" }, d));
      expect(e.reason).toBe(reason);
      expect(e.field).toBe("code");
      expect(getAccountRow(t.db)).toBeNull();
    }
  });

  it("2FA accounts get a plain explanation and nothing is attempted on the website route", async () => {
    const { deps: d, cloud } = deps(happyCloudRoutes({ "POST /v1/user-service/user/login": { json: { accessToken: "", loginType: "tfa", tfaKey: "abc" } } }));
    const e = await errorOf(completeCodeLogin(t.db, { email: "robin@example.com", code: "123456" }, d));
    expect(e.reason).toBe("tfa_required");
    expect(e.message).toMatch(/two-factor/);
    expect(e.message).toMatch(/turn off two-factor authentication in your Bambu account settings/);
    expect(cloud.calls.map((c) => c.path)).toEqual(["/v1/user-service/user/login"]);
    expect(getAccountRow(t.db)).toBeNull();
  });

  it("a Cloudflare challenge surfaces as a cloud 'blocked' error", async () => {
    const { deps: d } = deps(
      happyCloudRoutes({ "POST /v1/user-service/user/login": { status: 403, body: "<html>Just a moment...</html>", headers: { "cf-mitigated": "challenge" } } }),
    );
    const e = await errorOf(completeCodeLogin(t.db, { email: "robin@example.com", code: "123456" }, d));
    expect(e.reason).toBe("cloud");
    expect(e.cloudKind).toBe("blocked");
    expect(e.message).toMatch(/won't try to get around/);
  });
});

describe("credentials, expiry and disconnect", () => {
  async function connect() {
    const { deps: d } = deps();
    await completeCodeLogin(t.db, { email: "robin@example.com", code: "123456" }, d);
  }

  it("summary warns 7 days ahead and reports expiry", async () => {
    await connect();
    const s = getAccountSummary(t.db, clock)!;
    expect(s).toMatchObject({ email: "robin@example.com", daysLeft: 90, expiringSoon: false, expired: false, rejected: false });
    expect(JSON.stringify(s)).not.toContain(FAKE_TOKEN);
    const soon = getAccountSummary(t.db, s.expiresAt - TOKEN_WARNING_MS + 1)!;
    expect(soon.expiringSoon).toBe(true);
    const gone = getAccountSummary(t.db, s.expiresAt)!;
    expect(gone).toMatchObject({ expired: true, expiringSoon: false, daysLeft: 0 });
    expect(loadCredentials(t.db, ENV, s.expiresAt)).toMatchObject({ ok: false, problem: "token_expired" });
  });

  it("explains a missing key or a changed key instead of throwing", async () => {
    await connect();
    expect(loadCredentials(t.db, {}, clock)).toMatchObject({ ok: false, problem: "key_missing" });
    expect(loadCredentials(t.db, { SPOOLROOM_SECRETS_KEY: "2e".repeat(32) }, clock)).toMatchObject({ ok: false, problem: "token_unreadable" });
  });

  it("a refused token marks the account (reconnect banner) and stops credential use", async () => {
    await connect();
    markTokenRejected(t.db, "The Bambu MQTT broker refused the token (CONNACK 5)", clock);
    expect(getAccountSummary(t.db, clock)).toMatchObject({ rejected: true, authError: expect.stringMatching(/CONNACK 5/) });
    expect(loadCredentials(t.db, ENV, clock)).toMatchObject({ ok: false, problem: "token_rejected" });
    // A new code login clears it.
    await connect();
    expect(getAccountSummary(t.db, clock)?.rejected).toBe(false);
  });

  it("withCloudAccess marks the token refused on HTTP 401", async () => {
    await connect();
    const { deps: d } = deps(happyCloudRoutes({ "GET /v1/iot-service/api/user/bind": { status: 401, json: { message: "expired" } } }));
    await expect(withCloudAccess(t.db, (http, token) => http.getBoundDevices(token), d)).rejects.toMatchObject({ kind: "unauthorized" });
    expect(getAccountSummary(t.db, clock)?.rejected).toBe(true);
    await expect(withCloudAccess(t.db, async () => 1, d)).rejects.toMatchObject({ reason: "token_rejected" });
  });

  it("refreshBoundDevices replaces the printer list", async () => {
    await connect();
    const { deps: d } = deps(
      happyCloudRoutes({ "GET /v1/iot-service/api/user/bind": { json: { devices: [{ dev_id: "22E00C000000002", name: "Renamed P2S", dev_product_name: "P2S" }] } } }),
    );
    // "Refresh printers" right after the connect read the list: refused without a request.
    clock += 1000;
    await expect(refreshBoundDevices(t.db, { ...d, manual: true })).rejects.toMatchObject({ reason: "refresh_too_soon" });
    clock += MANUAL_DEVICE_REFRESH_MIN_MS;
    const devices = await refreshBoundDevices(t.db, { ...d, manual: true });
    expect(devices.map((x) => x.name)).toEqual(["Renamed P2S"]);
    expect(listDevices(t.db).map((x) => x.serial)).toEqual(["22E00C000000002"]);
    expect(getAccountRow(t.db)?.devicesFetchedAt).toBe(clock);
    // A second tap within 5 minutes makes no bind call.
    clock += 60_000;
    await expect(refreshBoundDevices(t.db, { ...d, manual: true })).rejects.toMatchObject({ reason: "refresh_too_soon" });
  });

  it("disconnect deletes the token row and the printer list", async () => {
    await connect();
    disconnectBambuAccount(t.db, clock);
    expect(getAccountRow(t.db)).toBeNull();
    expect(listDevices(t.db)).toEqual([]);
    expect(loadCredentials(t.db, ENV, clock)).toMatchObject({ ok: false, problem: "not_connected" });
    expect(listSyncLog(t.db, { kinds: ["account"] })[0].detail).toMatch(/disconnected; token deleted/);
    const n = (t.sqlite.prepare("select count(*) as n from printer_sync_account").get() as { n: number }).n;
    expect(n).toBe(0);
  });
});
