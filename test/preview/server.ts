/**
 * A furnished SPOOLROOM to look at: the app in dev mode on a throwaway database with sample data
 * (test/preview/seed.ts: a year of prints and orders, two printers printing right now), for design
 * work, screenshots and trying things out.
 *
 *   pnpm preview            (PORT overrides the port, default 3160; PREVIEW_PROD=1 serves the
 *                            standalone build instead, after `pnpm build`)
 *   node test/preview/printer.mjs p1s finish     change what a printer reports (see that file)
 *
 * - Everything stays on this machine: the printers are the e2e fake Bambu Cloud (HTTP API and MQTT
 *   broker on 127.0.0.1, port + 10 and + 11), catalogs, pictures and prices come from the e2e
 *   fixtures. This program passes on none of your own settings, but Next.js itself still reads a .env
 *   in the folder it runs in.
 * - The database and picture folder are made fresh in the temp folder at every start.
 * - Signed-in browser states for Playwright: playwright/.auth/preview-owner-<port>.json and
 *   preview-member-<port>.json (git-ignored). By hand: the password in seed.ts, name "sam" for the
 *   household member.
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDatabase } from "@/db/client";
import { runMigrations } from "@/db/migrate";
import { fullReports, P1S_SERIAL, P2S_SERIAL, PREVIEW_SECRETS_KEY, RUNNING, seedPreview } from "./seed";

const ROOT = process.cwd();
const PORT = Number(process.env.PORT ?? 3160);
const PROD = process.env.PREVIEW_PROD === "1";
const BASE = `http://localhost:${PORT}`;
const AUTH_DIR = path.join(ROOT, "playwright", ".auth");
const DATA_DIR = path.join(os.tmpdir(), `spoolroom-preview-${PORT}`);
const STATE_FILE = path.join(AUTH_DIR, `preview-printers-${PORT}.json`);
/** How often the printers repeat themselves, so the page always has a live picture. */
const REPORT_MS = 5000;

const fixture = (name: string) => path.join(ROOT, "e2e", "fixtures", name);

async function call(url: string, body?: unknown): Promise<Record<string, unknown>> {
  const init = body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return (await res.json()) as Record<string, unknown>;
}

function saveSignIn(who: "owner" | "member", token: string): void {
  // Same name rule as the app (src/lib/auth/cookies.ts): the dev server has no Secure cookies.
  const cookie = { name: PROD ? "__Host-spoolroom_session" : "spoolroom_session", value: token, domain: "localhost", path: "/", expires: Date.now() / 1000 + 30 * 86_400, httpOnly: true, secure: PROD, sameSite: "Lax" };
  fs.writeFileSync(path.join(AUTH_DIR, `preview-${who}-${PORT}.json`), JSON.stringify({ cookies: [cookie], origins: [] }));
}

/** Only what a program needs to start, never a developer's own settings. */
function baseEnv(): Record<string, string> {
  const pass = new Set(["PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "TMPDIR", "HOME", "USERPROFILE", "LANG", "TZ", "LOCALAPPDATA", "APPDATA"]);
  return Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => pass.has(e[0].toUpperCase()) && !!e[1]));
}

