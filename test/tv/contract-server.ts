/**
 * Runs the Roku channel's contract tests (roku/test/mock-contract.test.mjs) against the REAL
 * SPOOLROOM server instead of the mock: the standalone build (`pnpm build` first) on a throwaway,
 * seeded database.
 *
 *   pnpm test:tv-contract          (TV_CONTRACT_PORT overrides the port, default 3600)
 *
 * - The database is migrated and seeded through the app's own services (test/tv/dashboard-seed.ts:
 *   two printers, AMS + AMS 2 Pro, a print at 42 %, an empty slot, a third-party spool without a
 *   hex, a multi-color spool, low stock) before the server starts.
 * - Printer sync is on and really connected, to the e2e fake Bambu Cloud (e2e/support/fake-bambu.mjs:
 *   HTTP API + MQTT broker on 127.0.0.1) through SPOOLROOM_BAMBU_API_URL / _MQTT_URL, which the app
 *   honours only for localhost, so this run can never reach Bambu. The seeded account holds a token
 *   the fake issued (encrypted with a test key). Once the server subscribed, the fake sends each
 *   printer's last seeded report again, so the dashboard has a live, fresh picture (the TV shows a
 *   printer online only then: docs/how-it-works.md, "TV pairing (server)").
 * - The owner's side of pairing (approve a code, revoke TVs) is played by a small control server in
 *   this process on 127.0.0.1, calling the same domain functions Settings › People › TVs uses, on
 *   the server's SQLite file (WAL lets both connections work). The app gets no test routes.
 * - The test file gets SPOOLROOM_TV_URL and SPOOLROOM_TV_CONTROL; the mock-only checks (forced
 *   expiry, forced 503) are skipped there and covered by src/lib/tv/__tests__ instead.
 *
 * Only an allowlist of the parent environment reaches the server (never a developer's .env).
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { openDatabase } from "@/db/client";
import { runMigrations } from "@/db/migrate";
import { approvePairing, listTvs, revokeTv } from "@/lib/tv/pairing";
import { SEED_P1S_RUNNING, SEED_P1S_SERIAL, SEED_P2S_FINISHED, SEED_P2S_SERIAL, SEED_SECRETS_KEY, seedRunoutPlan, seedTvDashboard, seedTvPicture } from "./dashboard-seed";

const ROOT = process.cwd();
const PORT = Number(process.env.TV_CONTRACT_PORT ?? 3600);
const BASE = `http://localhost:${PORT}`;
const standalone = path.join(ROOT, ".next", "standalone");
const serverJs = path.join(standalone, "server.js");

function fail(message: string): never {
  console.error(`[tv-contract] ${message}`);
  process.exit(1);
}

if (!Number.isInteger(PORT) || PORT < 1024 || PORT > 65000) fail("TV_CONTRACT_PORT must be 1024..65000");
if (!fs.existsSync(serverJs)) fail(".next/standalone/server.js is missing: run `pnpm build` first.");
if (!fs.existsSync(path.join(ROOT, "roku", "test", "mock-contract.test.mjs"))) fail("roku/test/mock-contract.test.mjs is missing");

// Migrations next to server.js (instrumentation applies them from its cwd), and no .env copies.
fs.rmSync(path.join(standalone, "drizzle"), { recursive: true, force: true });
fs.cpSync(path.join(ROOT, "drizzle"), path.join(standalone, "drizzle"), { recursive: true });
for (const entry of fs.readdirSync(standalone)) {
  if (entry === ".env" || entry.startsWith(".env.")) fs.rmSync(path.join(standalone, entry), { force: true });
}

// Native addons complete, as e2e/start-server.mjs does (the TV picture route re-encodes with
// sharp): the image build's copy step off Windows; on Windows the libvips DLLs beside sharp's addon.
if (process.platform !== "win32") {
  const copy = spawnSync(process.execPath, [path.join(ROOT, "ops", "docker", "copy-native-modules.mjs"), standalone, "better-sqlite3", "@node-rs/argon2", "mqtt", "sharp"], {
    cwd: ROOT,
    stdio: ["ignore", "ignore", "inherit"],
  });
  if (copy.status !== 0) fail(`copy-native-modules exited with ${copy.status}`);
} else {
  const pnpmDir = path.join(standalone, "node_modules", ".pnpm");
  for (const entry of fs.existsSync(pnpmDir) ? fs.readdirSync(pnpmDir) : []) {
    if (!entry.startsWith("@img+sharp-")) continue;
    const src = path.join(ROOT, "node_modules", ".pnpm", entry);
    if (fs.existsSync(src)) fs.cpSync(src, path.join(pnpmDir, entry), { recursive: true, dereference: true });
  }
}

// 1. Seeded database.
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "spoolroom-tv-contract-"));
const dbFile = path.join(dataDir, "spoolroom.db");
const imagesRoot = path.join(dataDir, "images");
const { sqlite, db } = openDatabase(dbFile);
runMigrations(db, path.join(ROOT, "drizzle"));

// 2. Owner-side control server (approve / revoke), loopback only.
const control = http.createServer((req, res) => {
  let body = "";
  req.on("data", (chunk: Buffer) => {
    body += chunk.toString("utf8");
    if (body.length > 4096) req.destroy();
  });
  req.on("end", () => {
    try {
      if (req.method === "POST" && req.url === "/approve") {
        const { pairCode } = JSON.parse(body || "{}") as { pairCode?: string };
        approvePairing(db, { code: pairCode ?? "" }, { ip: "127.0.0.1", sessionKey: "tv-contract" });
      } else if (req.method === "POST" && req.url === "/revoke") {
        for (const tv of listTvs(db)) revokeTv(db, tv.id);
      } else {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(204).end();
    } catch (e) {
      res.writeHead(500, { "content-type": "text/plain" }).end((e as Error).message);
    }
  });
});

// tsx runs this file as CommonJS (no top-level await): the rest lives in main().
async function fakeJson(url: string, init?: RequestInit): Promise<Record<string, unknown>> {
  const r = await fetch(url, { ...init, headers: { "content-type": "application/json", ...init?.headers } });
  if (!r.ok) throw new Error(`fake Bambu ${url}: HTTP ${r.status}`);
  return (await r.json()) as Record<string, unknown>;
}

async function main(): Promise<void> {
  // 1b. The fake Bambu Cloud (loopback only), a token from it, and the seeded database.
  const { startFakeBambu } = await import("../../e2e/support/fake-bambu.mjs");
  const fakeConst = await import("../../e2e/support/fake-bambu-constants.mjs");
  const fake = await startFakeBambu({ apiPort: PORT + 17, mqttPort: PORT + 18, log: (line: string) => console.error(`[tv-contract:fake-bambu] ${line}`) });
  const login = await fakeJson(`${fake.apiUrl}/v1/user-service/user/login`, { method: "POST", body: JSON.stringify({ account: fakeConst.FAKE_EMAIL, code: fakeConst.FAKE_CODE }) });
  const bind = (serial: string, name: string, model: string, product: string) => ({
    dev_id: serial,
    name,
    online: true,
    print_status: "RUNNING",
    dev_model_name: model,
    dev_product_name: product,
    dev_access_code: "TVCONTRACT",
  });
  await fakeJson(`${fake.apiUrl}/__e2e/config`, {
    method: "POST",
    body: JSON.stringify({ bindDevices: [bind(SEED_P1S_SERIAL, "Garage P1S", "C12", "P1S"), bind(SEED_P2S_SERIAL, "Workshop P2S", "N7", "P2S")] }),
  });
  seedTvDashboard(db, { now: Date.now(), withP2S: true, upkeep: true, uid: fakeConst.FAKE_UID, token: String(login.accessToken) });
  // The running print's plan says its spool falls short: the dashboard carries a run-out warning.
  seedRunoutPlan(db, 2000);
  // A slot picture (own photo) in the images folder the server will read.
  process.env.SPOOLROOM_IMAGES_DIR = imagesRoot;
  await seedTvPicture(db, Date.now());
  console.log(`[tv-contract] seeded ${dbFile}`);

  await new Promise<void>((resolve) => control.listen(0, "127.0.0.1", resolve));
  const controlUrl = `http://127.0.0.1:${(control.address() as { port: number }).port}`;

  // 3. The standalone server.
  const passthrough = new Set(["PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "TMPDIR", "HOME", "USERPROFILE", "LANG", "TZ", "CI"]);
  const env: Record<string, string | undefined> = {};
  for (const key of Object.keys(process.env)) if (passthrough.has(key.toUpperCase())) env[key] = process.env[key];
  Object.assign(env, {
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
    PORT: String(PORT),
    HOSTNAME: "localhost",
    APP_URL: BASE,
    WEBAUTHN_RP_ID: "localhost",
    WEBAUTHN_RP_NAME: "SPOOLROOM tv-contract",
    DATABASE_PATH: dbFile,
    SPOOLROOM_IMAGES_DIR: imagesRoot,
    SPOOLROOM_IMAGES_AUTO: "0",
    SPOOLROOM_SALE_AUTO: "0",
    SETUP_TOKEN: randomBytes(32).toString("hex"),
    SESSION_SECRET: randomBytes(32).toString("hex"),
    SPOOLROOM_CATALOG_AUTO: "0",
    SPOOLROOM_PRINTER_SYNC: "1",
    SPOOLROOM_SECRETS_KEY: SEED_SECRETS_KEY,
    // The fake Bambu Cloud on loopback: sync connects to it, nothing leaves this machine.
    SPOOLROOM_BAMBU_API_URL: fake.apiUrl,
    SPOOLROOM_BAMBU_MQTT_URL: fake.mqttUrl,
  });
  const server: ChildProcess = spawn(process.execPath, [serverJs], { cwd: standalone, env: env as NodeJS.ProcessEnv, stdio: ["ignore", "inherit", "inherit"] });

  let exitCode = 1;
  let stopping = false;
  function shutdown(): void {
    stopping = true;
    server.kill();
    control.close();
    void fake.close().catch(() => {});
    sqlite.close();
    setTimeout(() => {
      try {
        fs.rmSync(dataDir, { recursive: true, force: true });
      } catch {
        // Windows may hold the file a moment longer; it is in the temp folder anyway.
      }
      process.exit(exitCode);
    }, 500);
  }
  server.on("exit", (code) => {
    if (!stopping) console.error(`[tv-contract] server exited early (${code})`);
  });

  try {
    // 4. Wait for it: an unauthenticated dashboard call answers 401 once it is up.
    const deadline = Date.now() + 60_000;
    for (;;) {
      try {
        const r = await fetch(`${BASE}/api/tv/dashboard`);
        if (r.status === 401) break;
      } catch {
        // not listening yet
      }
      if (Date.now() > deadline) throw new Error("the server did not come up within 60 s");
      await new Promise((r) => setTimeout(r, 500));
    }
    // 4b. Printer sync connected to the fake (subscribed to both printers): each printer reports again.
    const topics = [SEED_P1S_SERIAL, SEED_P2S_SERIAL].map((s) => `device/${s}/report`);
    const syncDeadline = Date.now() + 60_000;
    for (;;) {
      const state = (await fakeJson(`${fake.apiUrl}/__e2e/state`)) as { subscriptions: { topic: string }[]; connectedClients: string[] };
      if (state.connectedClients.length > 0 && topics.every((t) => state.subscriptions.some((s) => s.topic === t))) break;
      if (Date.now() > syncDeadline) throw new Error("printer sync did not subscribe to the fake Bambu Cloud within 60 s");
      await new Promise((r) => setTimeout(r, 500));
    }
    for (const [serial, payload] of [
      [SEED_P1S_SERIAL, SEED_P1S_RUNNING],
      [SEED_P2S_SERIAL, SEED_P2S_FINISHED],
    ] as const) {
      await fakeJson(`${fake.apiUrl}/__e2e/report`, { method: "POST", body: JSON.stringify({ serial, payload }) });
    }
    await new Promise((r) => setTimeout(r, 1000));
    console.log(`[tv-contract] server up at ${BASE}, printer sync live; running roku/test/mock-contract.test.mjs against it`);

    // 5. The Roku channel's contract tests, pointed at the real server.
    exitCode = await new Promise<number>((resolve) => {
      const child = spawn(process.execPath, ["--test", "test/mock-contract.test.mjs"], {
        cwd: path.join(ROOT, "roku"),
        env: { ...process.env, SPOOLROOM_TV_URL: BASE, SPOOLROOM_TV_CONTROL: controlUrl },
        stdio: "inherit",
      });
      child.on("exit", (code) => resolve(code ?? 1));
    });
    console.log(`[tv-contract] ${exitCode === 0 ? "PASS" : "FAIL"}: the Roku contract tests against the real server`);
  } catch (e) {
    console.error(`[tv-contract] ${(e as Error).message}`);
    exitCode = 1;
  } finally {
    shutdown();
  }
}

void main();
