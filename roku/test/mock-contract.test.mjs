/**
 * Exercises the mock server against the TV API contract (docs/tv-api.md):
 * hello -> pair/start -> poll until approved -> dashboard -> 401 paths -> expiry -> unpair.
 * The same checks describe what the real SPOOLROOM routes must return.
 *
 *   npm test
 *
 * Against the real server: from the SPOOLROOM root, `pnpm build && pnpm test:tv-contract`. That
 * starts the standalone build on a seeded database and runs this file with SPOOLROOM_TV_URL (the
 * server) and SPOOLROOM_TV_CONTROL (a loopback helper that plays the owner: approve a code, revoke
 * TVs). There the real pacing applies (no faster polls than intervalMs / 2) and the two mock-only
 * checks (forced expiry, forced 503) are skipped; the server's own tests cover those.
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { createMockServer, PAIR_ALPHABET } from "../mock/server.mjs";

const HEX = /^#[0-9A-F]{6}$/;
const PRINTER_STATES = ["idle", "printing", "paused", "finished", "failed", "offline"];
const SLOT_STATES = ["empty", "spool", "unknown"];
const SOURCES = ["weighed", "estimate", "ams"];

const REAL_URL = process.env.SPOOLROOM_TV_URL?.replace(/\/$/, "");
const CONTROL_URL = process.env.SPOOLROOM_TV_CONTROL?.replace(/\/$/, "");
const MOCK_ONLY = REAL_URL ? "mock-only (src/lib/tv/__tests__ covers it on the server)" : false;
if (REAL_URL && !CONTROL_URL) throw new Error("SPOOLROOM_TV_URL needs SPOOLROOM_TV_CONTROL (run it through pnpm test:tv-contract)");

let server;
let base;

/** The owner approves the code (the mock approves by itself after a few polls). */
async function approve(pairCode) {
  if (!REAL_URL) return;
  const r = await fetch(`${CONTROL_URL}/approve`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pairCode }) });
  if (r.status !== 204) throw new Error(`approve failed: ${r.status} ${await r.text()}`);
}

/** The owner revokes every TV (Settings › People › TVs › Revoke). */
async function revokeAll() {
  if (!REAL_URL) return call("POST", "/mock/revoke");
  const r = await fetch(`${CONTROL_URL}/revoke`, { method: "POST" });
  if (r.status !== 204) throw new Error(`revoke failed: ${r.status}`);
}

/** Polls of one code are paced like the channel paces them (the real server refuses faster). */
const pace = () => (REAL_URL ? new Promise((r) => setTimeout(r, 2600)) : Promise.resolve());

async function call(method, path, { body, token } = {}) {
  const headers = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : undefined, headers: res.headers };
}

async function pairNewTv() {
  const start = await call("POST", "/api/tv/pair/start", { body: { deviceName: "Test Roku", deviceModel: "Roku TV (7000X)", deviceId: "abc" } });
  assert.equal(start.status, 200);
  await approve(start.json.pairCode);
  for (let i = 0; i < 10; i++) {
    const poll = await call("POST", "/api/tv/pair/poll", { body: { pollToken: start.json.pollToken } });
    if (poll.json.status === "approved") return poll.json.token;
    await pace();
  }
  throw new Error("never approved");
}

function checkSpool(spool, where) {
  assert.match(spool.code, /^S-\d{4,}$/, `${where}.code`);
  for (const k of ["brand", "material", "colorName"]) assert.equal(typeof spool[k], "string", `${where}.${k}`);
  // type: optional in the contract (added 2026-12-12); a string when present.
  if (spool.type !== undefined) assert.equal(typeof spool.type, "string", `${where}.type`);
  assert.ok(spool.hex === null || HEX.test(spool.hex), `${where}.hex must be #RRGGBB or null`);
  if (spool.colors !== undefined) {
    assert.ok(Array.isArray(spool.colors) && spool.colors.length >= 2, `${where}.colors`);
    for (const c of spool.colors) assert.match(c, HEX, `${where}.colors[]`);
  }
  if (spool.remainingG !== undefined) assert.ok(spool.remainingG >= 0, `${where}.remainingG`);
  if (spool.remainingPct !== undefined) assert.ok(spool.remainingPct >= 0 && spool.remainingPct <= 100, `${where}.remainingPct`);
  assert.ok(SOURCES.includes(spool.source), `${where}.source`);
}

