import { FAKE_BAMBU_API_URL } from "../env.mjs";

export * from "./fake-bambu-constants.mjs";

// Test-side client for the fake Bambu Cloud's control API (e2e/support/fake-bambu.mjs, run by
// e2e/start-server.mjs). Plain Node fetch to 127.0.0.1; nothing here reaches Bambu.

export interface FakeHttpCall {
  at: number;
  method: string;
  path: string;
  query: Record<string, string>;
  userAgent: string | null;
  clientName: string | null;
  token: "none" | "unknown" | "ok" | "revoked";
  body: Record<string, unknown> | null;
}

export interface FakePublish {
  at: number;
  clientId: string;
  topic: string;
  payload: string;
}

export interface FakeState {
  calls: FakeHttpCall[];
  publishes: FakePublish[];
  connects: { at: number; clientId: string; username: string | null; token: string; ok: boolean; returnCode: number }[];
  subscriptions: { at: number; clientId: string; topic: string }[];
  reports: { at: number; serial: string }[];
  connectedClients: string[];
}

async function control<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${FAKE_BAMBU_API_URL}/__e2e/${path}`, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`fake Bambu ${method} ${path}: ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

export const fakeBambu = {
  reset: () => control<{ ok: true }>("POST", "reset"),
  configure: (cfg: { expiresInS?: number; tasks?: unknown[]; bindDevices?: unknown[] }) => control<{ ok: true }>("POST", "config", cfg),
  /** The "printer" speaks: the broker publishes the payload on device/<serial>/report. Returns the publish time (epoch ms). */
  report: async (serial: string, payload: unknown) => (await control<{ publishedAt: number }>("POST", "report", { serial, payload })).publishedAt,
  revokeTokens: () => control<{ revoked: number }>("POST", "revoke-tokens"),
  kick: () => control<{ kicked: number }>("POST", "kick"),
  state: () => control<FakeState>("GET", "state"),
};
