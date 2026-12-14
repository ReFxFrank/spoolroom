#!/usr/bin/env node
// Starts the Next.js standalone server for the e2e tests: the same artefact the Docker image
// ships (`next start` does not work with output: "standalone"). Run `pnpm build` first.
// Playwright's webServer runs this; it can also be started by hand for a reusable local server:
//
//   node e2e/start-server.mjs
//
// Every start gets a fresh, empty database in a throwaway temp folder, and a newly generated
// SETUP_TOKEN and SESSION_SECRET. The secrets go to playwright/.auth/server.json (gitignored)
// for e2e/auth.setup.ts and are never printed. The filament catalogs come from the fictional
// fixtures in e2e/fixtures/catalog (SPOOLROOM_CATALOG_FIXTURES), imported right after start.
// Label photos (Phase 4) never reach Anthropic: SPOOLROOM_LABEL_PARSE_FAKE points the reader at
// canned answers (e2e/fixtures/label-photo, copied into the data folder), and no API key is set.
//
// Printer sync (Phase 5): unless E2E_PRINTER_SYNC=0, this process also runs a fake Bambu Cloud
// (e2e/support/fake-bambu.mjs: HTTP API + aedes MQTT broker on 127.0.0.1, ports E2E_PORT+10 and
// +11), and the server gets a per-run SPOOLROOM_SECRETS_KEY plus SPOOLROOM_BAMBU_API_URL /
// SPOOLROOM_BAMBU_MQTT_URL pointing at it. The app honours those two overrides only for localhost
// URLs, so the test server can never reach Bambu.

import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  AUTH_DIR,
  BASE_URL,
  E2E_PORT,
  E2E_PRINTER_SYNC,
  FAKE_BAMBU_API_PORT,
  FAKE_BAMBU_MQTT_PORT,
  LABEL_FAKE_DIR,
  LABEL_PHOTO_FIXTURE_DIR,
  ORDER_FAKE_DIR,
  ORDER_IMPORT_FIXTURE_DIR,
  ROOT_DIR,
  SALE_FIXTURE_DIR,
  SALE_FIXTURE_SRC,
  SERVER_DATA_DIR,
  SERVER_SECRETS_FILE,
  TRANSLATE_FAKE_DIR,
  TRANSLATE_FIXTURE_FILE,
} from "./env.mjs";

const standalone = path.join(ROOT_DIR, ".next", "standalone");
const serverJs = path.join(standalone, "server.js");
const CATALOG_FIXTURE_DIR = path.join(ROOT_DIR, "e2e", "fixtures", "catalog");
const PICTURE_FIXTURE_DIR = path.join(ROOT_DIR, "e2e", "fixtures", "pictures");

function fail(message) {
  console.error(`[e2e:server] ${message}`);
  process.exit(1);
}

if (!fs.existsSync(serverJs)) fail(`${path.relative(ROOT_DIR, serverJs)} is missing: run \`pnpm build\` first.`);
for (const name of ["bambustudio.json", "ofd.json", "spoolmandb.json"]) {
  if (!fs.existsSync(path.join(CATALOG_FIXTURE_DIR, name))) fail(`catalog fixture e2e/fixtures/catalog/${name} is missing`);
}
if (!fs.existsSync(path.join(PICTURE_FIXTURE_DIR, "map.json"))) fail("picture fixture e2e/fixtures/pictures/map.json is missing");
if (!fs.existsSync(path.join(LABEL_PHOTO_FIXTURE_DIR, "default.json"))) {
  fail("label photo fixture e2e/fixtures/label-photo/default.json is missing");
}
if (!fs.existsSync(path.join(ORDER_IMPORT_FIXTURE_DIR, "default.json"))) {
  fail("order import fixture e2e/fixtures/order-import/default.json is missing");
}

