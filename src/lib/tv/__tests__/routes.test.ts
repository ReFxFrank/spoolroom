// The /api/tv/* route handlers against docs/tv-api.md on a real migrated database: status codes,
// bodies, Cache-Control, WWW-Authenticate, Retry-After, no Origin needed, session cookies ignored,
// and a static scan that these routes never read cookies or sessions and never log tokens.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/client";
import { tvDevices, tvPairings } from "@/db/schema/tv";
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

const startRoute = await import("@/app/api/tv/pair/start/route");
const pollRoute = await import("@/app/api/tv/pair/poll/route");
const dashboardRoute = await import("@/app/api/tv/dashboard/route");
const unpairRoute = await import("@/app/api/tv/unpair/route");
const pictureRoute = await import("@/app/api/tv/pictures/[key]/route");
const helloRoute = await import("@/app/api/tv/hello/route");
const { seedTvDashboard, seedTvPicture } = await import("../../../../test/tv/dashboard-seed");
const { productPictures } = await import("@/lib/pictures/service");
const { createProduct } = await import("@/lib/inventory/products");
const { approvePairing, revokeTv } = await import("../pairing");
const { resetTvRateLimits, TV_IP_GROUP_FACTOR, TV_RATE_LIMITS, tvRateLimitKeyCount } = await import("../rate-limit");
const { tvDashboardSchema } = await import("../dashboard-schema");
const { createOwner } = await import("@/lib/auth/owner");
const { createSession } = await import("@/lib/auth/session-store");
const { sessionCookieName } = await import("@/lib/auth/cookies");

const BASE = "http://localhost:3000";
const OWNER = { ip: "198.51.100.20", sessionKey: "s1" };
let t: TestDb;
let ipCounter = 0;

beforeEach(() => {
  t = openTestDb();
  state.db = t.db;
  resetTvRateLimits();
  ipCounter += 1;
});
afterEach(() => t.close());