function checkSlot(slot, where) {
  assert.equal(typeof slot.index, "number", `${where}.index`);
  assert.equal(typeof slot.label, "string", `${where}.label`);
  assert.ok(SLOT_STATES.includes(slot.state), `${where}.state`);
  assert.equal(typeof slot.active, "boolean", `${where}.active`);
  if (slot.state === "spool") checkSpool(slot.spool, `${where}.spool`);
  else assert.equal(slot.spool, undefined, `${where}: only state "spool" carries a spool`);
  if (slot.unclaimed !== undefined) {
    assert.equal(slot.state, "unknown", `${where}: only state "unknown" carries unclaimed`);
    for (const k of ["material", "colorName"]) assert.equal(typeof slot.unclaimed[k], "string", `${where}.unclaimed.${k}`);
    if (slot.unclaimed.type !== undefined) assert.equal(typeof slot.unclaimed.type, "string", `${where}.unclaimed.type`);
    assert.ok(slot.unclaimed.hex === null || HEX.test(slot.unclaimed.hex), `${where}.unclaimed.hex must be #RRGGBB or null`);
  }
  // picture: optional (added 2026-12-12), only on a slot with a spool.
  if (slot.picture !== undefined) {
    assert.equal(slot.state, "spool", `${where}: only state "spool" carries a picture`);
    assert.match(slot.picture.key, /^[0-9a-f]{32}$/, `${where}.picture.key`);
    assert.equal(slot.picture.url, `/api/tv/pictures/${slot.picture.key}`, `${where}.picture.url`);
  }
}

