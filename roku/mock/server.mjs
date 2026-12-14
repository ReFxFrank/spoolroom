#!/usr/bin/env node
/**
 * Mock SPOOLROOM TV API for developing the Roku channel (no dependencies).
 * Serves the contract in docs/tv-api.md with fictional data.
 *
 *   npm run mock                       listens on 0.0.0.0:8787 (reachable from the Roku on your LAN)
 *   PORT=9000 npm run mock
 *
 * Behaviour:
 *   - pairing auto-approves after MOCK_APPROVE_AFTER polls (default 3)
 *   - dashboard: two printers (P1S + AMS, P2S + AMS 2 Pro), one printing (starts at 42 %),
 *     one empty slot, one third-party spool without a hex, a multi-color spool, a tray the AMS
 *     read that isn't in SPOOLROOM (unclaimed), an external holder not read yet, low stock,
 *     maintenance due / overdue, a hotend below its minimum, slot pictures on two spools
 *   - GET /api/tv/hello: { app: "spoolroom", tvApi: 1 } (the address check, no token)
 *   - GET /api/tv/pictures/<key>: the drawn test JPEGs in mock/pictures (token required, 404 for
 *     a key not on the dashboard)
 *   - POST bodies must be Content-Type: application/json (415 otherwise), like the real server
 *   - mock controls (not part of the contract):
 *       POST /mock/revoke    revoke every TV token (next dashboard call -> 401)
 *       POST /mock/offline   dashboard answers 503 until POST /mock/online
 *       POST /mock/online
 *       GET  /mock/state     counts only
 *
 * Tokens are never logged. All data here is made up for testing: names, codes,
 * weights and hex values are illustrative, not catalog facts.
 */
import { randomBytes, randomInt } from "node:crypto";
import http from "node:http";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MOCK_PICTURE_KEY_JADE, MOCK_PICTURE_KEY_MULTI, MOCK_PICTURES, mockPicture } from "./pictures.mjs";

const PICTURE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "pictures");

export const PAIR_ALPHABET = "ACDEFHJKMNPRTUVWXY3479";

function envInt(name, fallback) {
  const v = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(v) ? v : fallback;
}

function newPairCode() {
  let code = "";
  for (let i = 0; i < 6; i++) code += PAIR_ALPHABET[randomInt(PAIR_ALPHABET.length)];
  return code;
}

const token = (prefix) => `${prefix}_${randomBytes(24).toString("base64url")}`;

// ------------------------------------------------------------------ data ---