// 1. Static assets the standalone server serves itself (the output docs: copy public/ and
//    .next/static next to server.js), plus migrations, which instrumentation.ts applies from
//    process.cwd()/drizzle (server.js chdirs into the standalone folder).
for (const [from, to] of [
  ["public", "public"],
  [path.join(".next", "static"), path.join(".next", "static")],
  ["drizzle", "drizzle"],
]) {
  const src = path.join(ROOT_DIR, from);
  if (!fs.existsSync(src)) {
    if (from === "public") continue;
    fail(`${from} is missing`);
  }
  const dest = path.join(standalone, to);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(src, dest, { recursive: true });
}

// 2. server.js reads .env copies in its folder as defaults; never let a developer's local .env
//    (secrets, a real DATABASE_PATH) leak into the test server. Same as the Dockerfile.
for (const entry of fs.readdirSync(standalone)) {
  if (entry === ".env" || entry.startsWith(".env.")) fs.rmSync(path.join(standalone, entry), { force: true });
}

// 3. Native addons as complete packages, exactly like the image build (Linux, so CI). Skipped on
//    Windows: the script re-points Turbopack's aliases with symlinks, which Windows refuses
//    without Developer Mode, and there `next build` already links them as junctions.
if (process.platform !== "win32") await new Promise((resolve, reject) => {
  const child = spawn(
    process.execPath,
    [path.join(ROOT_DIR, "ops", "docker", "copy-native-modules.mjs"), standalone, "better-sqlite3", "@node-rs/argon2", "mqtt", "sharp"],
    { cwd: ROOT_DIR, stdio: ["ignore", "ignore", "inherit"] },
  );
  child.on("error", reject);
  child.on("exit", (code) => (code === 0 ? resolve(undefined) : reject(new Error(`copy-native-modules exited with ${code}`))));
}).catch((error) => fail(error.message));

// On Windows the trace copies sharp's .node addon but not the libvips DLLs beside it (loaded by
// the OS, not by require), so the addon fails to open. Copy those platform packages whole.
if (process.platform === "win32") {
  const pnpmDir = path.join(standalone, "node_modules", ".pnpm");
  for (const entry of fs.existsSync(pnpmDir) ? fs.readdirSync(pnpmDir) : []) {
    if (!entry.startsWith("@img+sharp-")) continue;
    const src = path.join(ROOT_DIR, "node_modules", ".pnpm", entry);
    if (fs.existsSync(src)) fs.cpSync(src, path.join(pnpmDir, entry), { recursive: true, dereference: true });
  }
}

// 4. Fresh data folder. A server still running from an earlier run would hold the database open
//    (and the port), so a failure here is a real problem, not something to skip.
try {
  fs.rmSync(SERVER_DATA_DIR, { recursive: true, force: true });
} catch (error) {
  fail(`could not reset ${SERVER_DATA_DIR} (is an old test server still running?): ${error.message}`);
}
fs.mkdirSync(SERVER_DATA_DIR, { recursive: true });

// 4b. The fake label reader's answers: every canned JSON, default.json being the first answer.
//     Specs overwrite default.json there (never in the repo) to choose the next answer.
fs.mkdirSync(LABEL_FAKE_DIR, { recursive: true });
for (const entry of fs.readdirSync(LABEL_PHOTO_FIXTURE_DIR)) {
  if (entry.endsWith(".json")) fs.copyFileSync(path.join(LABEL_PHOTO_FIXTURE_DIR, entry), path.join(LABEL_FAKE_DIR, entry));
}
// 4c. The fake order reader (Phase 6), the same way.
fs.mkdirSync(ORDER_FAKE_DIR, { recursive: true });
for (const entry of fs.readdirSync(ORDER_IMPORT_FIXTURE_DIR)) {
  if (entry.endsWith(".json")) fs.copyFileSync(path.join(ORDER_IMPORT_FIXTURE_DIR, entry), path.join(ORDER_FAKE_DIR, entry));
}

