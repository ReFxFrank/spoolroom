// GET /api/ha/v1/state against docs/home-assistant.md on a real migrated database: 200 with the
// strict contract, no-store, no Origin needed; 401 + WWW-Authenticate for missing, malformed,
// unknown and revoked tokens; session cookies ignored; per-IP limits first, per-token after
// authentication (made-up tokens create no counters); 503 without the token in the log; and a static
// scan that the route and src/lib/ha never read cookies or sessions and never log tokens.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/client";
import { haTokens } from "@/db/schema/home-assistant";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";

const state = vi.hoisted(() => ({ db: undefined as unknown as Db }));
vi.mock("@/db/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/db/client")>()),
  getDb: () => state.db,
}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {},
}));

const route = await import("@/app/api/ha/v1/state/route");
const { createHaToken, revokeHaToken } = await import("../tokens");
const { HA_RATE_LIMITS } = await import("../http");
const { haStateSchema } = await import("../state-schema");
const { resetTvRateLimits, TV_IP_GROUP_FACTOR, tvRateLimitKeyCount } = await import("@/lib/tv/rate-limit");
const { seedTvDashboard } = await import("../../../../test/tv/dashboard-seed");
const { createOwner } = await import("@/lib/auth/owner");
const { createSession } = await import("@/lib/auth/session-store");
const { sessionCookieName } = await import("@/lib/auth/cookies");

let t: TestDb;
let ipCounter = 0;
beforeEach(() => {
  t = openTestDb();
  state.db = t.db;
  resetTvRateLimits();
  ipCounter += 1;
});
afterEach(() => t.close());

