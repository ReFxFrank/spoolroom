// Shared e2e constants: imported by playwright.config.ts, e2e/start-server.mjs,
// scripts/gen-test-videos.mjs and the specs, so the port, URLs and file locations agree.
// Plain ESM (no TypeScript) because the Node scripts import it directly.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Repository root: the nearest folder at or above the working directory whose package.json is
 * SPOOLROOM's. (Not import.meta: Playwright transpiles this file to CommonJS when the config
 * imports it, while the Node scripts load it as native ESM.)
 */
function findRoot() {
  for (let dir = process.cwd(); ; dir = path.dirname(dir)) {
    try {
      if (JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).name === "spoolroom") return dir;
    } catch {
      // no package.json here; keep walking up
    }
    if (path.dirname(dir) === dir) throw new Error("run the e2e tooling from inside the SPOOLROOM checkout");
  }
}

/** Repository root. */
export const ROOT_DIR = findRoot();

function readPort() {
  const raw = process.env.E2E_PORT?.trim();
  if (!raw) return 3123;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error(`E2E_PORT must be an integer from 1024 to 65535, got "${raw}"`);
  }
  return port;
}

/** Port of the standalone test server. Override with E2E_PORT. */
export const E2E_PORT = readPort();

/**
 * Origin the tests use. Always `localhost`, never 127.0.0.1: APP_URL, the Origin check, the
 * __Host- cookies and WebAuthn's RP ID all have to agree on it.
 */
export const BASE_URL = `http://localhost:${E2E_PORT}`;

/** Gitignored folder for per-run secrets, the test password and the saved storage state. */
export const AUTH_DIR = path.join(ROOT_DIR, "playwright", ".auth");

/** Written by e2e/start-server.mjs: { runId, setupToken, port }. Never printed. */
export const SERVER_SECRETS_FILE = path.join(AUTH_DIR, "server.json");

/** Written by e2e/auth.setup.ts: { runId, password } for the generated owner password. */
export const CREDENTIALS_FILE = path.join(AUTH_DIR, "credentials.json");

/** Signed-in browser state saved by the setup project and loaded by every other project. */
export const STORAGE_STATE_FILE = path.join(AUTH_DIR, "owner.json");

/** Gitignored folder for the generated fake-camera clips. */
export const VIDEOS_DIR = path.join(ROOT_DIR, "e2e", ".videos");

/**
 * Throwaway data folder of the test server (database, WAL, pre-restore snapshots). Wiped and
 * recreated on every server start, so each run begins with an empty database and /setup.
 */
export const SERVER_DATA_DIR = path.join(os.tmpdir(), `spoolroom-e2e-${E2E_PORT}`);

/** Committed canned label reads (fictional) and test photos for the Phase 4 label photo specs. */
export const LABEL_PHOTO_FIXTURE_DIR = path.join(ROOT_DIR, "e2e", "fixtures", "label-photo");

/**
 * The fake label reader's answer folder (SPOOLROOM_LABEL_PARSE_FAKE), inside the throwaway data
 * folder: e2e/start-server.mjs copies the canned answers here at start, and the specs swap
 * default.json to pick the next answer (e2e/support/label-photo.ts). Never the repo folder, so a
 * run never rewrites committed fixtures.
 */
export const LABEL_FAKE_DIR = path.join(SERVER_DATA_DIR, "label-photo");

/**
 * Phase 5 printer sync e2e mode (default on; E2E_PRINTER_SYNC=0 turns it off). The test server
 * then gets a throwaway SPOOLROOM_SECRETS_KEY and talks to the fake Bambu Cloud in
 * e2e/support/fake-bambu.mjs (HTTP API + aedes MQTT broker on localhost), never to Bambu.
 */
export const E2E_PRINTER_SYNC = process.env.E2E_PRINTER_SYNC?.trim() !== "0";

/** Fake Bambu Cloud HTTP API (and its /__e2e/ control routes): E2E_PORT + 10. */
export const FAKE_BAMBU_API_PORT = E2E_PORT + 10;
/** Fake Bambu MQTT broker (aedes): E2E_PORT + 11. */
export const FAKE_BAMBU_MQTT_PORT = E2E_PORT + 11;
export const FAKE_BAMBU_API_URL = `http://127.0.0.1:${FAKE_BAMBU_API_PORT}`;
export const FAKE_BAMBU_MQTT_URL = `mqtt://127.0.0.1:${FAKE_BAMBU_MQTT_PORT}`;

/** Committed canned order reads and pasted emails (fictional) for the Phase 6 order import spec. */
export const ORDER_IMPORT_FIXTURE_DIR = path.join(ROOT_DIR, "e2e", "fixtures", "order-import");

/**
 * The fake order reader's answer folder (SPOOLROOM_ORDER_PARSE_FAKE), inside the throwaway data
 * folder: e2e/start-server.mjs copies the canned answers here at start, and the spec swaps
 * default.json to pick the next answer (e2e/support/order-import.ts).
 */
export const ORDER_FAKE_DIR = path.join(SERVER_DATA_DIR, "order-import");

/** Committed canned English titles (fictional) for the name translation spec: name -> title. */
export const TRANSLATE_FIXTURE_FILE = path.join(ROOT_DIR, "e2e", "fixtures", "translate", "answers.json");

/**
 * The fake translator's answer folder (SPOOLROOM_TRANSLATE_FAKE), inside the throwaway data folder:
 * e2e/start-server.mjs writes <sha256 of the name>.json for each canned title; any other
 * non-Latin name gets "Fake translation of <name>".
 */
export const TRANSLATE_FAKE_DIR = path.join(SERVER_DATA_DIR, "translate");

/** Committed fictional store pages for the sale alerts spec (map.json: URL -> file, or "status:<code>"). */
export const SALE_FIXTURE_SRC = path.join(ROOT_DIR, "e2e", "fixtures", "sale-watch");

/**
 * The price watch's fixture folder (SPOOLROOM_SALE_FIXTURES), inside the throwaway data folder:
 * e2e/start-server.mjs copies SALE_FIXTURE_SRC here at start, and the spec swaps a page to change
 * the price (e2e/support/sale-watch.ts). Every store request is answered from here, never the network.
 */
export const SALE_FIXTURE_DIR = path.join(SERVER_DATA_DIR, "sale-watch");