// 4d. The fake name translator: one <sha256 of the name>.json per canned title.
fs.mkdirSync(TRANSLATE_FAKE_DIR, { recursive: true });
for (const [name, english] of Object.entries(JSON.parse(fs.readFileSync(TRANSLATE_FIXTURE_FILE, "utf8")))) {
  fs.writeFileSync(path.join(TRANSLATE_FAKE_DIR, `${createHash("sha256").update(name, "utf8").digest("hex")}.json`), JSON.stringify({ english }));
}

// 4e. Sale alerts: the fictional store pages, copied so the spec can swap one (a price drop).
if (!fs.existsSync(path.join(SALE_FIXTURE_SRC, "map.json"))) fail("sale alerts fixture e2e/fixtures/sale-watch/map.json is missing");
fs.rmSync(SALE_FIXTURE_DIR, { recursive: true, force: true });
fs.cpSync(SALE_FIXTURE_SRC, SALE_FIXTURE_DIR, { recursive: true });

// 5. Per-run secrets, shared with the auth setup through a gitignored file (mode 0600).
const runId = randomUUID();
const setupToken = randomBytes(32).toString("hex");
const sessionSecret = randomBytes(32).toString("hex");
fs.mkdirSync(AUTH_DIR, { recursive: true });
fs.writeFileSync(SERVER_SECRETS_FILE, `${JSON.stringify({ runId, port: E2E_PORT, setupToken }, null, 2)}\n`, { mode: 0o600 });
// The previous run's owner password and cookies belong to a database that no longer exists.
for (const stale of ["credentials.json", "owner.json"]) fs.rmSync(path.join(AUTH_DIR, stale), { force: true });