/** A request as Home Assistant's RESTful integration sends it: no Origin, no cookies. */
function haRequest(init: { token?: string; ip?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { "x-forwarded-for": init.ip ?? `203.0.113.${ipCounter % 250}`, ...init.headers };
  if (init.token !== undefined) headers.authorization = `Bearer ${init.token}`;
  return new Request("http://localhost:3000/api/ha/v1/state", { method: "GET", headers });
}

async function read(res: Response) {
  const text = await res.text();
  return { status: res.status, json: text ? (JSON.parse(text) as Record<string, unknown>) : undefined, headers: res.headers };
}

describe("GET /api/ha/v1/state", () => {
  it("200 with the strict contract on a seeded household; JSON, no-store; last used recorded", async () => {
    seedTvDashboard(t.db, { now: Date.now(), withP2S: true, upkeep: true });
    const { token } = createHaToken(t.db, "Home Assistant");
    const r = await read(await route.GET(haRequest({ token })));
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(haStateSchema.parse(r.json)).toBeTruthy();
    expect((r.json!.printers as unknown[]).length).toBe(2);
    expect(t.db.select().from(haTokens).get()!.lastUsedAt).not.toBeNull();
  });

  it("works on an empty database (no Bambu account, nothing added yet)", async () => {
    const { token } = createHaToken(t.db, "Home Assistant");
    const r = await read(await route.GET(haRequest({ token })));
    expect(r.status).toBe(200);
    expect(haStateSchema.parse(r.json)).toMatchObject({ printers: [], lowStock: [], lastPrint: null });
  });

  it("401 + WWW-Authenticate: Bearer for missing, malformed, unknown, TV and revoked tokens", async () => {
    const { token, summary } = createHaToken(t.db, "Home Assistant");
    for (const tok of [undefined, "", "spha_not-a-real-token", `spha_${"Z".repeat(43)}`, `sptv_${token.slice(5)}`]) {
      const r = await read(await route.GET(haRequest({ token: tok })));
      expect(r.status).toBe(401);
      expect(r.headers.get("www-authenticate")).toMatch(/^Bearer realm="SPOOLROOM Home Assistant"$/);
      expect(r.headers.get("cache-control")).toBe("no-store");
      expect(typeof r.json!.error).toBe("string");
    }
    expect((await route.GET(haRequest({ token }))).status).toBe(200);
    revokeHaToken(t.db, summary.id);
    expect((await route.GET(haRequest({ token }))).status).toBe(401);
  });

  it("ignores session cookies entirely: the owner's valid session opens nothing here", async () => {
    createOwner(t.db, { passwordHash: "$argon2id$owner" });
    const { token: session } = createSession(t.db, { actor: { kind: "owner" } });
    const cookie = `${sessionCookieName()}=${session}`;
    expect((await route.GET(haRequest({ headers: { cookie } }))).status).toBe(401);
    const { token } = createHaToken(t.db, "Home Assistant");
    expect((await route.GET(haRequest({ token, headers: { cookie: `${sessionCookieName()}=junk` } }))).status).toBe(200);
  });

  it("server trouble is a 503 with Retry-After, never 401, and the log never has the token", async () => {
    const { token } = createHaToken(t.db, "Home Assistant");
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    t.sqlite.exec("alter table reorder_rules rename to reorder_rules_gone");
    const broken = await read(await route.GET(haRequest({ token })));
    expect(broken.status).toBe(503);
    expect(broken.headers.get("retry-after")).toBe("10");
    expect(JSON.stringify(errors.mock.calls)).not.toContain(token);
    errors.mockRestore();
    t.sqlite.exec("alter table reorder_rules_gone rename to reorder_rules");
    expect((await route.GET(haRequest({ token }))).status).toBe(200);
  });
});

describe("rate limits", () => {
  it("per token: generous, then 429 with Retry-After; another token is unaffected", async () => {
    const { token } = createHaToken(t.db, "A");
    const other = createHaToken(t.db, "B").token;
    for (let i = 0; i < HA_RATE_LIMITS.state.max; i++) expect((await route.GET(haRequest({ token }))).status).toBe(200);
    const limited = await route.GET(haRequest({ token }));
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await route.GET(haRequest({ token: other }))).status).toBe(200);
  });

  it("per IP first: made-up tokens hit the IP cap, create no token counters, and a limited IP gets 429 even with a valid token", async () => {
    const { token } = createHaToken(t.db, "A");
    const ip = "203.0.113.251";
    const counts = new Map<number, number>();
    for (let i = 0; i < HA_RATE_LIMITS.stateIp.max + 500; i++) {
      const res = await route.GET(haRequest({ token: `spha_${i.toString(36).padStart(43, "x")}`, ip }));
      counts.set(res.status, (counts.get(res.status) ?? 0) + 1);
    }
    expect(counts.get(401)).toBe(HA_RATE_LIMITS.stateIp.max);
    expect(counts.get(429)).toBe(500);
    expect(tvRateLimitKeyCount("token")).toBe(0);
    expect((await route.GET(haRequest({ token, ip }))).status).toBe(429);
    expect((await route.GET(haRequest({ token, ip: "198.51.100.9" }))).status).toBe(200);
  });

  it("rotating /64s inside one IPv6 /48 gets the block's budget, then 429", async () => {
    const cap = HA_RATE_LIMITS.stateIp.max * TV_IP_GROUP_FACTOR;
    let passed = 0;
    for (let n = 0; n < cap + 100; n++) {
      const res = await route.GET(haRequest({ token: "junk", ip: `2001:db8:99:${n.toString(16)}::1` }));
      if (res.status !== 429) passed += 1;
    }
    expect(passed).toBe(cap);
  });
});

// ---------------------------------------------------------------------------------- static scan

const SRC = path.resolve(import.meta.dirname, "../../..");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return name === "__tests__" ? [] : walk(full);
    return /\.(ts|tsx)$/.test(name) ? [full] : [];
  });
}

describe("static: the Home Assistant API never reads cookies or sessions, never checks Origin, never logs tokens", () => {
  const files = [...walk(path.join(SRC, "app", "api", "ha")), ...walk(path.join(SRC, "lib", "ha"))];

  it("finds the one route", () => {
    expect(files.filter((f) => f.endsWith("route.ts")).map((f) => path.relative(SRC, f).replaceAll("\\", "/"))).toEqual(["app/api/ha/v1/state/route.ts"]);
  });

  it("no cookies(), headers() from next/headers, sessions or the Origin check", () => {
    for (const f of files) {
      const code = readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");
      expect(code, path.relative(SRC, f)).not.toMatch(/next\/headers|\bcookies\s*\(|getSession|requireSession|requireOwner|requireApi|rejectForeignOrigin|checkRequestOrigin|sessionCookie/);
    }
  });

  it("log lines never mention a token", () => {
    const actions = path.join(SRC, "app", "(app)", "settings", "home-assistant", "actions.ts");
    for (const f of [...files, actions]) {
      for (const line of readFileSync(f, "utf8").split("\n")) {
        if (/console\.(log|info|warn|error)/.test(line)) expect(line, path.relative(SRC, f)).not.toMatch(/token|authorization/i);
      }
    }
  });
});