/** A request as Roku's roUrlTransfer sends it: no Origin, no cookies, from one IP behind Caddy. */
function tvRequest(pathname: string, init: { method?: string; body?: unknown; raw?: string; token?: string; ip?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { "x-forwarded-for": init.ip ?? `203.0.113.${ipCounter % 250}`, ...init.headers };
  if ((init.body !== undefined || init.raw !== undefined) && !Object.keys(init.headers ?? {}).some((k) => k.toLowerCase() === "content-type")) {
    headers["content-type"] = "application/json";
  }
  if (init.token) headers.authorization = `Bearer ${init.token}`;
  return new Request(`${BASE}${pathname}`, {
    method: init.method ?? "POST",
    headers,
    body: init.raw ?? (init.body === undefined ? undefined : JSON.stringify(init.body)),
  });
}

async function read(res: Response) {
  const text = await res.text();
  return { status: res.status, json: text ? (JSON.parse(text) as Record<string, unknown>) : undefined, headers: res.headers };
}

async function pairTv(): Promise<string> {
  const start = await read(await startRoute.POST(tvRequest("/api/tv/pair/start", { body: { deviceName: "Bedroom Roku TV", deviceModel: "Roku TV (7000X)", deviceId: "abc" } })));
  approvePairing(t.db, { code: start.json!.pairCode }, OWNER);
  const poll = await read(await pollRoute.POST(tvRequest("/api/tv/pair/poll", { body: { pollToken: start.json!.pollToken } })));
  expect(poll.json).toMatchObject({ status: "approved" });
  return poll.json!.token as string;
}

describe("POST /api/tv/pair/start", () => {
  it("200 with code, poll token and timing; JSON, no-store; no Origin needed", async () => {
    const t0 = Date.now();
    const r = await read(await startRoute.POST(tvRequest("/api/tv/pair/start", { body: { deviceName: "Bedroom Roku TV" } })));
    expect(r.status).toBe(200);
    expect(Object.keys(r.json!).sort()).toEqual(["expiresAt", "expiresInSec", "intervalMs", "pairCode", "pollToken"]);
    expect(r.json!.pairCode).toMatch(/^[ACDEFHJKMNPRTUVWXY3479]{6}$/);
    expect(r.json!.pollToken).toMatch(/^sptvp_[A-Za-z0-9_-]{43}$/);
    expect(r.json!.expiresAt as number).toBeGreaterThanOrEqual(t0 + 600_000);
    expect(r.json).toMatchObject({ expiresInSec: 600, intervalMs: 5000 });
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("content-type")).toBe("application/json; charset=utf-8");
  });

  it("400 with an error for a missing deviceName, a non-object or a broken body", async () => {
    for (const req of [
      tvRequest("/api/tv/pair/start", { body: {} }),
      tvRequest("/api/tv/pair/start", { body: [] }),
      tvRequest("/api/tv/pair/start", { raw: "{not json" }),
      tvRequest("/api/tv/pair/start", { raw: "" }),
    ]) {
      const r = await read(await startRoute.POST(req));
      expect(r.status).toBe(400);
      expect(typeof r.json!.error).toBe("string");
      expect(r.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("429 with Retry-After once an IP asks for too many codes", async () => {
    const ip = "192.0.2.77";
    for (let i = 0; i < TV_RATE_LIMITS.pairStart.max; i++) {
      // Different device ids so each call leaves a pending code (the per-IP pending cap is 5).
      const r = await startRoute.POST(tvRequest("/api/tv/pair/start", { ip, body: { deviceName: "TV", deviceId: `d${i % 2}` } }));
      expect(r.status).toBe(200);
    }
    const limited = await read(await startRoute.POST(tvRequest("/api/tv/pair/start", { ip, body: { deviceName: "TV" } })));
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(typeof limited.json!.error).toBe("string");
  });
});

describe("JSON only (review fix auth-1): a web page can't call the POST routes through a visitor's browser", () => {
  // A cross-site page can send a POST without a CORS preflight only as text/plain, form-urlencoded or
  // multipart. Those (and a missing type) are refused with 415 before any counter or the body is touched.
  const simple = ["text/plain", "text/plain;charset=UTF-8", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x"];

  it("pair/start, pair/poll and unpair answer 415 for every non-JSON type, and create nothing", async () => {
    for (const type of [...simple, undefined]) {
      const headers = type ? { "content-type": type } : { "content-type": "" };
      const startRes = await read(await startRoute.POST(tvRequest("/api/tv/pair/start", { raw: JSON.stringify({ deviceName: "Evil page" }), headers })));
      expect(startRes.status).toBe(415);
      expect(startRes.headers.get("cache-control")).toBe("no-store");
      expect(typeof startRes.json!.error).toBe("string");
      expect((await pollRoute.POST(tvRequest("/api/tv/pair/poll", { raw: JSON.stringify({ pollToken: "sptvp_x" }), headers }))).status).toBe(415);
      expect((await unpairRoute.POST(tvRequest("/api/tv/unpair", { raw: "{}", headers, token: `sptv_${"A".repeat(43)}` }))).status).toBe(415);
    }
    expect(t.db.select().from(tvPairings).all()).toEqual([]);
  });

  it("refused types don't spend the home's pair/start limit", async () => {
    const ip = "192.0.2.66";
    for (let i = 0; i < TV_RATE_LIMITS.pairStart.max * 3; i++) {
      await startRoute.POST(tvRequest("/api/tv/pair/start", { ip, raw: JSON.stringify({ deviceName: "Evil" }), headers: { "content-type": "text/plain" } }));
    }
    const real = await startRoute.POST(tvRequest("/api/tv/pair/start", { ip, body: { deviceName: "Robin's Roku" } }));
    expect(real.status).toBe(200);
  });

  it("application/json with parameters and any letter case is accepted", async () => {
    const r = await startRoute.POST(tvRequest("/api/tv/pair/start", { raw: JSON.stringify({ deviceName: "Roku" }), headers: { "content-type": "Application/JSON; charset=utf-8" } }));
    expect(r.status).toBe(200);
  });
});

describe("POST /api/tv/pair/poll", () => {
  it("pending, approved with the token exactly once, then expired", async () => {
    const start = await read(await startRoute.POST(tvRequest("/api/tv/pair/start", { body: { deviceName: "Test Roku" } })));
    const pollToken = start.json!.pollToken as string;
    const first = await read(await pollRoute.POST(tvRequest("/api/tv/pair/poll", { body: { pollToken } })));
    expect(first).toMatchObject({ status: 200, json: { status: "pending" } });
    expect(first.headers.get("cache-control")).toBe("no-store");
    approvePairing(t.db, { code: start.json!.pairCode }, OWNER);
    const second = await read(await pollRoute.POST(tvRequest("/api/tv/pair/poll", { body: { pollToken } })));
    expect(second.json).toEqual({ status: "approved", token: expect.stringMatching(/^sptv_[A-Za-z0-9_-]{43}$/) });
    const third = await read(await pollRoute.POST(tvRequest("/api/tv/pair/poll", { body: { pollToken } })));
    expect(third.json).toEqual({ status: "expired" });
  });

  it("polling faster than intervalMs / 2: 429 with Retry-After", async () => {
    const start = await read(await startRoute.POST(tvRequest("/api/tv/pair/start", { body: { deviceName: "Test Roku" } })));
    const body = { pollToken: start.json!.pollToken };
    expect((await pollRoute.POST(tvRequest("/api/tv/pair/poll", { body }))).status).toBe(200);
    const fast = await read(await pollRoute.POST(tvRequest("/api/tv/pair/poll", { body })));
    expect(fast.status).toBe(429);
    expect(Number(fast.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
  });

  it("an unknown poll token is expired (200); a missing one is a 400", async () => {
    expect((await read(await pollRoute.POST(tvRequest("/api/tv/pair/poll", { body: { pollToken: "nope" } })))).json).toEqual({ status: "expired" });
    expect((await pollRoute.POST(tvRequest("/api/tv/pair/poll", { body: {} }))).status).toBe(400);
  });

  it("per-IP limit: 429 after too many polls from one address", async () => {
    const ip = "192.0.2.88";
    for (let i = 0; i < TV_RATE_LIMITS.pairPoll.max; i++) await pollRoute.POST(tvRequest("/api/tv/pair/poll", { ip, body: { pollToken: `x${i}` } }));
    expect((await pollRoute.POST(tvRequest("/api/tv/pair/poll", { ip, body: { pollToken: "x" } }))).status).toBe(429);
  });
});

describe("GET /api/tv/dashboard", () => {
  it("200 with the contract shape for a paired TV; no-store", async () => {
    const token = await pairTv();
    const r = await read(await dashboardRoute.GET(tvRequest("/api/tv/dashboard", { method: "GET", token })));
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(tvDashboardSchema.parse(r.json)).toBeTruthy();
    expect(t.db.select().from(tvDevices).get()!.lastSeenAt).not.toBeNull();
  });

  it("401 + WWW-Authenticate: Bearer without a token, with junk, and after revoke", async () => {
    const token = await pairTv();
    for (const tok of [undefined, "sptv_not-a-real-token", `sptv_${"Z".repeat(43)}`]) {
      const r = await read(await dashboardRoute.GET(tvRequest("/api/tv/dashboard", { method: "GET", token: tok })));
      expect(r.status).toBe(401);
      expect(r.headers.get("www-authenticate")).toMatch(/^Bearer/);
      expect(r.headers.get("cache-control")).toBe("no-store");
      expect(typeof r.json!.error).toBe("string");
    }
    revokeTv(t.db, t.db.select().from(tvDevices).get()!.id);
    expect((await dashboardRoute.GET(tvRequest("/api/tv/dashboard", { method: "GET", token }))).status).toBe(401);
  });

  it("ignores session cookies entirely: the owner's valid session opens nothing here", async () => {
    createOwner(t.db, { passwordHash: "$argon2id$owner" });
    const { token: session } = createSession(t.db, { actor: { kind: "owner" } });
    const r = await dashboardRoute.GET(tvRequest("/api/tv/dashboard", { method: "GET", headers: { cookie: `${sessionCookieName()}=${session}` } }));
    expect(r.status).toBe(401);
    // ...and a TV token works the same with or without a cookie.
    const tv = await pairTv();
    const withCookie = await dashboardRoute.GET(tvRequest("/api/tv/dashboard", { method: "GET", token: tv, headers: { cookie: `${sessionCookieName()}=junk` } }));
    expect(withCookie.status).toBe(200);
  });

  it("server trouble is a 503 with Retry-After (never 401), and the same token works afterwards", async () => {
    const token = await pairTv();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    t.sqlite.exec("alter table reorder_rules rename to reorder_rules_gone");
    const broken = await read(await dashboardRoute.GET(tvRequest("/api/tv/dashboard", { method: "GET", token })));
    expect(broken.status).toBe(503);
    expect(broken.headers.get("retry-after")).toBe("10");
    expect(broken.headers.get("cache-control")).toBe("no-store");
    // The log line names the route, never the token.
    expect(JSON.stringify(errors.mock.calls)).not.toContain(token);
    errors.mockRestore();
    t.sqlite.exec("alter table reorder_rules_gone rename to reorder_rules");
    expect((await dashboardRoute.GET(tvRequest("/api/tv/dashboard", { method: "GET", token }))).status).toBe(200);
  });

  it("per-token limit: generous, then 429 with Retry-After", async () => {
    const token = await pairTv();
    for (let i = 0; i < TV_RATE_LIMITS.dashboard.max; i++) {
      expect((await dashboardRoute.GET(tvRequest("/api/tv/dashboard", { method: "GET", token }))).status).toBe(200);
    }
    const limited = await dashboardRoute.GET(tvRequest("/api/tv/dashboard", { method: "GET", token }));
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});

describe("dashboard rate limits (review fix auth-2)", () => {
  it("a flood of 60,000 made-up tokens from one IP stays within the per-IP cap and evicts no other counter", async () => {
    // Another home's pair/start bucket, filled before the flood: it must still be full afterwards.
    const home = "198.51.100.77";
    for (let i = 0; i < TV_RATE_LIMITS.pairStart.max; i++) await startRoute.POST(tvRequest("/api/tv/pair/start", { ip: home, body: { deviceName: `TV ${i % 5}`, deviceId: `h${i % 5}` } }));
    expect((await startRoute.POST(tvRequest("/api/tv/pair/start", { ip: home, body: { deviceName: "TV" } }))).status).toBe(429);

    const ip = "203.0.113.250";
    const counts = new Map<number, number>();
    for (let i = 0; i < 60_000; i++) {
      // Well-formed (sptv_ + 43 base64url characters), random, unknown.
      const token = `sptv_${i.toString(36).padStart(43, "x")}`;
      const res = await dashboardRoute.GET(tvRequest("/api/tv/dashboard", { method: "GET", token, ip }));
      counts.set(res.status, (counts.get(res.status) ?? 0) + 1);
    }
    // At most the per-IP cap got past the limiter (all of them 401); everything else was a 429.
    expect(counts.get(401) ?? 0).toBeLessThanOrEqual(TV_RATE_LIMITS.dashboardIp.max);
    expect((counts.get(401) ?? 0) + (counts.get(429) ?? 0)).toBe(60_000);
    expect(counts.get(200)).toBeUndefined();
    // No per-token counters for tokens that never authenticated, so nothing was pushed out.
    expect(tvRateLimitKeyCount("token")).toBe(0);
    expect(tvRateLimitKeyCount("ip")).toBeLessThan(10);
    expect((await startRoute.POST(tvRequest("/api/tv/pair/start", { ip: home, body: { deviceName: "TV" } }))).status).toBe(429);
  }, 120_000);

  it("rotating /64s inside one IPv6 /48 (verifier new-1): the block gets TV_IP_GROUP_FACTOR x one address, then 429; no new keys; other blocks unaffected", async () => {
    const cap = TV_RATE_LIMITS.pairStart.max * TV_IP_GROUP_FACTOR;
    const statuses: number[] = [];
    for (let n = 0; n < 2_000; n++) {
      const ip = `2001:db8:77:${n.toString(16)}::1`;
      const res = await startRoute.POST(tvRequest("/api/tv/pair/start", { ip, body: { deviceName: "TV", deviceId: `r${n}` } }));
      statuses.push(res.status);
      if (n >= cap) {
        expect(res.status).toBe(429);
        expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
      }
    }
    // Only the first `cap` requests reached startPairing (its own pending caps may refuse some of
    // them): one key per admitted /64 plus the block's own, nothing for the 1,980 refused ones.
    expect(statuses.filter((s) => s === 200).length).toBeGreaterThan(0);
    expect(tvRateLimitKeyCount("ip")).toBe(cap + 1);
    // Another /48 and an IPv4 home are untouched.
    expect((await startRoute.POST(tvRequest("/api/tv/pair/start", { ip: "2001:db8:78::1", body: { deviceName: "TV" } }))).status).toBe(200);
    expect((await startRoute.POST(tvRequest("/api/tv/pair/start", { ip: "192.0.2.10", body: { deviceName: "TV" } }))).status).toBe(200);
  });

  it("the dashboard's per-IP check counts the /48 too, and a TV in another block still gets 200", async () => {
    const token = await pairTv();
    const cap = TV_RATE_LIMITS.dashboardIp.max * TV_IP_GROUP_FACTOR;
    let passed = 0;
    for (let n = 0; n < cap + 200; n++) {
      const res = await dashboardRoute.GET(tvRequest("/api/tv/dashboard", { method: "GET", token: "junk", ip: `2001:db8:99:${n.toString(16)}::1` }));
      if (res.status !== 429) passed += 1;
    }
    expect(passed).toBe(cap);
    expect((await dashboardRoute.GET(tvRequest("/api/tv/dashboard", { method: "GET", token, ip: "2001:db8:99:ffff::1" }))).status).toBe(429);
    expect((await dashboardRoute.GET(tvRequest("/api/tv/dashboard", { method: "GET", token, ip: "2001:db8:aa::1" }))).status).toBe(200);
  });

  it("the per-IP check comes first: a limited IP gets 429 even with a valid token", async () => {
    const token = await pairTv();
    const ip = "203.0.113.251";
    for (let i = 0; i < TV_RATE_LIMITS.dashboardIp.max; i++) await dashboardRoute.GET(tvRequest("/api/tv/dashboard", { method: "GET", token: "junk", ip }));
    expect((await dashboardRoute.GET(tvRequest("/api/tv/dashboard", { method: "GET", token, ip }))).status).toBe(429);
    // The TV itself, from its own address, is fine.
    expect((await dashboardRoute.GET(tvRequest("/api/tv/dashboard", { method: "GET", token }))).status).toBe(200);
  });
});

describe("GET /api/tv/pictures/<key>", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "spoolroom-tv-pic-"));
    vi.stubEnv("SPOOLROOM_IMAGES_DIR", root);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  const getPicture = (key: string, init: { token?: string; ip?: string; headers?: Record<string, string> } = {}) =>
    pictureRoute.GET(tvRequest(`/api/tv/pictures/${key}`, { method: "GET", ...init }), { params: Promise.resolve({ key }) });

  it("serves a slot picture as a cached JPEG to a paired TV, privately; the dashboard points at it", async () => {
    seedTvDashboard(t.db, { now: Date.now() });
    const pic = await seedTvPicture(t.db, Date.now());
    const token = await pairTv();
    const dash = await read(await dashboardRoute.GET(tvRequest("/api/tv/dashboard", { method: "GET", token })));
    const slot = (dash.json!.printers as { amsUnits: { slots: { picture?: { key: string; url: string } }[] }[] }[])[0].amsUnits[0].slots[0];
    expect(slot.picture).toEqual({ key: pic.key, url: `/api/tv/pictures/${pic.key}` });

    const r = await getPicture(pic.key, { token });
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("image/jpeg");
    expect(r.headers.get("cache-control")).toBe("private, max-age=604800, immutable");
    const bytes = Buffer.from(await r.arrayBuffer());
    expect(bytes.subarray(0, 3).toString("hex")).toBe("ffd8ff");
    expect(existsSync(path.join(root, "tv", `${pic.key}.jpg`))).toBe(true);
    // The second time comes from the cache, byte for byte.
    expect(Buffer.from(await (await getPicture(pic.key, { token })).arrayBuffer()).equals(bytes)).toBe(true);
  });

  it("401 without a token, with junk, after revoke, and with only a session cookie", async () => {
    seedTvDashboard(t.db, { now: Date.now() });
    const pic = await seedTvPicture(t.db, Date.now());
    for (const tok of [undefined, "sptv_not-a-real-token"]) {
      const r = await getPicture(pic.key, { token: tok });
      expect(r.status).toBe(401);
      expect(r.headers.get("www-authenticate")).toMatch(/^Bearer/);
      expect(r.headers.get("content-type")).toContain("application/json");
    }
    createOwner(t.db, { passwordHash: "$argon2id$owner" });
    const { token: session } = createSession(t.db, { actor: { kind: "owner" } });
    expect((await getPicture(pic.key, { headers: { cookie: `${sessionCookieName()}=${session}` } })).status).toBe(401);
    const token = await pairTv();
    revokeTv(t.db, t.db.select().from(tvDevices).get()!.id);
    expect((await getPicture(pic.key, { token })).status).toBe(401);
  });

  it("404 for a picture that isn't on the dashboard, a malformed key, or a missing file", async () => {
    seedTvDashboard(t.db, { now: Date.now() });
    const onDash = await seedTvPicture(t.db, Date.now());
    const token = await pairTv();
    // A real picture of a product that isn't in any slot: not served.
    const other = createProduct(t.db, { brandName: "Elegoo", material: "PLA", colorName: "Grey", netWeightG: 1000 });
    const { setOwnPictureUpload } = await import("@/lib/pictures/service");
    const sharp = (await import("sharp")).default;
    const otherPic = await setOwnPictureUpload(t.db, { kind: "product", id: other.id }, await sharp({ create: { width: 64, height: 64, channels: 3, background: "#808080" } }).jpeg().toBuffer(), "image/jpeg", null);
    expect(productPictures(t.db, [other.id]).get(other.id)?.key).toBe(otherPic.key);
    for (const key of [otherPic.key, "0123456789abcdef0123456789abcdef", "../../etc/passwd", "NOTHEX"]) {
      const r = await read(await getPicture(key, { token }));
      expect(r.status, key).toBe(404);
      expect(r.headers.get("cache-control")).toBe("no-store");
    }
    // On the dashboard but the files are gone (a restore without the photos archive): 404 too.
    rmSync(path.join(root, "own"), { recursive: true, force: true });
    expect((await getPicture(onDash.key, { token })).status).toBe(404);
  });

  it("per-TV limit, then 429 with Retry-After", async () => {
    seedTvDashboard(t.db, { now: Date.now() });
    const pic = await seedTvPicture(t.db, Date.now());
    const token = await pairTv();
    for (let i = 0; i < TV_RATE_LIMITS.picture.max; i++) expect((await getPicture(pic.key, { token })).status).toBe(200);
    const limited = await getPicture(pic.key, { token });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});

describe("GET /api/tv/hello", () => {
  it("200 { app, tvApi } with no token, no Origin and no database; no-store", async () => {
    state.db = undefined as unknown as Db; // never touches SQLite
    const r = await read(await helloRoute.GET(tvRequest("/api/tv/hello", { method: "GET" })));
    state.db = t.db;
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ app: "spoolroom", tvApi: 1 });
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("content-type")).toMatch(/^application\/json/);
  });

  it("rate limited per IP: 429 with Retry-After past the limit, other addresses unaffected", async () => {
    const ip = "198.51.100.77";
    for (let i = 0; i < TV_RATE_LIMITS.hello.max; i++) {
      expect((await helloRoute.GET(tvRequest("/api/tv/hello", { method: "GET", ip }))).status).toBe(200);
    }
    const refused = await read(await helloRoute.GET(tvRequest("/api/tv/hello", { method: "GET", ip })));
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await helloRoute.GET(tvRequest("/api/tv/hello", { method: "GET", ip: "192.0.2.9" }))).status).toBe(200);
  });
});

describe("POST /api/tv/unpair", () => {
  it("204, then the token gets 401; repeating is still 204; no token is 401", async () => {
    const token = await pairTv();
    const r = await unpairRoute.POST(tvRequest("/api/tv/unpair", { token, body: {} }));
    expect(r.status).toBe(204);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(await r.text()).toBe("");
    expect((await dashboardRoute.GET(tvRequest("/api/tv/dashboard", { method: "GET", token }))).status).toBe(401);
    expect((await unpairRoute.POST(tvRequest("/api/tv/unpair", { token, body: {} }))).status).toBe(204);
    expect((await unpairRoute.POST(tvRequest("/api/tv/unpair", { body: {} }))).status).toBe(401);
    expect(t.db.select().from(tvDevices).get()).toMatchObject({ revokedReason: "tv" });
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

describe("static: the TV API never reads cookies or sessions, never checks Origin, never logs tokens", () => {
  const files = [...walk(path.join(SRC, "app", "api", "tv")), ...walk(path.join(SRC, "lib", "tv"))];

  it("finds the six routes", () => {
    expect(files.filter((f) => f.endsWith("route.ts")).map((f) => path.relative(SRC, f).replaceAll("\\", "/")).sort()).toEqual([
      "app/api/tv/dashboard/route.ts",
      "app/api/tv/hello/route.ts",
      "app/api/tv/pair/poll/route.ts",
      "app/api/tv/pair/start/route.ts",
      "app/api/tv/pictures/[key]/route.ts",
      "app/api/tv/unpair/route.ts",
    ]);
  });

  it("no cookies(), headers() from next/headers, sessions or the Origin check", () => {
    for (const f of files) {
      const code = readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");
      const rel = path.relative(SRC, f);
      expect(code, rel).not.toMatch(/next\/headers|\bcookies\s*\(|getSession|requireSession|requireOwner|requireApi|rejectForeignOrigin|checkRequestOrigin|sessionCookie/);
    }
  });

  it("log lines never mention a token variable", () => {
    for (const f of files) {
      for (const line of readFileSync(f, "utf8").split("\n")) {
        if (/console\.(log|info|warn|error)/.test(line)) expect(line, path.relative(SRC, f)).not.toMatch(/token|pollToken|authorization/i);
      }
    }
  });

  it("the service worker sends every /api/* request (so /api/tv/*) to the network only", () => {
    const sw = readFileSync(path.join(SRC, "app", "sw.ts"), "utf8");
    expect(sw).toMatch(/pathname\.startsWith\("\/api\/"\),\s*handler: new NetworkOnly\(\)/);
  });
});