/** Shape checks for GET /api/tv/dashboard (docs/tv-api.md). */
function checkDashboard(d) {
  assert.equal(typeof d.generatedAt, "number");
  assert.ok(d.refreshMs >= 5000 && d.refreshMs <= 600000, "refreshMs in 5 s..10 min");
  assert.ok(Array.isArray(d.printers));
  for (const [i, p] of d.printers.entries()) {
    const w = `printers[${i}]`;
    for (const k of ["id", "name", "model"]) assert.equal(typeof p[k], "string", `${w}.${k}`);
    assert.equal(typeof p.online, "boolean", `${w}.online`);
    assert.ok(PRINTER_STATES.includes(p.state), `${w}.state`);
    if (p.progressPct !== undefined) assert.ok(p.progressPct >= 0 && p.progressPct <= 100, `${w}.progressPct`);
    assert.ok(Array.isArray(p.amsUnits), `${w}.amsUnits`);
    for (const [j, u] of p.amsUnits.entries()) {
      for (const k of ["id", "label", "model"]) assert.equal(typeof u[k], "string", `${w}.amsUnits[${j}].${k}`);
      assert.ok(Array.isArray(u.slots));
      u.slots.forEach((s, k) => checkSlot(s, `${w}.amsUnits[${j}].slots[${k}]`));
    }
    if (p.externalSpool !== undefined) checkSlot(p.externalSpool, `${w}.externalSpool`);
    if (p.runout !== undefined) {
      // Optional (added 2026-12-13); only while a print runs; nothing but these four fields.
      assert.deepEqual(Object.keys(p.runout).sort(), ["atPercent", "slotLabel", "spoolCode", "text"], `${w}.runout fields`);
      assert.match(p.runout.spoolCode, /^S-\d{4,}$/, `${w}.runout.spoolCode`);
      assert.ok(Number.isInteger(p.runout.atPercent) && p.runout.atPercent >= 1 && p.runout.atPercent <= 100, `${w}.runout.atPercent`);
      assert.ok(p.runout.text.startsWith(p.runout.spoolCode) && p.runout.text.length <= 120, `${w}.runout.text`);
      assert.ok(p.state === "printing" || p.state === "paused", `${w}: a run-out warning only while a print runs`);
    }
    if (!p.online) assert.equal(p.state, "offline", `${w}: a printer that isn't online reads offline`);
    const slots = [...p.amsUnits.flatMap((u) => u.slots), ...(p.externalSpool ? [p.externalSpool] : [])];
    if (p.state !== "printing" && p.state !== "paused") assert.ok(!slots.some((s) => s.active), `${w}: no active slot unless printing or paused`);
  }
  assert.ok(Array.isArray(d.lowStock));
  for (const item of d.lowStock) {
    for (const k of ["productName", "material", "colorName"]) assert.equal(typeof item[k], "string");
    if (item.type !== undefined) assert.equal(typeof item.type, "string");
    if (item.anyBrand !== undefined) assert.equal(item.anyBrand, true);
    assert.ok(item.hex === null || HEX.test(item.hex));
    assert.ok(Number.isInteger(item.spoolsLeft) && item.spoolsLeft >= 0);
    assert.ok(item.totalRemainingG >= 0);
  }
  assert.ok(Array.isArray(d.alerts));
  for (const a of d.alerts) {
    assert.ok(["info", "warning", "error"].includes(a.kind));
    assert.equal(typeof a.message, "string");
  }
  // Added 2026-12-12, optional (an older server omits them).
  if (d.maintenance !== undefined) {
    assert.ok(Array.isArray(d.maintenance) && d.maintenance.length <= 20, "maintenance: at most 20");
    let seenDueSoon = false;
    for (const [i, m] of d.maintenance.entries()) {
      const w = `maintenance[${i}]`;
      assert.ok(typeof m.title === "string" && m.title.length > 0, `${w}.title`);
      assert.equal(typeof m.target, "string", `${w}.target`);
      assert.ok(["due_soon", "overdue"].includes(m.state), `${w}.state`);
      if (m.state === "overdue") {
        assert.ok(!seenDueSoon, `${w}: overdue jobs come first`);
        assert.equal(m.hoursLeft, undefined, `${w}: hoursLeft only when due soon`);
        if (m.hoursOver !== undefined) assert.ok(m.hoursOver >= 0, `${w}.hoursOver`);
      } else {
        seenDueSoon = true;
        assert.equal(m.hoursOver, undefined, `${w}: hoursOver only when overdue`);
        if (m.hoursLeft !== undefined) assert.ok(m.hoursLeft >= 0, `${w}.hoursLeft`);
      }
      for (const k of ["notes", "doneBy", "createdByMemberId"]) assert.equal(m[k], undefined, `${w}: no ${k}`);
    }
  }
  if (d.accessoryLowStock !== undefined) {
    assert.ok(Array.isArray(d.accessoryLowStock));
    for (const [i, a] of d.accessoryLowStock.entries()) {
      const w = `accessoryLowStock[${i}]`;
      assert.ok(["hotend", "build_plate"].includes(a.kind), `${w}.kind`);
      assert.ok(typeof a.title === "string" && a.title.length > 0, `${w}.title`);
      assert.ok(Number.isInteger(a.inStock) && a.inStock >= 0, `${w}.inStock`);
      assert.ok(Number.isInteger(a.minInStock) && a.minInStock > a.inStock, `${w}: below its minimum`);
    }
  }
}