/** The fictional dashboard. Progress moves slowly from 42 % so the TV has something to update. */
export function buildDashboard({ startedAt, now, refreshMs }) {
  const minutes = Math.max(0, (now - startedAt) / 60000);
  const progressPct = Math.min(99, 42 + Math.floor(minutes / 2));
  const totalLayers = 310;
  const layer = Math.round((totalLayers * progressPct) / 100);
  const remainingMin = Math.max(1, 74 - Math.round(minutes));

  return {
    generatedAt: now,
    refreshMs,
    printers: [
      {
        id: "prn_p1s",
        name: "Workshop P1S",
        model: "Bambu Lab P1S",
        online: true,
        state: "printing",
        jobName: "Benchy fleet x4 - PETG",
        progressPct,
        remainingMin,
        layer,
        totalLayers,
        // Run-out warning (optional, only while printing): the A2 spool (344 g) may run out.
        runout: { spoolCode: "S-0057", slotLabel: "A2", atPercent: 80, text: "S-0057 may run out around 80 %" },
        amsUnits: [
          {
            id: "ams_p1s_0",
            label: "AMS A",
            model: "ams",
            humidityPct: 18,
            tempC: 27,
            slots: [
              {
                index: 0,
                label: "A1",
                state: "spool",
                active: false,
                picture: mockPicture(MOCK_PICTURE_KEY_JADE),
                spool: {
                  code: "S-0042",
                  brand: "Bambu Lab",
                  line: "PLA Basic",
                  material: "PLA",
                  type: "PLA",
                  colorName: "Jade White",
                  hex: "#FFFFFF",
                  remainingG: 812,
                  remainingPct: 81,
                  source: "weighed",
                },
              },
              {
                index: 1,
                label: "A2",
                state: "spool",
                active: true,
                spool: {
                  code: "S-0057",
                  brand: "Bambu Lab",
                  line: "PETG HF",
                  material: "PETG",
                  type: "PETG HF",
                  colorName: "Lake Blue",
                  hex: "#1F79E5",
                  remainingG: 344,
                  remainingPct: 34,
                  source: "estimate",
                },
              },
              {
                index: 2,
                label: "A3",
                state: "spool",
                active: false,
                spool: {
                  code: "S-0061",
                  brand: "Sunlu",
                  line: "PLA+ 2.0",
                  material: "PLA",
                  type: "PLA+ 2.0",
                  colorName: "Galaxy Purple",
                  hex: null,
                  remainingG: 190,
                  remainingPct: 19,
                  source: "estimate",
                },
              },
              { index: 3, label: "A4", state: "empty", active: false },
            ],
          },
        ],
        externalSpool: {
          index: 254,
          label: "Ext",
          state: "spool",
          active: false,
          spool: {
            code: "S-0019",
            brand: "Polymaker",
            line: "PolyTerra PLA",
            material: "PLA",
            type: "PLA",
            colorName: "Charcoal Black",
            hex: "#2B2B2D",
            remainingG: 655,
            remainingPct: 66,
            source: "weighed",
          },
        },
      },
      {
        id: "prn_p2s",
        name: "Office P2S",
        model: "Bambu Lab P2S",
        online: true,
        state: "idle",
        amsUnits: [
          {
            id: "ams_p2s_0",
            label: "AMS A",
            model: "ams2_pro",
            humidityPct: 12,
            tempC: 31,
            slots: [
              {
                index: 0,
                label: "A1",
                state: "spool",
                active: false,
                picture: mockPicture(MOCK_PICTURE_KEY_MULTI),
                spool: {
                  code: "S-0070",
                  brand: "Bambu Lab",
                  line: "PLA Silk Multi-Color",
                  material: "PLA",
                  type: "PLA Silk Multi-Color",
                  colorName: "Dawn Radiance",
                  hex: "#F2A7C3",
                  colors: ["#F2A7C3", "#F6D365", "#8FD3F4"],
                  remainingG: 930,
                  remainingPct: 93,
                  source: "ams",
                },
              },
              {
                index: 1,
                label: "A2",
                state: "spool",
                active: false,
                spool: {
                  code: "S-0071",
                  brand: "Bambu Lab",
                  line: "PLA Matte",
                  material: "PLA",
                  type: "PLA Matte",
                  colorName: "Charcoal",
                  hex: "#000000",
                  remainingG: 72,
                  remainingPct: 7,
                  source: "ams",
                },
              },
              {
                index: 2,
                label: "A3",
                state: "spool",
                active: false,
                spool: {
                  code: "S-0074",
                  brand: "eSun",
                  line: "ABS+",
                  material: "ABS",
                  type: "ABS+",
                  colorName: "Fire Engine Red",
                  hex: "#C8102E",
                  remainingG: 501,
                  remainingPct: 50,
                  source: "weighed",
                },
              },
              // Read by the AMS (an RFID spool nobody added yet): "Not in SPOOLROOM" on the TV.
              { index: 3, label: "A4", state: "unknown", active: false, unclaimed: { material: "PETG", type: "PETG", colorName: "Forest Green", hex: "#3A7D44" } },
            ],
          },
        ],
        // Nothing reported for the holder yet: plain "unknown" (detailed view only).
        externalSpool: { index: 254, label: "Ext", state: "unknown", active: false },
      },
    ],
    lowStock: [
      { productName: "Bambu Lab PLA Matte Charcoal", material: "PLA", type: "PLA Matte", colorName: "Charcoal", hex: "#000000", spoolsLeft: 1, totalRemainingG: 72 },
      { productName: "Sunlu PLA+ 2.0 Galaxy Purple", material: "PLA", type: "PLA+ 2.0", colorName: "Galaxy Purple", hex: null, spoolsLeft: 1, totalRemainingG: 190 },
      { productName: "Bambu Lab PETG HF Lake Blue", material: "PETG", type: "PETG HF", colorName: "Lake Blue", hex: "#1F79E5", spoolsLeft: 0, totalRemainingG: 0 },
    ],
    alerts: [{ kind: "warning", message: "Bambu Lab PETG HF Lake Blue: no spare spool left. Reorder?" }],
    // Added 2026-12-12 (optional in the contract): maintenance due soon / overdue, most urgent
    // first, and hotends / plates below their reorder minimum.
    maintenance: [
      { title: "Clean the carbon rods", target: "Workshop P1S", state: "overdue", hoursOver: 12 },
      { title: "Replace the hotend", target: "0.4 mm hardened steel hotend", state: "due_soon", hoursLeft: 4.5 },
    ],
    accessoryLowStock: [{ kind: "hotend", title: "0.4 mm hardened steel hotend", inStock: 0, minInStock: 1 }],
  };
}

