// Bambu Cloud HTTP client with a mocked fetch (never the real api.bambulab.com).
import { describe, expect, it } from "vitest";
import {
  BambuCloudError,
  BambuHttpClient,
  COOLDOWN,
  looksLikeCloudflare,
  memoryLedger,
  resolveApiBase,
  resolveMqttUrl,
  SPOOLROOM_USER_AGENT,
} from "../cloud-http";
import packageJson from "../../../../package.json";
import { FAKE_TOKEN, fakeCloud, happyCloudRoutes } from "./fake-cloud";

function client(routes: Parameters<typeof fakeCloud>[0], opts: { now?: () => number; hourlyCap?: number; timeoutMs?: number } = {}) {
  const cloud = fakeCloud(routes);
  const ledger = memoryLedger();
  const http = new BambuHttpClient({ baseUrl: "https://api.example.test", fetchImpl: cloud.fetchImpl, ledger, ...opts });
  return { http, cloud, ledger };
}

async function rejection(p: Promise<unknown>): Promise<BambuCloudError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof BambuCloudError) return e;
    throw e;
  }
  throw new Error("expected a BambuCloudError");
}

describe("Bambu Cloud HTTP client", () => {
  it("identifies itself honestly on every request", async () => {
    const { http, cloud } = client(happyCloudRoutes());
    await http.getBoundDevices(FAKE_TOKEN);
    const h = cloud.calls[0].headers;
    expect(SPOOLROOM_USER_AGENT).toBe(`SPOOLROOM/${packageJson.version}`);
    expect(h["user-agent"]).toBe(SPOOLROOM_USER_AGENT);
    expect(h["x-bbl-client-name"]).toBe("SPOOLROOM");
    expect(h.authorization).toBe(`Bearer ${FAKE_TOKEN}`);
    expect(JSON.stringify(h)).not.toMatch(/bambu_network_agent|OrcaSlicer|BambuStudio|Mozilla|Handy/i);
  });

  it("sends the email code and logs in with the code only (no password field)", async () => {
    const { http, cloud } = client(happyCloudRoutes());
    await http.sendEmailCode("robin@example.com");
    const r = await http.loginWithCode("robin@example.com", "123456");
    expect(r).toEqual({ kind: "token", accessToken: FAKE_TOKEN, expiresInS: 7776000 });
    expect(cloud.calls[0].body).toEqual({ email: "robin@example.com", type: "codeLogin" });
    expect(cloud.calls[1].body).toEqual({ account: "robin@example.com", code: "123456" });
    expect(JSON.stringify(cloud.calls.map((c) => c.body))).not.toMatch(/password/i);
  });

  it("maps code login answers: expired, wrong, tfa, unexpected", async () => {
    const answers = [
      [{ status: 400, json: { code: 1, error: "expired" } }, { kind: "expired" }],
      [{ status: 400, json: { code: 2, error: "wrong" } }, { kind: "wrong" }],
      [{ status: 200, json: { accessToken: "", loginType: "tfa", tfaKey: "k" } }, { kind: "tfa" }],
      [{ status: 400, json: { code: 7 } }, { kind: "unexpected" }],
      [{ status: 200, json: { loginType: "verifyCode" } }, { kind: "unexpected" }],
    ] as const;
    for (const [reply, expected] of answers) {
      const { http } = client({ "POST /v1/user-service/user/login": reply });
      expect(await http.loginWithCode("a@b.co", "123456")).toMatchObject(expected);
    }
  });

  it("reads the uid from /my/preference and keeps only serial, name, model and online from bind", async () => {
    const { http } = client(happyCloudRoutes());
    expect(await http.getUid(FAKE_TOKEN)).toBe("1234567890");
    const devices = await http.getBoundDevices(FAKE_TOKEN);
    expect(devices).toEqual([
      { serial: "01P00C000000001", name: "Workshop P1S", modelCode: "C12", productName: "P1S", online: true },
      { serial: "22E00C000000002", name: "Office P2S", modelCode: "N7", productName: "P2S", online: false },
    ]);
    expect(JSON.stringify(devices)).not.toMatch(/ACC0DE11|ACC0DE22|access/);
  });

  it("detects a Cloudflare challenge: blocked, cooldown for automatic calls, no retry storm", async () => {
    let t = 1_000_000;
    const { http, cloud } = client(
      {
        "GET /v1/iot-service/api/user/bind": {
          status: 403,
          body: "<html><title>Just a moment...</title>cf-chl</html>",
          headers: { "cf-mitigated": "challenge", server: "cloudflare" },
        },
      },
      { now: () => t },
    );
    const e = await rejection(http.getBoundDevices(FAKE_TOKEN));
    expect(e.kind).toBe("blocked");
    expect(e.retryAt).toBe(t + COOLDOWN.blockedMs);
    // Automatic calls are refused without touching the network.
    const again = await rejection(http.getBoundDevices(FAKE_TOKEN));
    expect(again.kind).toBe("cooling_down");
    expect(cloud.calls).toHaveLength(1);
    expect(http.cooldown?.kind).toBe("blocked");
    // A person's tap may try again (within the cap).
    const manual = await rejection(http.getBoundDevices(FAKE_TOKEN, true));
    expect(manual.kind).toBe("blocked");
    expect(cloud.calls).toHaveLength(2);
    t += COOLDOWN.blockedMs + 1;
    expect(http.cooldown).toBeNull();
  });

  it("401 / 403 without Cloudflare = unauthorized (no cooldown)", async () => {
    for (const status of [401, 403]) {
      const { http } = client({ "GET /v1/design-user-service/my/preference": { status, json: { message: "token invalid" } } });
      const e = await rejection(http.getUid(FAKE_TOKEN));
      expect(e.kind).toBe("unauthorized");
      expect(http.cooldown).toBeNull();
    }
  });

  it("429 honours Retry-After; 5xx and network errors back off exponentially, and a success resets", async () => {
    let t = 5_000_000;
    let mode: "429" | "500" | "net" | "ok" = "429";
    const { http } = client(
      {
        "GET /v1/iot-service/api/user/bind": (() => {
          if (mode === "429") return { status: 429, json: {}, headers: { "retry-after": "120" } };
          if (mode === "500") return { status: 502, json: {} };
          return { json: { devices: [] } };
        }) as never,
      },
      { now: () => t },
    );
    const e1 = await rejection(http.getBoundDevices(FAKE_TOKEN));
    expect(e1.kind).toBe("rate_limited");
    expect(e1.retryAt).toBe(t + 120_000);
    t += 121_000;
    mode = "500";
    const e2 = await rejection(http.getBoundDevices(FAKE_TOKEN));
    expect(e2.kind).toBe("unavailable");
    expect(e2.retryAt).toBe(t + COOLDOWN.unavailableMs * 2); // second failure in a row
    t += COOLDOWN.unavailableMs * 2 + 1;
    mode = "ok";
    expect(await http.getBoundDevices(FAKE_TOKEN)).toEqual([]);
    expect(http.cooldown).toBeNull();
    void mode;
  });

  it("times out after the configured limit (unavailable)", async () => {
    const { http } = client({ "GET /v1/iot-service/api/user/bind": "hang" }, { timeoutMs: 50 });
    const e = await rejection(http.getBoundDevices(FAKE_TOKEN));
    expect(e.kind).toBe("unavailable");
  });

  it("network errors are unavailable", async () => {
    const { http } = client({ "GET /v1/iot-service/api/user/bind": "network-error" });
    expect((await rejection(http.getBoundDevices(FAKE_TOKEN))).kind).toBe("unavailable");
  });

  it("enforces the hourly cap across all calls, without sending", async () => {
    let t = 0;
    const { http, cloud, ledger } = client(happyCloudRoutes(), { now: () => t, hourlyCap: 3 });
    await http.getUid(FAKE_TOKEN);
    await http.getUid(FAKE_TOKEN);
    await http.getUid(FAKE_TOKEN, true);
    const e = await rejection(http.getUid(FAKE_TOKEN, true));
    expect(e.kind).toBe("cap_reached");
    expect(e.message).toMatch(/3 times/);
    expect(cloud.calls).toHaveLength(3);
    expect(ledger.entries.map((x) => x.path)).toEqual(Array(3).fill("/v1/design-user-service/my/preference"));
    t += 60 * 60 * 1000 + 1;
    await http.getUid(FAKE_TOKEN);
    expect(cloud.calls).toHaveLength(4);
  });

  it("task history: limited query, raw hits", async () => {
    const { http, cloud } = client({ "GET /v1/user-service/my/tasks": { json: { total: 1, hits: [{ id: 42, deviceId: "X" }] } } });
    expect(await http.getTasks(FAKE_TOKEN, { deviceId: "01P00C000000001", limit: 500 })).toEqual([{ id: 42, deviceId: "X" }]);
    expect(cloud.calls[0].query).toEqual({ deviceId: "01P00C000000001", limit: "50" });
  });

  it("bad JSON on 200 is bad_response", async () => {
    const { http } = client({ "GET /v1/iot-service/api/user/bind": { status: 200, body: "<html>maintenance</html>" } });
    expect((await rejection(http.getBoundDevices(FAKE_TOKEN))).kind).toBe("bad_response");
  });
});