before(async () => {
  if (REAL_URL) {
    base = REAL_URL;
    return;
  }
  server = createMockServer({ approveAfter: 2, intervalMs: 2000, pairTtlMs: 600000 });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server?.close());

describe("address check", () => {
  test("GET /api/tv/hello says this is SPOOLROOM: no token, JSON, no-store, nothing else", async () => {
    const r = await call("GET", "/api/tv/hello");
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-type") ?? "", /^application\/json/);
    assert.equal(r.headers.get("cache-control"), "no-store");
    assert.equal(r.json.app, "spoolroom");
    assert.ok(Number.isInteger(r.json.tvApi) && r.json.tvApi >= 1, "tvApi is a positive integer");
    assert.deepEqual(Object.keys(r.json).sort(), ["app", "tvApi"], "says nothing more");
  });
});

describe("pairing", () => {
  test("pair/start returns a 6-char code from the unambiguous alphabet, a poll token and timing", async () => {
    const t0 = Date.now();
    const r = await call("POST", "/api/tv/pair/start", { body: { deviceName: "Bedroom Roku TV" } });
    assert.equal(r.status, 200);
    assert.match(r.json.pairCode, new RegExp(`^[${PAIR_ALPHABET}]{6}$`));
    assert.equal(typeof r.json.pollToken, "string");
    assert.ok(r.json.pollToken.length >= 32, "poll token is long and random");
    assert.ok(r.json.expiresAt >= t0 + 9 * 60000 && r.json.expiresAt <= Date.now() + 11 * 60000, "expiresAt ~10 min ahead (epoch ms)");
    assert.ok(r.json.expiresInSec > 0 && r.json.expiresInSec <= 3600);
    assert.ok(r.json.intervalMs >= 2000);
    assert.equal(r.headers.get("cache-control"), "no-store");
  });

  test("pair/start rejects a missing deviceName with 400 and an error message", async () => {
    const r = await call("POST", "/api/tv/pair/start", { body: {} });
    assert.equal(r.status, 400);
    assert.equal(typeof r.json.error, "string");
  });

  test("poll answers pending, then approved with a token exactly once, then expired", async () => {
    const start = await call("POST", "/api/tv/pair/start", { body: { deviceName: "Test Roku" } });
    const pollToken = start.json.pollToken;
    const first = await call("POST", "/api/tv/pair/poll", { body: { pollToken } });
    assert.deepEqual(first.json, { status: "pending" });
    await approve(start.json.pairCode);
    await pace();
    const second = await call("POST", "/api/tv/pair/poll", { body: { pollToken } });
    assert.equal(second.json.status, "approved");
    assert.equal(typeof second.json.token, "string");
    assert.ok(second.json.token.length >= 32);
    const third = await call("POST", "/api/tv/pair/poll", { body: { pollToken } });
    assert.deepEqual(third.json, { status: "expired" }, "the token is handed out only once");
  });

  test("a POST that isn't JSON (what a web page can send cross-site) is refused with 415", async () => {
    for (const path of ["/api/tv/pair/start", "/api/tv/pair/poll"]) {
      const res = await fetch(base + path, { method: "POST", headers: { "Content-Type": "text/plain" }, body: JSON.stringify({ deviceName: "x", pollToken: "x" }) });
      assert.equal(res.status, 415, path);
      assert.equal(typeof (await res.json()).error, "string");
    }
  });

  test("an unknown poll token reads as expired (the TV then asks for a new code)", async () => {
    const r = await call("POST", "/api/tv/pair/poll", { body: { pollToken: "nope" } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { status: "expired" });
  });

  test("a code past its expiry reads as expired", { skip: MOCK_ONLY }, async () => {
    const quick = createMockServer({ approveAfter: 99, pairTtlMs: 50 });
    await new Promise((resolve) => quick.listen(0, "127.0.0.1", resolve));
    try {
      const url = `http://127.0.0.1:${quick.address().port}`;
      const start = await (await fetch(`${url}/api/tv/pair/start`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ deviceName: "x" }) })).json();
      await new Promise((r) => setTimeout(r, 80));
      const poll = await (await fetch(`${url}/api/tv/pair/poll`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pollToken: start.pollToken }) })).json();
      assert.deepEqual(poll, { status: "expired" });
    } finally {
      quick.close();
    }
  });
});