// ---------------------------------------------------------------- server ---

/**
 * @param {{ approveAfter?: number, pairTtlMs?: number, intervalMs?: number, refreshMs?: number, log?: boolean }} [opts]
 */
export function createMockServer(opts = {}) {
  const approveAfter = opts.approveAfter ?? 3;
  const pairTtlMs = opts.pairTtlMs ?? 10 * 60 * 1000;
  const intervalMs = opts.intervalMs ?? 3000;
  const refreshMs = opts.refreshMs ?? 15000;
  const log = opts.log ?? false;
  const startedAt = Date.now();

  /** pollToken -> { code, expiresAt, polls, consumed } */
  const pairings = new Map();
  /** token -> { deviceName } */
  const tokens = new Map();
  let offline = false;

  const send = (res, status, body, headers = {}) => {
    const text = body === undefined ? "" : JSON.stringify(body);
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers });
    res.end(text);
  };

  const readJson = (req) =>
    new Promise((resolve) => {
      let raw = "";
      req.setEncoding("utf8");
      req.on("data", (c) => {
        raw += c;
        if (raw.length > 16384) req.destroy();
      });
      req.on("end", () => {
        try {
          resolve(raw === "" ? {} : JSON.parse(raw));
        } catch {
          resolve(undefined);
        }
      });
      req.on("error", () => resolve(undefined));
    });

  const bearer = (req) => {
    const h = req.headers.authorization ?? "";
    const m = /^Bearer\s+(\S+)$/i.exec(h);
    return m ? m[1] : "";
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://mock");
    const route = `${req.method} ${url.pathname}`;
    const done = (status) => {
      if (log) console.log(`${new Date().toISOString()} ${route} -> ${status}`);
    };

    // Like the real server: the POST routes take JSON only (a web page can't send it cross-site).
    if (req.method === "POST" && url.pathname.startsWith("/api/tv/")) {
      const type = (req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
      if (type !== "application/json") {
        send(res, 415, { error: "Send JSON (Content-Type: application/json)." });
        return done(415);
      }
    }

    if (route === "GET /api/tv/hello") {
      send(res, 200, { app: "spoolroom", tvApi: 1 });
      return done(200);
    }

    if (route === "POST /api/tv/pair/start") {
      const body = await readJson(req);
      if (!body || typeof body.deviceName !== "string" || body.deviceName.trim() === "" || body.deviceName.length > 100) {
        send(res, 400, { error: "deviceName is required" });
        return done(400);
      }
      const now = Date.now();
      let code = newPairCode();
      const active = new Set([...pairings.values()].filter((p) => p.expiresAt > now).map((p) => p.code));
      while (active.has(code)) code = newPairCode();
      const pollToken = token("sptvp");
      pairings.set(pollToken, { code, expiresAt: now + pairTtlMs, polls: 0, consumed: false, deviceName: body.deviceName });
      if (log) console.log(`  pairing code ${code} for "${body.deviceName}" (auto-approves after ${approveAfter} polls)`);
      send(res, 200, { pairCode: code, pollToken, expiresAt: now + pairTtlMs, expiresInSec: Math.round(pairTtlMs / 1000), intervalMs });
      return done(200);
    }

    if (route === "POST /api/tv/pair/poll") {
      const body = await readJson(req);
      if (!body || typeof body.pollToken !== "string") {
        send(res, 400, { error: "pollToken is required" });
        return done(400);
      }
      const p = pairings.get(body.pollToken);
      if (!p || p.consumed || p.expiresAt <= Date.now()) {
        send(res, 200, { status: "expired" });
        return done(200);
      }
      p.polls += 1;
      if (p.polls < approveAfter) {
        send(res, 200, { status: "pending" });
        return done(200);
      }
      p.consumed = true;
      const t = token("sptv");
      tokens.set(t, { deviceName: p.deviceName });
      if (log) console.log(`  approved code ${p.code}`);
      send(res, 200, { status: "approved", token: t });
      return done(200);
    }

    if (route === "GET /api/tv/dashboard") {
      const t = bearer(req);
      if (!t || !tokens.has(t)) {
        send(res, 401, { error: "This TV is not paired." }, { "WWW-Authenticate": "Bearer" });
        return done(401);
      }
      if (offline) {
        send(res, 503, { error: "SPOOLROOM is restarting" });
        return done(503);
      }
      send(res, 200, buildDashboard({ startedAt, now: Date.now(), refreshMs }));
      return done(200);
    }

    const pic = req.method === "GET" ? /^\/api\/tv\/pictures\/([0-9a-f]{32})$/.exec(url.pathname) : null;
    if (req.method === "GET" && url.pathname.startsWith("/api/tv/pictures/")) {
      const t = bearer(req);
      if (!t || !tokens.has(t)) {
        send(res, 401, { error: "This TV is not paired." }, { "WWW-Authenticate": "Bearer" });
        return done(401);
      }
      if (!pic || !MOCK_PICTURES.some((p) => p.key === pic[1])) {
        send(res, 404, { error: "That picture isn't on the dashboard." });
        return done(404);
      }
      const jpeg = readFileSync(path.join(PICTURE_DIR, `${pic[1]}.jpg`));
      res.writeHead(200, { "Content-Type": "image/jpeg", "Content-Length": String(jpeg.length), "Cache-Control": "private, max-age=604800, immutable" });
      res.end(jpeg);
      return done(200);
    }

    if (route === "POST /api/tv/unpair") {
      const t = bearer(req);
      if (t) tokens.delete(t);
      res.writeHead(204, { "Cache-Control": "no-store" });
      res.end();
      return done(204);
    }

    if (route === "POST /mock/revoke") {
      tokens.clear();
      send(res, 200, { revoked: true });
      return done(200);
    }
    if (route === "POST /mock/offline" || route === "POST /mock/online") {
      offline = route === "POST /mock/offline";
      send(res, 200, { offline });
      return done(200);
    }
    if (route === "GET /mock/state") {
      send(res, 200, { pairings: pairings.size, tokens: tokens.size, offline });
      return done(200);
    }

    send(res, 404, { error: "Not found" });
    return done(404);
  });

  return server;
}

// ------------------------------------------------------------------ main ---

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const port = envInt("PORT", 8787);
  const host = process.env.HOST ?? "0.0.0.0";
  const server = createMockServer({
    approveAfter: envInt("MOCK_APPROVE_AFTER", 3),
    pairTtlMs: envInt("MOCK_PAIR_TTL_MS", 10 * 60 * 1000),
    intervalMs: envInt("MOCK_INTERVAL_MS", 3000),
    refreshMs: envInt("MOCK_REFRESH_MS", 15000),
    log: true,
  });
  server.listen(port, host, () => {
    console.log(`SPOOLROOM mock TV API on http://${host}:${port}`);
    console.log(`Dev build for the Roku: npm run build -- --server http://<this-pc-lan-ip>:${port}`);
  });
}