async function main(): Promise<void> {
  if (!Number.isInteger(PORT) || PORT < 1024 || PORT > 65_000) throw new Error("PORT must be 1024..65000");
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(AUTH_DIR, { recursive: true });

  // 1. The fake cloud, with both printers on the account, and a token it issued.
  const { startFakeBambu } = await import("../../e2e/support/fake-bambu.mjs");
  const fakeConst = await import("../../e2e/support/fake-bambu-constants.mjs");
  const fake = await startFakeBambu({ apiPort: PORT + 10, mqttPort: PORT + 11, log: () => {} });
  const login = await call(`${fake.apiUrl}/v1/user-service/user/login`, { account: fakeConst.FAKE_EMAIL, code: fakeConst.FAKE_CODE });
  const bound = (serial: string, name: string, model: string, product: string) => ({
    dev_id: serial,
    name,
    online: true,
    print_status: "RUNNING",
    dev_model_name: model,
    dev_product_name: product,
    dev_access_code: "PREVIEW",
  });
  await call(`${fake.apiUrl}/__e2e/config`, { bindDevices: [bound(P1S_SERIAL, "P1S", "C12", "P1S"), bound(P2S_SERIAL, "Basement P2S", "N7", "P2S")] });

  // 2. The household.
  const file = path.join(DATA_DIR, "preview.db");
  const { sqlite, db } = openDatabase(file);
  runMigrations(db, path.join(ROOT, "drizzle"));
  const tokens = await seedPreview(db, { uid: fakeConst.FAKE_UID, token: String(login.accessToken), now: Date.now() });
  sqlite.close();
  saveSignIn("owner", tokens.owner);
  saveSignIn("member", tokens.member);

  // 3. The app.
  const env: Record<string, string> = {
    ...baseEnv(),
    NEXT_TELEMETRY_DISABLED: "1",
    APP_URL: BASE,
    WEBAUTHN_RP_ID: "localhost",
    WEBAUTHN_RP_NAME: "SPOOLROOM preview",
    DATABASE_PATH: file,
    SETUP_TOKEN: randomBytes(32).toString("hex"),
    SESSION_SECRET: randomBytes(32).toString("hex"),
    SPOOLROOM_SECRETS_KEY: PREVIEW_SECRETS_KEY,
    SPOOLROOM_BAMBU_API_URL: fake.apiUrl,
    SPOOLROOM_BAMBU_MQTT_URL: fake.mqttUrl,
    SPOOLROOM_PRINTER_SYNC: "1",
    SPOOLROOM_CATALOG_FIXTURES: fixture("catalog"),
    SPOOLROOM_CATALOG_AUTO: "1",
    SPOOLROOM_CATALOG_AUTO_DELAY_MS: "0",
    SPOOLROOM_IMAGES_FIXTURES: fixture("pictures"),
    SPOOLROOM_IMAGES_AUTO: "0",
    SPOOLROOM_SALE_FIXTURES: fixture("sale-watch"),
    SPOOLROOM_SALE_AUTO: "0",
    SPOOLROOM_LABEL_PARSE_FAKE: fixture("label-photo"),
    SPOOLROOM_ORDER_PARSE_FAKE: fixture("order-import"),
    SPOOLROOM_TRANSLATE_FAKE: fixture("translate"),
    SPOOLROOM_TRANSLATE_AUTO: "0",
    SPOOLROOM_E2E: "1",
  };
  const standalone = path.join(ROOT, ".next", "standalone");
  if (PROD) {
    // The standalone build comes without its static files. Added, never deleted first: an e2e run may be using them.
    fs.cpSync(path.join(ROOT, ".next", "static"), path.join(standalone, ".next", "static"), { recursive: true });
    fs.cpSync(path.join(ROOT, "public"), path.join(standalone, "public"), { recursive: true });
  }
  const child = PROD
    ? spawn(process.execPath, [path.join(standalone, "server.js")], { cwd: standalone, env: { ...env, NODE_ENV: "production", PORT: String(PORT), HOSTNAME: "localhost" }, stdio: "inherit" })
    : spawn(process.execPath, [path.join(ROOT, "node_modules", "next", "dist", "bin", "next"), "dev", "-H", "localhost", "-p", String(PORT)], { cwd: ROOT, env: env as NodeJS.ProcessEnv, stdio: "inherit" });
  child.on("exit", (code) => process.exit(code ?? 0));
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      child.kill();
      process.exit(0);
    });
  }

  // 4. The printers talk: everything once per connection, then where the print is, every few seconds.
  fs.writeFileSync(STATE_FILE, "{}");
  const send = (serial: string, payload: unknown) => call(`${fake.apiUrl}/__e2e/report`, { serial, payload });
  let greeted = false;
  const speak = async () => {
    const { connectedClients } = await call(`${fake.apiUrl}/__e2e/state`);
    if (!Array.isArray(connectedClients) || connectedClients.length === 0) {
      greeted = false;
      return;
    }
    if (!greeted) {
      const full = fullReports("printing");
      await send(P1S_SERIAL, full.p1s);
      await send(P2S_SERIAL, full.p2sVersion);
      await send(P2S_SERIAL, full.p2s);
      greeted = true;
      console.log(`[preview] printers connected; open ${BASE}`);
    }
    const told = JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) as Record<string, unknown>;
    for (const serial of [P1S_SERIAL, P2S_SERIAL]) await send(serial, told[serial] ?? RUNNING[serial]);
  };
  const tick = () => void speak().catch((e: Error) => console.error(`[preview] printers: ${e.message}`)).finally(() => setTimeout(tick, REPORT_MS));
  tick();
}

main().catch((e: Error) => {
  console.error(`[preview] ${e.stack ?? e.message}`);
  process.exit(1);
});