describe("Cloudflare detection", () => {
  it("needs a challenge marker, not just a status", () => {
    const h = (o: Record<string, string>) => new Headers(o);
    expect(looksLikeCloudflare(403, h({ "cf-mitigated": "challenge" }), "")).toBe(true);
    expect(looksLikeCloudflare(200, h({ "cf-mitigated": "challenge" }), "")).toBe(true);
    expect(looksLikeCloudflare(403, h({ "content-type": "text/html" }), "Attention Required! | Cloudflare")).toBe(true);
    expect(looksLikeCloudflare(429, h({}), "error 1015 cloudflare")).toBe(true);
    expect(looksLikeCloudflare(403, h({ "content-type": "application/json" }), '{"message":"forbidden"}')).toBe(false);
    expect(looksLikeCloudflare(401, h({}), "cloudflare")).toBe(false);
  });
});

describe("endpoint overrides", () => {
  it("are honoured only for localhost (a planted .env line can't redirect the token)", () => {
    expect(resolveApiBase("us", {})).toBe("https://api.bambulab.com");
    expect(resolveMqttUrl("us", {})).toBe("mqtts://us.mqtt.bambulab.com:8883");
    expect(resolveApiBase("us", { SPOOLROOM_BAMBU_API_URL: "http://127.0.0.1:4000" })).toBe("http://127.0.0.1:4000");
    expect(resolveMqttUrl("us", { SPOOLROOM_BAMBU_MQTT_URL: "mqtt://localhost:1883" })).toBe("mqtt://localhost:1883");
    const warn = console.warn;
    console.warn = () => {};
    try {
      expect(resolveApiBase("us", { SPOOLROOM_BAMBU_API_URL: "https://evil.example.com" })).toBe("https://api.bambulab.com");
      expect(resolveMqttUrl("us", { SPOOLROOM_BAMBU_MQTT_URL: "mqtt://10.0.0.5:1883" })).toBe("mqtts://us.mqtt.bambulab.com:8883");
      expect(resolveMqttUrl("us", { SPOOLROOM_BAMBU_MQTT_URL: "http://localhost:1883" })).toBe("mqtts://us.mqtt.bambulab.com:8883");
    } finally {
      console.warn = warn;
    }
  });
});