describe("dashboard", () => {
  test("with a paired token: 200 and the documented shape", async () => {
    const t = await pairNewTv();
    const r = await call("GET", "/api/tv/dashboard", { token: t });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("cache-control"), "no-store");
    checkDashboard(r.json);
  });

  test("the data covers the cases the TV must render (mock data, or the seeded real server)", async () => {
    const t = await pairNewTv();
    const d = (await call("GET", "/api/tv/dashboard", { token: t })).json;
    assert.equal(d.printers.length, 2);
    const models = d.printers.flatMap((p) => p.amsUnits.map((u) => u.model)).sort();
    assert.deepEqual(models, ["ams", "ams2_pro"]);
    for (const p of d.printers) for (const u of p.amsUnits) assert.equal(u.slots.length, 4);
    const printing = d.printers.find((p) => p.state === "printing");
    assert.equal(printing.progressPct, 42);
    assert.ok(printing.runout, "the printing printer carries a run-out warning");
    assert.ok(d.printers.filter((p) => p !== printing).every((p) => p.runout === undefined), "no warning on the printer that isn't printing");
    const slots = d.printers.flatMap((p) => p.amsUnits.flatMap((u) => u.slots));
    assert.ok(slots.some((s) => s.state === "empty"), "an empty slot");
    assert.ok(slots.some((s) => s.state === "spool" && s.spool.hex === null && s.spool.brand !== "Bambu Lab"), "a third-party spool without hex");
    assert.ok(slots.some((s) => s.spool?.colors?.length >= 2), "a multi-color spool");
    assert.ok(slots.some((s) => s.state === "unknown" && s.unclaimed && s.unclaimed.material !== ""), "a tray the AMS read that isn't in SPOOLROOM");
    assert.equal(slots.filter((s) => s.active).length, 1, "one slot feeding the printing printer");
    assert.ok(d.lowStock.length > 0);
    // Filament types (PLA Matte lists apart from PLA): every spool carries one, and a PLA Matte
    // product (material "PLA" + line "PLA Matte") reads "PLA Matte".
    for (const s of slots.filter((x) => x.state === "spool")) assert.equal(typeof s.spool.type, "string", `${s.label}.spool.type`);
    assert.ok(d.lowStock.some((i) => i.type === "PLA Matte"), "a PLA Matte low-stock item typed PLA Matte");
    // Maintenance (overdue and due soon) and a hotend below its minimum (added 2026-12-12).
    assert.ok(d.maintenance.some((m) => m.state === "overdue" && m.hoursOver > 0), "an overdue job with hours over");
    assert.ok(d.maintenance.some((m) => m.state === "due_soon" && m.hoursLeft > 0), "a job due soon with hours left");
    assert.ok(d.accessoryLowStock.some((a) => a.kind === "hotend" && a.inStock === 0), "a hotend with no spare");
    assert.ok(slots.some((s) => s.picture), "a slot with a picture");
  });

  test("slot pictures: a JPEG with the token, 401 without, 404 for a key not on the dashboard", async () => {
    const t = await pairNewTv();
    const d = (await call("GET", "/api/tv/dashboard", { token: t })).json;
    const slot = d.printers.flatMap((p) => p.amsUnits.flatMap((u) => u.slots)).find((s) => s.picture);
    const get = (path, token) => fetch(base + path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    const ok = await get(slot.picture.url, t);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("content-type"), "image/jpeg");
    assert.match(ok.headers.get("cache-control") ?? "", /^private/);
    const bytes = Buffer.from(await ok.arrayBuffer());
    assert.equal(bytes.subarray(0, 3).toString("hex"), "ffd8ff", "a JPEG");
    const none = await get(slot.picture.url);
    assert.equal(none.status, 401);
    assert.match(none.headers.get("www-authenticate") ?? "", /^Bearer/);
    assert.equal((await get("/api/tv/pictures/0123456789abcdef0123456789abcdef", t)).status, 404);
  });

  test("without a token: 401", async () => {
    const r = await call("GET", "/api/tv/dashboard");
    assert.equal(r.status, 401);
  });

  test("with an unknown token: 401", async () => {
    const r = await call("GET", "/api/tv/dashboard", { token: "sptv_not-a-real-token" });
    assert.equal(r.status, 401);
  });

  test("after the token is revoked: 401 (the TV goes back to pairing)", async () => {
    const t = await pairNewTv();
    assert.equal((await call("GET", "/api/tv/dashboard", { token: t })).status, 200);
    await revokeAll();
    assert.equal((await call("GET", "/api/tv/dashboard", { token: t })).status, 401);
  });

  test("unpair forgets the token (204), later calls get 401", async () => {
    const t = await pairNewTv();
    const r = await call("POST", "/api/tv/unpair", { token: t, body: {} });
    assert.equal(r.status, 204);
    assert.equal((await call("GET", "/api/tv/dashboard", { token: t })).status, 401);
  });

  test("server trouble is a non-401 error, so the TV keeps its token and backs off", { skip: MOCK_ONLY }, async () => {
    const t = await pairNewTv();
    await call("POST", "/mock/offline");
    try {
      assert.equal((await call("GET", "/api/tv/dashboard", { token: t })).status, 503);
    } finally {
      await call("POST", "/mock/online");
    }
    assert.equal((await call("GET", "/api/tv/dashboard", { token: t })).status, 200);
  });
});
