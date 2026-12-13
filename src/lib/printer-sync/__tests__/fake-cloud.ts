/**
 * Test helper: a mocked fetch standing in for api.bambulab.com (never the real one). Routes are
 * "METHOD /path" -> handler returning { status, json | body, headers }. Every call is recorded
 * with its headers and parsed body so tests can check the honest identity and what was sent.
 */
export interface FakeCall {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: unknown;
}

export interface FakeReply {
  status?: number;
  json?: unknown;
  body?: string;
  headers?: Record<string, string>;
}

export type FakeRoute = FakeReply | ((call: FakeCall) => FakeReply | Promise<FakeReply>) | "network-error" | "hang";

export function fakeCloud(routes: Record<string, FakeRoute>) {
  const calls: FakeCall[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    let body: unknown = undefined;
    if (typeof init?.body === "string") {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    const call: FakeCall = { method: init?.method ?? "GET", path: url.pathname, query: Object.fromEntries(url.searchParams), headers, body };
    calls.push(call);
    const route = routes[`${call.method} ${call.path}`];
    if (route === undefined) return new Response(JSON.stringify({ message: "not found" }), { status: 404, headers: { "content-type": "application/json" } });
    if (route === "network-error") throw new TypeError("fetch failed");
    if (route === "hang") {
      return await new Promise<Response>((_, reject) => {
        const signal = init?.signal;
        signal?.addEventListener("abort", () => reject(signal.reason ?? new Error("aborted")));
      });
    }
    const reply = typeof route === "function" ? await route(call) : route;
    const text = reply.body ?? (reply.json === undefined ? "" : JSON.stringify(reply.json));
    return new Response(text, {
      status: reply.status ?? 200,
      headers: { "content-type": reply.body !== undefined ? "text/html" : "application/json", ...reply.headers },
    });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

/** Fictional bind answer: two printers, with access codes that must never be stored. */
export const FAKE_BIND = {
  message: "success",
  devices: [
    {
      dev_id: "01P00C000000001",
      name: "Workshop P1S",
      online: true,
      print_status: "IDLE",
      dev_model_name: "C12",
      dev_product_name: "P1S",
      dev_access_code: "ACC0DE11",
      nozzle_diameter: 0.4,
    },
    {
      dev_id: "22E00C000000002",
      name: "Office P2S",
      online: false,
      print_status: "OFFLINE",
      dev_model_name: "N7",
      dev_product_name: "P2S",
      dev_access_code: "ACC0DE22",
    },
  ],
};

export const FAKE_TOKEN = "fake-access-token-AAAA.BBBB.CCCC";
export const FAKE_UID = "1234567890";

/** The happy path of a code login. */
export function happyCloudRoutes(overrides: Record<string, FakeRoute> = {}): Record<string, FakeRoute> {
  return {
    "POST /v1/user-service/user/sendemail/code": { json: { message: "success" } },
    "POST /v1/user-service/user/login": { json: { accessToken: FAKE_TOKEN, refreshToken: FAKE_TOKEN, expiresIn: 7776000, loginType: "" } },
    "GET /v1/design-user-service/my/preference": { json: { uid: Number(FAKE_UID), name: "someone" } },
    "GET /v1/iot-service/api/user/bind": { json: FAKE_BIND },
    ...overrides,
  };
}