// 6. Start. Only an allowlist of the parent environment is passed through, so nothing from the
//    developer's shell (a real APP_URL, DATABASE_PATH, tokens) reaches the server.
//    Keys are matched case-insensitively and copied with their real spelling ("Path" on Windows).
const passthrough = new Set(["PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "TMPDIR", "HOME", "USERPROFILE", "LANG", "TZ", "CI"]);
/** @type {NodeJS.ProcessEnv} */
const env = {};
for (const key of Object.keys(process.env)) if (passthrough.has(key.toUpperCase())) env[key] = process.env[key];
Object.assign(env, {
  NODE_ENV: "production",
  NEXT_TELEMETRY_DISABLED: "1",
  PORT: String(E2E_PORT),
  HOSTNAME: "localhost",
  APP_URL: BASE_URL,
  WEBAUTHN_RP_ID: "localhost",
  WEBAUTHN_RP_NAME: "SPOOLROOM e2e",
  DATABASE_PATH: path.join(SERVER_DATA_DIR, "e2e.db"),
  SETUP_TOKEN: setupToken,
  SESSION_SECRET: sessionSecret,
  // Catalogs (Phase 3): never the network. Every catalog fetch reads the fictional fixture files
  // in e2e/fixtures/catalog, and the automatic startup refresh runs at once (instead of ~30 s
  // later) so the catalog is imported before the specs start. e2e/catalog.setup.ts waits for it.
  SPOOLROOM_CATALOG_FIXTURES: CATALOG_FIXTURE_DIR,
  SPOOLROOM_CATALOG_AUTO: "1",
  SPOOLROOM_CATALOG_AUTO_DELAY_MS: "0",
  // Label photos (Phase 4): the fake reader answers from LABEL_FAKE_DIR instead of calling Claude.
  // Under NODE_ENV=production the app honors it only with SPOOLROOM_E2E=1 AND a plain-http
  // loopback APP_URL (src/lib/label-photo/fake.ts), so it can never switch on at the https live
  // site. No ANTHROPIC_API_KEY: the fake alone makes label reading "configured", and the allowlist
  // above keeps a developer's real key out of the test server.
  SPOOLROOM_E2E: "1",
  SPOOLROOM_LABEL_PARSE_FAKE: LABEL_FAKE_DIR,
  // Order imports (Phase 6): the same fake mechanism and production guard (src/lib/order-import/fake.ts).
  SPOOLROOM_ORDER_PARSE_FAKE: ORDER_FAKE_DIR,
  // Name translation: the fake translator answers from TRANSLATE_FAKE_DIR (same production guard),
  // and the background worker runs fast so a spec sees a seeded non-Latin print name get its English
  // title within a second or two, through the real limits, cap and spend log.
  SPOOLROOM_TRANSLATE_FAKE: TRANSLATE_FAKE_DIR,
  SPOOLROOM_TRANSLATE_AUTO: "1",
  SPOOLROOM_TRANSLATE_DELAY_MS: "0",
  SPOOLROOM_TRANSLATE_INTERVAL_MS: "300",
  // Pictures: every fetch (store pages, images, pasted links) is answered from the fictional files
  // in e2e/fixtures/pictures (map.json), never the network; the same production guard as the fakes
  // above (src/lib/pictures/net.ts). The background worker is off so a spec sees exactly what its
  // own "Find picture" fetched; vitest covers the worker and the backfill.
  SPOOLROOM_IMAGES_FIXTURES: PICTURE_FIXTURE_DIR,
  SPOOLROOM_IMAGES_AUTO: "0",
  // Sale alerts: store pages answered from SALE_FIXTURE_DIR (same production guard), the daily
  // worker off: the spec uses "Check now"; vitest covers the worker's choices.
  SPOOLROOM_SALE_FIXTURES: SALE_FIXTURE_DIR,
  SPOOLROOM_SALE_AUTO: "0",
});

// 7. Printer sync against the fake Bambu Cloud (never the real one). A fresh secrets key per run:
//    the token the fake issues is stored encrypted with it, exactly like production.
/** @type {{ close(): Promise<void> } | null} */
let fakeBambu = null;
if (E2E_PRINTER_SYNC) {
  const { startFakeBambu } = await import("./support/fake-bambu.mjs");
  try {
    fakeBambu = await startFakeBambu({
      apiPort: FAKE_BAMBU_API_PORT,
      mqttPort: FAKE_BAMBU_MQTT_PORT,
      log: (line) => console.error(`[e2e:fake-bambu] ${line}`),
    });
  } catch (error) {
    fail(`could not start the fake Bambu Cloud on ports ${FAKE_BAMBU_API_PORT}/${FAKE_BAMBU_MQTT_PORT} (an old test server still running?): ${error.message}`);
  }
  Object.assign(env, {
    SPOOLROOM_SECRETS_KEY: randomBytes(32).toString("hex"),
    SPOOLROOM_BAMBU_API_URL: fakeBambu.apiUrl,
    SPOOLROOM_BAMBU_MQTT_URL: fakeBambu.mqttUrl,
    SPOOLROOM_PRINTER_SYNC: "1",
  });
  console.log(`[e2e:server] printer sync talks to the fake Bambu Cloud (${fakeBambu.apiUrl}, ${fakeBambu.mqttUrl})`);
} else {
  console.log("[e2e:server] printer sync e2e mode off (E2E_PRINTER_SYNC=0): no secrets key, no fake Bambu Cloud");
}

console.log(`[e2e:server] starting ${BASE_URL} (fresh database in ${SERVER_DATA_DIR})`);
const server = spawn(process.execPath, [serverJs], { cwd: standalone, env, stdio: "inherit" });

let stopping = false;
function cleanup() {
  try {
    fs.rmSync(SERVER_DATA_DIR, { recursive: true, force: true });
  } catch {
    // Windows may still hold the file for a moment; the next start wipes it anyway.
  }
}
function stop(signal) {
  if (stopping) return;
  stopping = true;
  server.kill(signal);
  void fakeBambu?.close().catch(() => {});
}
for (const signal of /** @type {const} */ (["SIGINT", "SIGTERM", "SIGHUP"])) process.on(signal, () => stop(signal));
server.on("error", (error) => fail(`could not start the server: ${error.message}`));
server.on("exit", (code, signal) => {
  cleanup();
  if (!stopping) console.error(`[e2e:server] server exited (${signal ?? code})`);
  process.exit(stopping ? 0 : (code ?? 1));
});
