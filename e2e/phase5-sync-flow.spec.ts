import fs from "node:fs";
import path from "node:path";
import { expect, test, type Browser, type Locator, type Page, type TestInfo } from "@playwright/test";
import { BASE_URL, E2E_PRINTER_SYNC, ROOT_DIR, STORAGE_STATE_FILE } from "./env.mjs";
import {
  cloudTask,
  delta,
  emberTray,
  greyPetgTray,
  insertRead,
  insertStart,
  lagoonTray,
  P1S_SERIAL,
  P2S_SERIAL,
  p1sFull,
  printCancelled,
  printFinish,
  printIdle,
  printPrepare,
  printRunning,
  removeTray,
  RFID_EMBER,
  RFID_LAGOON,
} from "./fixtures/printer/p1s";
import { openApp, recordTiming, waitForHydrated } from "./support/app";
import {
  FAKE_CODE,
  FAKE_EMAIL,
  FAKE_EXPIRED_CODE,
  FAKE_TFA_EMAIL,
  FAKE_TOKEN_PREFIX,
  FAKE_UID,
  fakeBambu,
  type FakePublish,
} from "./support/fake-bambu-client";
import { addSpools, ensureProduct, PRODUCTS, printJobs, spoolsByTrayUuid, spoolUsageOne, syncAccount } from "./support/seed";

// Phase 5 printer sync end to end, against the fake Bambu Cloud started by e2e/start-server.mjs
// (an HTTP API + an aedes MQTT broker on 127.0.0.1; never Bambu). The fake "printer" speaks by
// having the broker publish report frames (e2e/fixtures/printer/p1s.ts); every PUBLISH SPOOLROOM
// attempts is recorded by the broker, so the read-only guarantee is checked on the wire.
//
// One story in order (serial): connect with an email code -> strict mode publishes nothing -> a
// full frame asks to set the printer up -> an RFID spool is inserted, claimed and shown in its slot
// (timed against the broker message) -> a linked spool follows by itself -> a new RFID spool is
// added from the catalog -> a third-party spool is assigned by hand -> a print books slicer grams
// per slot -> a cancelled print is scaled by progress -> a print without a cloud task asks for
// review -> an RFID spool follows the AMS, a weigh-in turns a gap into a badge -> the Sync log (and a backup without the
// sign-in) -> the switch-on path publishes only allowlisted status requests -> the 7-day expiry
// banner and reconnect -> a refused token stops sync without retry storms -> 2FA -> the P2S's
// AMS 2 Pro frame.
//
// With E2E_SCREENSHOTS=1 the phone screenshots are written to docs/screenshots/phase5-*.png.

const WRITE_DOCS = process.env.E2E_SCREENSHOTS === "1";
const PHONE = { width: 390, height: 844 };
/** The Phase 5 gate: a slot shows its spool within 10 s of the printer's report. */
const GATE_MS = 10_000;

const PUSHALL = '{"pushing":{"sequence_id":"0","command":"pushall"}}';
const GET_VERSION = '{"info":{"sequence_id":"0","command":"get_version"}}';
const ALLOWED_PAYLOADS = [PUSHALL, GET_VERSION];
const BOUND_SERIALS = [P1S_SERIAL, P2S_SERIAL];

test.describe.configure({ mode: "serial" });
test.skip(!E2E_PRINTER_SYNC, "printer sync e2e mode is off (E2E_PRINTER_SYNC=0)");

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

/** A signed-in phone-sized page (390 x 844) in its own context, for phone flows and screenshots. */
async function phonePage(browser: Browser): Promise<Page> {
  const context = await browser.newContext({
    baseURL: BASE_URL,
    storageState: STORAGE_STATE_FILE,
    viewport: PHONE,
    deviceScaleFactor: 2,
    hasTouch: true,
    serviceWorkers: "block",
  });
  return context.newPage();
}

async function snap(page: Page, testInfo: TestInfo, name: string, target?: Locator): Promise<void> {
  const file = WRITE_DOCS ? path.join(ROOT_DIR, "docs", "screenshots", `phase5-${name}.png`) : testInfo.outputPath(`phase5-${name}.png`);
  const close = page.locator(".toast-region .toast:not([data-leaving]) .toast-close");
  // One may leave by itself just then.
  while ((await close.count()) > 0) await close.first().click({ timeout: 1000 }).catch(() => {});
  if (target) await target.evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().top - 72));
  await page.waitForTimeout(400);
  await page.screenshot({ path: file, animations: "disabled" });
  await testInfo.attach(`phase5-${name}`, { path: file, contentType: "image/png" });
}

/** /printers, hydrated and subscribed to the live updates stream. */
async function openPrinters(page: Page): Promise<void> {
  await page.goto("/printers");
  await expect(page.getByRole("heading", { name: "Printers", level: 1 })).toBeVisible();
  await expect(page.locator("[data-live-mode]").first()).toHaveAttribute("data-live-mode", "live", { timeout: 15_000 });
}

/** /settings/printers, hydrated (the live status line is a client component). */
async function openSyncSettings(page: Page): Promise<void> {
  await page.goto("/settings/printers");
  await expect(page.getByRole("heading", { name: "Printers", level: 1 })).toBeVisible();
  await expect(page.locator("[data-live-mode]").first()).not.toHaveAttribute("data-live-mode", "connecting", { timeout: 15_000 });
}

/** Waits until SPOOLROOM's MQTT client is connected to the fake broker and subscribed to every bound printer. */
async function waitForSubscribed(since = 0): Promise<void> {
  await expect
    .poll(
      async () => {
        const s = await fakeBambu.state();
        const ok = s.connects.filter((c) => c.ok && c.at >= since);
        if (!ok.length || !s.connectedClients.length) return "not connected";
        const last = ok[ok.length - 1];
        const topics = s.subscriptions.filter((x) => x.clientId === last.clientId && x.at >= last.at).map((x) => x.topic);
        return BOUND_SERIALS.every((serial) => topics.includes(`device/${serial}/report`)) ? "subscribed" : `topics: ${topics.join(",")}`;
      },
      { message: "SPOOLROOM connected to the fake broker and subscribed", timeout: 20_000, intervals: [100, 250, 500] },
    )
    .toBe("subscribed");
}

/** The printer speaks, and the time the broker published it (epoch ms on this machine). */
function printerSays(payload: unknown): Promise<number> {
  return fakeBambu.report(P1S_SERIAL, payload);
}

function slot(page: Page, unit: number, tray: number): Locator {
  return page.getByTestId(`printer-${P1S_SERIAL}`).getByTestId(`slot-${unit}-${tray}`);
}
/** The sheet a slot opens. */
function slotSheet(page: Page): Locator {
  return page.getByRole("dialog", { name: /^What.s in / });
}


function questions(page: Page, kind: "setup" | "claim" | "assign" | "review"): Locator {
  return page.locator(`[data-testid^="${kind}-"]`);
}

async function publishes(): Promise<FakePublish[]> {
  return (await fakeBambu.state()).publishes;
}

/** Each payload is one of the two allowlisted status requests, to a bound printer's request topic. */
function expectOnlyAllowlisted(list: FakePublish[]): void {
  for (const p of list) {
    expect(ALLOWED_PAYLOADS, `payload ${p.payload}`).toContain(p.payload);
    expect(BOUND_SERIALS.map((s) => `device/${s}/request`), `topic ${p.topic}`).toContain(p.topic);
  }
}

async function sendCodeAndConnect(page: Page, email: string, code: string): Promise<void> {
  const connect = page.getByTestId("bambu-connect");
  await connect.getByLabel("Bambu account email").fill(email);
  await connect.getByRole("button", { name: "Send code" }).click();
  await expect(connect.getByLabel("Code from the email")).toBeVisible();
  await connect.getByLabel("Code from the email").fill(code);
  await connect.getByRole("button", { name: "Connect", exact: true }).click();
}

// Spools of the story (codes are allocated by the app).
const story = { lagoonCode: "", emberCode: "", greyCode: "" };

// ---------------------------------------------------------------------------------------------
// The story
// ---------------------------------------------------------------------------------------------

test("connect with an emailed code (phone): no password anywhere, honest identity, token encrypted at rest", async ({ browser }, testInfo) => {
  await fakeBambu.reset();
  const page = await phonePage(browser);
  await openSyncSettings(page);

  const connect = page.getByTestId("bambu-connect");
  await expect(connect).toBeVisible();
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
  await expect(page.getByTestId("status-request-switch")).toHaveAttribute("aria-checked", "false");

  await connect.getByLabel("Bambu account email").fill(FAKE_EMAIL);
  await snap(page, testInfo, "phone-settings-printers-connect", page.getByRole("heading", { name: "Bambu account" }));
  await connect.getByRole("button", { name: "Send code" }).click();
  const codeField = connect.getByLabel("Code from the email");
  await expect(codeField).toBeVisible();
  await expect(connect.getByText(FAKE_EMAIL)).toBeVisible();
  await expect(connect.getByRole("button", { name: /Send a new code \(\d+ s\)/ })).toBeDisabled();
  await snap(page, testInfo, "phone-settings-printers-code", page.getByRole("heading", { name: "Bambu account" }));

  // Expired and wrong codes are explained; nothing is stored.
  await codeField.fill(FAKE_EXPIRED_CODE);
  await connect.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(connect.getByText(/That code has expired/)).toBeVisible();
  await codeField.fill("999999");
  await connect.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(connect.getByText(/That code isn.t right/)).toBeVisible();
  expect(syncAccount(FAKE_TOKEN_PREFIX)).toBeNull();

  await codeField.fill(FAKE_CODE);
  await connect.getByRole("button", { name: "Connect", exact: true }).click();
  const account = page.getByTestId("bambu-account");
  await expect(account).toBeVisible({ timeout: 15_000 });
  await expect(account).toContainText(FAKE_EMAIL);
  await expect(account).toContainText("2 printers");
  await expect(account).toContainText(/\((89|90) days left\)/);
  await expect(page.locator('input[type="password"]')).toHaveCount(0);

  // On the wire: code login only, the honest identity on every call, never a password.
  const { calls } = await fakeBambu.state();
  expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
    "POST /v1/user-service/user/sendemail/code",
    "POST /v1/user-service/user/login",
    "POST /v1/user-service/user/login",
    "POST /v1/user-service/user/login",
    "GET /v1/design-user-service/my/preference",
    "GET /v1/iot-service/api/user/bind",
  ]);
  for (const c of calls) {
    expect(c.userAgent, `${c.path} User-Agent`).toMatch(/^SPOOLROOM\/\d+\.\d+\.\d+$/);
    expect(c.clientName, `${c.path} X-BBL-Client-Name`).toBe("SPOOLROOM");
    expect(Object.keys(c.body ?? {}), `${c.path} body`).not.toContain("password");
  }
  expect(calls[0].body).toEqual({ email: FAKE_EMAIL, type: "codeLogin" });
  expect(calls[3].body).toEqual({ account: FAKE_EMAIL, code: FAKE_CODE });
  expect(calls.slice(4).every((c) => c.token === "ok")).toBe(true);

  // At rest: AES-GCM ciphertext only; the token itself is nowhere in the row.
  const stored = syncAccount(FAKE_TOKEN_PREFIX);
  expect(stored).toMatchObject({ email: FAKE_EMAIL, uid: FAKE_UID, tokenStoredEncrypted: true, tokenPlaintextFound: false, authState: "ok" });

  // The worker connects once, as u_<uid>, and subscribes to both printers' report topics.
  await waitForSubscribed();
  const { connects } = await fakeBambu.state();
  expect(connects.filter((c) => c.ok)).toHaveLength(1);
  expect(connects[0]).toMatchObject({ username: `u_${FAKE_UID}`, token: "ok" });
  await page.context().close();
});

test("strict mode by default: the status-request switch is off, Refresh is disabled, nothing is published", async ({ page }) => {
  await openSyncSettings(page);
  await expect(page.getByTestId("status-request-switch")).toHaveAttribute("aria-checked", "false");
  await expect(page.getByRole("button", { name: "Refresh Workshop P1S from the printer" })).toBeDisabled();
  await expect(page.getByTestId("sync-phase")).toHaveText("Connected");
  expect(await publishes()).toEqual([]);
});

test("a full frame asks once to set up the printer; setting it up shows its AMS slots", async ({ page }, testInfo) => {
  await openPrinters(page);
  const sent = await printerSays(p1sFull());
  const setup = page.getByTestId(`setup-${P1S_SERIAL}`);
  await expect(setup).toBeVisible({ timeout: GATE_MS });
  recordTiming(testInfo, "full frame -> setup question shown", Date.now() - sent);
  await expect(setup).toContainText("Set up Workshop P1S");

  // A second full frame does not ask again.
  await printerSays(p1sFull());
  await page.waitForTimeout(1_500);
  await expect(questions(page, "setup")).toHaveCount(1);

  await setup.getByRole("radio", { name: "Add it as a new printer" }).check();
  await expect(setup.getByLabel("Name")).toHaveValue("Workshop P1S");
  await setup.getByRole("button", { name: "Set up", exact: true }).click();
  await expect(setup).toBeHidden({ timeout: GATE_MS });

  const panel = page.getByTestId(`printer-${P1S_SERIAL}`);
  await expect(panel.getByTestId("ams-unit-0")).toBeVisible();
  await expect(slot(page, 0, 0)).toContainText("Empty");
  await expect(slot(page, 0, 1)).toContainText("PETG");
  await expect(slot(page, 0, 1)).toContainText("#8A8D8F");
  await expect(slot(page, 0, 1)).toContainText("Which spool is this?");
  // A tray SPOOLROOM doesn't know: the drawn spool in the color the AMS reports; empty slots get none.
  // One drawing per unit.
  await expect(panel.getByTestId("ams-unit-0").locator('[data-drawing="ams"] [data-hex="#8A8D8F"]').first()).toBeAttached();
  await expect(slot(page, 0, 0).locator("[data-picture]")).toHaveCount(0);
  // The third-party slot asks "Which spool is in …?" (answered later in this story).
  await expect(questions(page, "assign")).toHaveCount(1);
});

test("an inserted RFID spool: claim prompt, one tap confirms, the spool shows in its slot within 10 s", async ({ page, browser }, testInfo) => {
  const lagoon = ensureProduct({
    brandName: "Bambu Lab",
    line: "PLA Basic",
    material: "PLA",
    colorName: "E2E Test Lagoon",
    storeHex: "#2A6F97",
    netWeightG: 1000,
    bambuColorCode: "99001",
    bambuFilamentId: "GFA00",
  });
  addSpools(lagoon, 1, "sealed");

  await openPrinters(page);
  await printerSays(insertStart(0, 0b0011));
  const sent = await printerSays(insertRead(0, lagoonTray(0, 100), 0b0011));

  const claim = questions(page, "claim");
  await expect(claim).toHaveCount(1, { timeout: GATE_MS });
  const promptMs = Date.now() - sent;
  recordTiming(testInfo, "RFID tray read (broker message) -> claim prompt shown", promptMs);
  expect(promptMs).toBeLessThan(GATE_MS);
  await expect(claim).toContainText(/Is this your S-\d{4}\?/);
  await expect(claim).toContainText("code 99001");
  await expect(claim.getByRole("img", { name: /E2E Test Lagoon, #2A6F97/ }).first()).toBeVisible();

  // Phone screenshot of the prompt before answering it.
  const phone = await phonePage(browser);
  await openPrinters(phone);
  await expect(questions(phone, "claim")).toBeVisible();
  await snap(phone, testInfo, "phone-claim-prompt", phone.getByRole("heading", { name: "Needs your answer" }));
  const yesPhone = questions(phone, "claim").getByRole("button", { name: /^Yes, it's S-\d{4}$/ });
  expect((await yesPhone.boundingBox())?.height ?? 0, "confirm button is a 44 px target").toBeGreaterThanOrEqual(44);
  await phone.context().close();

  const yes = claim.getByRole("button", { name: /^Yes, it's S-\d{4}$/ });
  story.lagoonCode = ((await yes.textContent()) ?? "").match(/S-\d{4}/)![0];
  const tapped = Date.now();
  await yes.click();
  await expect(slot(page, 0, 0)).toContainText(story.lagoonCode, { timeout: GATE_MS });
  const total = Date.now() - sent;
  recordTiming(testInfo, "confirm tap -> spool shown in its slot", Date.now() - tapped);
  recordTiming(testInfo, "RFID tray read (broker message) -> claimed spool shown in its slot, incl. the tap", total);
  await expect(claim).toHaveCount(0);
  // Where the link comes from is in the slot's sheet.
  await slot(page, 0, 0).click();
  await expect(slotSheet(page)).toContainText("RFID, linked to this spool");
  await page.keyboard.press("Escape");
  await expect(slotSheet(page)).toHaveCount(0);

  const spool = spoolUsageOne(story.lagoonCode);
  expect(spool).toMatchObject({ status: "loaded", bambuTrayUuid: RFID_LAGOON.uuid });
  expect(spool.locationName).toBeTruthy();
});

test("a linked RFID spool moved to another slot follows by itself within 10 s of the report", async ({ page }, testInfo) => {
  await openPrinters(page);
  await printerSays(removeTray(0, 0b0010));
  await expect(slot(page, 0, 0)).toContainText("Empty", { timeout: GATE_MS });
  await expect(slot(page, 0, 0)).not.toContainText(story.lagoonCode);

  // Into slot 3, the spool's other tag facing the reader (same tray UUID, other tag UID).
  await printerSays(insertStart(2, 0b0110));
  const sent = await printerSays(insertRead(2, lagoonTray(2, 99, RFID_LAGOON.tagUidOtherSide), 0b0110));
  await expect(slot(page, 0, 2)).toContainText(story.lagoonCode, { timeout: GATE_MS });
  const ms = Date.now() - sent;
  recordTiming(testInfo, "linked RFID spool inserted (broker message) -> shown in its new slot (no tap)", ms);
  expect(ms).toBeLessThan(GATE_MS);
  await expect(questions(page, "claim")).toHaveCount(0);
  expect(spoolUsageOne(story.lagoonCode).status).toBe("loaded");
});

test("an RFID spool SPOOLROOM doesn't have is added as a new spool from the catalog suggestion", async ({ page }) => {
  await openPrinters(page);
  await printerSays(insertStart(3, 0b1110));
  await printerSays(insertRead(3, emberTray(3, 100), 0b1110));
  const claim = questions(page, "claim");
  await expect(claim).toHaveCount(1, { timeout: GATE_MS });
  await expect(claim).toContainText("code 99002");

  // Earlier specs may have left unlinked Ember spools (then they are offered first): add a new one either way.
  await claim.getByRole("button", { name: /^(Something else|Choose the spool)$/ }).click();
  const sheet = page.getByRole("dialog", { name: /^Which spool is in / });
  await expect(sheet).toBeVisible();
  await sheet
    .locator("section", { has: page.getByRole("heading", { name: "Or add it as a new spool" }) })
    .getByRole("button", { name: /E2E Test Ember/ })
    .click();
  await expect(sheet).toBeHidden({ timeout: GATE_MS });

  await expect.poll(() => spoolsByTrayUuid([RFID_EMBER.uuid]).length).toBe(1);
  const [ember] = spoolsByTrayUuid([RFID_EMBER.uuid]);
  story.emberCode = ember.code;
  expect(ember.status).toBe("loaded");
  // A new spool starts at its net weight.
  expect(ember.remainingG).toBeGreaterThan(0);
  await expect(slot(page, 0, 3)).toContainText(story.emberCode, { timeout: GATE_MS });
  await expect(claim).toHaveCount(0);
});

test("third-party spool: 'This slot holds…' assigns it by hand, and it stays across a full frame", async ({ page }) => {
  const grey = ensureProduct(PRODUCTS.esunGrey);
  [{ code: story.greyCode }] = addSpools(grey, 1, "open");

  await openPrinters(page);
  const ask = questions(page, "assign");
  await expect(ask).toHaveCount(1);
  await expect(ask).toContainText("No RFID tag");
  await expect(ask).toContainText("PETG");
  await ask.getByRole("button", { name: "Choose the spool" }).click();

  const sheet = page.getByRole("dialog", { name: /^What's in Workshop P1S · / });
  await expect(sheet).toBeVisible();
  await sheet.getByRole("searchbox", { name: "Search spools" }).fill(story.greyCode);
  await sheet.getByRole("button", { name: new RegExp(`^${story.greyCode}: `) }).click();
  await expect(sheet).toBeHidden({ timeout: GATE_MS });
  await expect(slot(page, 0, 1)).toContainText(story.greyCode, { timeout: GATE_MS });
  await expect(ask).toHaveCount(0);
  expect(spoolUsageOne(story.greyCode).status).toBe("loaded");

  // Sticky: the same tray in a full frame keeps the assignment and asks nothing.
  await printerSays(
    p1sFull([
      { id: 1, tray: greyPetgTray(1) },
      { id: 2, tray: lagoonTray(2, 99, RFID_LAGOON.tagUidOtherSide) },
      { id: 3, tray: emberTray(3, 100) },
    ]),
  );
  await page.waitForTimeout(2_000);
  await expect(slot(page, 0, 1)).toContainText(story.greyCode);
  await expect(slot(page, 0, 2)).toContainText(story.lagoonCode);
  await expect(slot(page, 0, 3)).toContainText(story.emberCode);
  await expect(questions(page, "assign")).toHaveCount(0);
  await expect(questions(page, "claim")).toHaveCount(0);
});

test("slot tiles show pictures: a known spool's own photo, the drawn spool otherwise, never instead of the swatch", async ({ page, browser }) => {
  // The owner's own photo of the Lagoon product (the product page's upload, as on the phone).
  const lagoonId = ensureProduct({
    brandName: "Bambu Lab",
    line: "PLA Basic",
    material: "PLA",
    colorName: "E2E Test Lagoon",
    storeHex: "#2A6F97",
    netWeightG: 1000,
    bambuColorCode: "99001",
    bambuFilamentId: "GFA00",
  });
  await openApp(page, `/catalog/${lagoonId}`);
  await waitForHydrated(page.getByTestId("picture-file"));
  await page.getByTestId("picture-file").setInputFiles(path.join(ROOT_DIR, "e2e", "fixtures", "pictures", "own-photo.jpg"));
  await expect(page.getByText("Photo saved.")).toBeVisible();

  await openPrinters(page);
  // Known spool with a photo: the photo, lazy, decorative, in the slot's sheet.
  await slot(page, 0, 2).click();
  const lagoonPicture = slotSheet(page).locator("[data-picture]").first();
  await expect(lagoonPicture).toHaveAttribute("data-picture", "own");
  const img = lagoonPicture.locator("img");
  await expect(img).toHaveAttribute("loading", "lazy");
  await expect(img).toHaveAttribute("alt", "");
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(slotSheet(page)).toHaveCount(0);
  await expect(slot(page, 0, 2)).toContainText("#2A6F97");
  await expect(slot(page, 0, 2)).toContainText("E2E Test Lagoon");
  await expect(slot(page, 0, 2).getByRole("img", { name: /E2E Test Lagoon, #2A6F97/ })).toBeVisible();
  // Third-party spool without a picture: the drawn spool in its product's hex.
  await expect(page.getByTestId(`printer-${P1S_SERIAL}`).getByTestId("ams-unit-0").locator('[data-drawing="ams"] [data-hex="#8A8D8F"]').first()).toBeAttached();
  await expect(slot(page, 0, 1)).toContainText("#8A8D8F");
  // An empty slot has no picture.
  await expect(slot(page, 0, 0)).toContainText("Empty");
  await expect(slot(page, 0, 0).locator("[data-picture]")).toHaveCount(0);

  // Home's printer card carries the same pictures.
  await page.goto("/");
  const strip = page.getByTestId("home-ams-strip");
  await expect(strip.locator('[data-picture="own"]')).toHaveCount(1);
  await expect(strip.locator('[data-picture="drawn"] [data-hex="#8A8D8F"]').first()).toBeAttached();

  // E2E_DESIGN_SHOTS=1: phone screenshots, light and dark, for the design review (git-ignored).
  if (process.env.E2E_DESIGN_SHOTS === "1") {
    const dir = path.join(ROOT_DIR, "e2e", ".design-review", "ams-pictures");
    fs.mkdirSync(dir, { recursive: true });
    for (const scheme of ["light", "dark"] as const) {
      const phone = await phonePage(browser);
      await phone.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      await openPrinters(phone);
      const unit = phone.getByTestId(`printer-${P1S_SERIAL}`).getByTestId("ams-unit-0");
      await unit.evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().top - 120));
      await phone.waitForTimeout(400);
      await phone.screenshot({ path: path.join(dir, `printers-phone-${scheme}.png`), animations: "disabled" });
      await phone.goto("/");
      const card = phone.getByTestId("home-ams-strip");
      await expect(card.locator('[data-picture="own"] img')).toBeVisible();
      await card.evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().top - 72));
      await phone.waitForTimeout(400);
      await phone.screenshot({ path: path.join(dir, `home-phone-${scheme}.png`), animations: "disabled" });
      await phone.context().close();
    }
  }
});

test("a print start -> finish books each slot's slicer grams to the spool that was in that slot", async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const before = { lagoon: spoolUsageOne(story.lagoonCode).remainingG, grey: spoolUsageOne(story.greyCode).remainingG };
  await fakeBambu.configure({
    tasks: [
      cloudTask({ id: "899990", title: "Some older print", status: 2, slots: [{ ams: 2, weight: 99, type: "PLA" }] }),
      cloudTask({
        id: "900001",
        title: "E2E bracket",
        status: 2,
        slots: [
          { ams: 2, weight: 20, type: "PLA" },
          { ams: 1, weight: 10, type: "PETG" },
        ],
      }),
    ],
  });
  const tasksCallsBefore = (await fakeBambu.state()).calls.filter((c) => c.path === "/v1/user-service/my/tasks").length;

  await openPrinters(page);
  await printerSays(printPrepare("900001", "E2E bracket"));
  await printerSays(printRunning(30, 2));
  await expect(slot(page, 0, 2)).toHaveAttribute("data-active", "true", { timeout: GATE_MS });
  await expect(slot(page, 0, 2)).toContainText("Printing");
  await printerSays(printRunning(70, 1));
  await expect(slot(page, 0, 1)).toHaveAttribute("data-active", "true", { timeout: GATE_MS });
  const ended = await printerSays(printFinish());

  // One task lookup after the FINISH transition (the first try is 15 s later), then booked.
  await expect
    .poll(() => printJobs(P1S_SERIAL).find((j) => j.taskId === "900001")?.status, { timeout: 60_000, intervals: [1_000] })
    .toBe("booked");
  recordTiming(testInfo, "print FINISH (broker message) -> grams booked (first lookup is 15 s after the end)", Date.now() - ended);

  const job = printJobs(P1S_SERIAL).find((j) => j.taskId === "900001")!;
  expect(job).toMatchObject({ result: "FINISH" });
  expect(job.usage.map((u) => [u.trayIndex, u.grams, u.status]).sort()).toEqual([
    [1, 10, "booked"],
    [2, 20, "booked"],
  ]);

  const lagoon = spoolUsageOne(story.lagoonCode);
  const grey = spoolUsageOne(story.greyCode);
  expect(lagoon.remainingG).toBeCloseTo(before.lagoon - 20, 5);
  expect(grey.remainingG).toBeCloseTo(before.grey - 10, 5);
  expect(lagoon.remainingSource).toBe("estimate");
  const lagoonEvent = lagoon.events.find((e) => e.printTaskId === "900001");
  expect(lagoonEvent).toMatchObject({ kind: "manual", gramsDelta: -20 });
  expect(lagoonEvent?.note).toMatch(/E2E bracket/);
  expect(grey.events.filter((e) => e.printTaskId === "900001")).toMatchObject([{ gramsDelta: -10 }]);
  // The Ember spool in slot 4 wasn't used by this print.
  expect(spoolUsageOne(story.emberCode).events.some((e) => e.printTaskId === "900001")).toBe(false);

  // Exactly one my/tasks call after the end, honestly identified, for this printer. (While a print
  // runs, the run-out warning may also look it up, at most 3 times in its first 2 minutes; this print
  // ends well before its first try at 20 s, which then skips.)
  const taskCalls = (await fakeBambu.state()).calls.filter((c) => c.path === "/v1/user-service/my/tasks").slice(tasksCallsBefore).filter((c) => c.at >= ended);
  expect(taskCalls).toHaveLength(1);
  expect(taskCalls[0]).toMatchObject({ method: "GET", token: "ok", clientName: "SPOOLROOM" });
  expect(taskCalls[0].query.deviceId).toBe(P1S_SERIAL);
  expect(taskCalls[0].userAgent).toMatch(/^SPOOLROOM\//);

  const prints = page.getByRole("region", { name: "Recent prints" });
  await expect(prints.getByText("E2E bracket").first()).toBeVisible({ timeout: GATE_MS });
  await expect(prints.getByText(/30 g/).first()).toBeVisible();
});

test("a cancelled print is booked as an estimate scaled by its last progress", async ({ page }) => {
  test.setTimeout(90_000);
  const before = spoolUsageOne(story.emberCode).remainingG;
  await fakeBambu.configure({ tasks: [cloudTask({ id: "900011", title: "E2E cancelled", status: 3, slots: [{ ams: 3, weight: 25, type: "PLA" }] })] });

  await openPrinters(page);
  await printerSays(printPrepare("900011", "E2E cancelled"));
  await printerSays(printRunning(40, 3));
  await expect(slot(page, 0, 3)).toHaveAttribute("data-active", "true", { timeout: GATE_MS });
  // Cancelled on the printer: FAILED, and mc_percent drops to 0 in the same frame.
  await printerSays(printCancelled());

  await expect
    .poll(() => printJobs(P1S_SERIAL).find((j) => j.taskId === "900011")?.status, { timeout: 60_000, intervals: [1_000] })
    .toBe("booked");
  const job = printJobs(P1S_SERIAL).find((j) => j.taskId === "900011")!;
  expect(job).toMatchObject({ result: "FAILED", lastPercent: 40 });
  expect(job.usage).toMatchObject([{ trayIndex: 3, grams: 10, factor: 0.4, status: "booked" }]);

  const ember = spoolUsageOne(story.emberCode);
  expect(ember.remainingG).toBeCloseTo(before - 10, 5);
  expect(ember.remainingSource).toBe("estimate");
  const ev = ember.events.find((e) => e.printTaskId === "900011");
  expect(ev).toMatchObject({ gramsDelta: -10 });
  expect(ev?.note).toMatch(/40% of 25 g/);

  await expect(page.getByRole("region", { name: "Recent prints" }).getByText(/E2E cancelled/)).toBeVisible({ timeout: GATE_MS });
  await expect(page.getByRole("region", { name: "Recent prints" }).getByText(/10 g \(failed, scaled\)/)).toBeVisible();
  await printerSays(printIdle());
});

test("a print without a Bambu Cloud task becomes a 'needs review' item at once, with no lookup", async ({ page }) => {
  const tasksBefore = (await fakeBambu.state()).calls.filter((c) => c.path === "/v1/user-service/my/tasks").length;
  await openPrinters(page);
  await printerSays(delta({ gcode_state: "PREPARE", task_id: "0", subtask_id: "0", subtask_name: "From SD card", mc_percent: 0 }));
  await printerSays(printRunning(50, 1));
  await printerSays(printFinish());

  const review = questions(page, "review");
  await expect(review).toHaveCount(1, { timeout: GATE_MS });
  await expect(review).toContainText("From SD card");
  await page.waitForTimeout(1_000);
  expect((await fakeBambu.state()).calls.filter((c) => c.path === "/v1/user-service/my/tasks")).toHaveLength(tasksBefore);
  // Dismiss takes two taps (it books nothing more for that print).
  await review.getByRole("button", { name: /^Dismiss, book nothing/ }).click();
  await review.getByRole("button", { name: "Tap again: book nothing more" }).click();
  await expect(review).toHaveCount(0, { timeout: GATE_MS });
  await printerSays(printIdle());
});

test("run-out warning: a running print that needs more than the third-party spool in its slot has left shows a line on its card", async ({ page }) => {
  test.setTimeout(120_000);
  const greyLeft = spoolUsageOne(story.greyCode).remainingG;
  const planG = Math.round(greyLeft + 150);
  // Bambu Cloud lists the running print (status 4) with the slicer's grams per slot: more than the
  // Grey PETG in slot 2 (assigned by hand, no RFID) holds.
  await fakeBambu.configure({ tasks: [cloudTask({ id: "900021", title: "E2E long vase", status: 4, slots: [{ ams: 1, weight: planG, type: "PETG" }] })] });
  const callsBefore = (await fakeBambu.state()).calls.filter((c) => c.path === "/v1/user-service/my/tasks").length;

  await openPrinters(page);
  const started = await printerSays(printPrepare("900021", "E2E long vase"));
  await printerSays(printRunning(5, 1));
  await expect(slot(page, 0, 1)).toHaveAttribute("data-active", "true", { timeout: GATE_MS });

  // One plan lookup 20 s after the start, then the card says it (live, no reload).
  const warning = page.getByTestId(`printer-${P1S_SERIAL}`).getByTestId("runout-warning");
  await expect(warning).toContainText(new RegExp(`${story.greyCode} may run out (around \\d+ %|near the end)`), { timeout: 45_000 });
  await expect(warning).toContainText(/Needs about [\d,]+ g, about [\d,]+ g left \(SPOOLROOM's estimate\)/);
  const job = printJobs(P1S_SERIAL).find((j) => j.taskId === "900021")!;
  expect(job.planState).toBe("known");
  const calls = (await fakeBambu.state()).calls.filter((c) => c.path === "/v1/user-service/my/tasks").slice(callsBefore);
  expect(calls).toHaveLength(1);
  expect(calls[0].at - started).toBeGreaterThanOrEqual(19_000);
  expect(calls[0]).toMatchObject({ method: "GET", token: "ok", clientName: "SPOOLROOM" });
  // Nothing was published to the printer for it.
  expectOnlyAllowlisted(await publishes());

  // Cancelled: the line goes away with the print; the booking takes a sliver (5 % of 10 g).
  await fakeBambu.configure({ tasks: [cloudTask({ id: "900021", title: "E2E long vase", status: 3, slots: [{ ams: 1, weight: 10, type: "PETG" }] })] });
  await printerSays(printCancelled());
  await expect(page.getByTestId(`printer-${P1S_SERIAL}`).getByTestId("runout-warning")).toHaveCount(0, { timeout: GATE_MS });
  await expect
    .poll(() => printJobs(P1S_SERIAL).find((j) => j.taskId === "900021")?.status, { timeout: 60_000, intervals: [1_000] })
    .toBe("booked");
  await printerSays(printIdle());
});

test("an RFID spool follows the AMS by itself; after a weigh-in a gap is a badge and 'Use AMS value' a tap", async ({ page }) => {
  test.setTimeout(60_000);
  const before = spoolUsageOne(story.lagoonCode);
  await openPrinters(page);
  // The AMS now estimates 80% of 1000 g, far from what SPOOLROOM has booked: SPOOLROOM follows it, as the printer.
  await printerSays(delta({ ams: { ams: [{ id: "0", tray: [lagoonTray(2, 80, RFID_LAGOON.tagUidOtherSide)] }] } }));
  await expect.poll(() => spoolUsageOne(story.lagoonCode).remainingG, { timeout: GATE_MS }).toBe(800);
  const followed = spoolUsageOne(story.lagoonCode);
  expect(followed.remainingSource).toBe("ams");
  expect(followed.events).toHaveLength(before.events.length + 1);
  expect(followed.events.at(-1)).toMatchObject({ kind: "ams_sync", remainingG: 800, byPrinter: true, note: "Followed the AMS reading (80%)" });
  await expect(slot(page, 0, 2)).toContainText("800 g", { timeout: GATE_MS });
  await slot(page, 0, 2).click();
  await expect(slotSheet(page).getByTestId("remaining-source")).toContainText("AMS estimate");
  await page.keyboard.press("Escape");
  await expect(slotSheet(page)).toHaveCount(0);
  await expect(page.getByTestId(`printer-${P1S_SERIAL}`).getByText(/doesn't match the AMS/)).toHaveCount(0);
  await expect(page.getByTestId(`drift-${story.lagoonCode}`)).toHaveCount(0);

  // The history says it came from the printer.
  await page.goto(`/inventory/${story.lagoonCode}`);
  const history = page.getByRole("region", { name: "Usage history" });
  const row = history.getByRole("listitem").filter({ hasText: "Followed the AMS reading (80%)" });
  await expect(row).toContainText("AMS sync");
  await expect(row.getByTestId("usage-source")).toContainText("from the printer");

  // The owner weighs it: 950 g. Their figure wins from now on.
  await page.getByRole("region", { name: "Remaining and actions" }).getByRole("button", { name: "Weigh in" }).click();
  const weigh = page.getByRole("dialog", { name: `Weigh ${story.lagoonCode}` });
  await expect(weigh).toBeVisible();
  const empty = weigh.getByRole("textbox", { name: /^Empty spool weight/ });
  if ((await empty.inputValue()) === "") await empty.fill("250");
  const emptyG = Number(await empty.inputValue());
  await weigh.getByLabel("Scale reading").fill(String(950 + emptyG));
  await weigh.getByRole("button", { name: "Save weigh-in" }).click();
  await expect(weigh).toBeHidden();
  expect(spoolUsageOne(story.lagoonCode)).toMatchObject({ remainingG: 950, remainingSource: "weigh_in" });

  // The AMS then drops 15% (150 g) with nothing booked: a drift badge, never an overwrite.
  await openPrinters(page);
  const weighed = spoolUsageOne(story.lagoonCode);
  await printerSays(delta({ ams: { ams: [{ id: "0", tray: [lagoonTray(2, 65, RFID_LAGOON.tagUidOtherSide)] }] } }));
  await expect(page.getByTestId(`printer-${P1S_SERIAL}`).getByText(`${story.lagoonCode} doesn't match the AMS`)).toBeVisible({ timeout: GATE_MS });
  const drift = page.getByTestId(`drift-${story.lagoonCode}`);
  await expect(drift).toBeVisible();
  await expect(drift).toContainText("SPOOLROOM 950 g · AMS 800 g (65%)");
  await expect(drift).toContainText("Weighed or set by hand");
  await page.waitForTimeout(500);
  const unchanged = spoolUsageOne(story.lagoonCode);
  expect(unchanged.remainingG, "the AMS never overwrites a weigh-in by itself").toBe(950);
  expect(unchanged.events).toHaveLength(weighed.events.length);

  await drift.getByRole("button", { name: "Use AMS value (800 g)" }).click();
  await expect(drift).toHaveCount(0, { timeout: GATE_MS });
  const accepted = spoolUsageOne(story.lagoonCode);
  expect(accepted.remainingG).toBe(800);
  expect(accepted.events.at(-1)).toMatchObject({ kind: "ams_sync", remainingG: 800, byPrinter: null });
});

test("Settings > Printers Sync log: connection, full frames, deltas, tray changes; no tokens (phone)", async ({ browser }, testInfo) => {
  const page = await phonePage(browser);

  // The AMS screen at phone size, with the story's spools in their slots.
  await openPrinters(page);
  const panel = page.getByTestId(`printer-${P1S_SERIAL}`);
  await expect(panel.getByTestId("slot-0-1")).toContainText(story.greyCode);
  await snap(page, testInfo, "phone-ams-screen", panel);
  const tiles = await panel.locator('[data-testid^="slot-"]').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
  expect(Math.min(...tiles), "slot tiles are big enough to tap").toBeGreaterThanOrEqual(44);

  await openSyncSettings(page);
  await expect(page.getByTestId("sync-phase")).toHaveText("Connected");
  const diag = page.getByTestId(`sync-printer-${P1S_SERIAL}`);
  await expect(diag).toContainText("Full picture");
  await expect(diag).toContainText(/\d+ full · \d+ delta/);
  await expect(diag.getByRole("heading", { name: "Last tray changes" })).toBeVisible();
  await expect(diag).not.toContainText("None recorded yet.");
  // The silent P2S says so instead of guessing.
  await expect(page.getByTestId(`sync-printer-${P2S_SERIAL}`)).toContainText("Waiting for full status");
  // Timestamps and slots only: no token, tag UID or tray UUID on the page.
  const text = (await page.locator("main").textContent()) ?? "";
  expect(text).not.toContain(FAKE_TOKEN_PREFIX);
  expect(text).not.toContain(RFID_LAGOON.uuid);
  expect(text).not.toContain(RFID_LAGOON.tagUid);
  await snap(page, testInfo, "phone-settings-printers-sync-log", page.getByRole("heading", { name: "Sync log" }));
  await snap(page, testInfo, "phone-settings-printers-sync-log-p1s", diag);

  // The JSON backup carries inventory (with the print bookings), never the Bambu sign-in or access codes.
  const backup = await page.request.get("/api/backup");
  expect(backup.status()).toBe(200);
  const body = await backup.text();
  expect(body).toContain(story.lagoonCode);
  for (const secret of [FAKE_TOKEN_PREFIX, "token_ciphertext", "tokenCiphertext", FAKE_EMAIL, "E2EACC0"]) {
    expect(body, `backup contains "${secret}"`).not.toContain(secret);
  }
  await page.context().close();
});

test("everything so far published nothing; switched on, Refresh from printer publishes only pushall, rate-limited", async ({ page }) => {
  test.setTimeout(60_000);
  expect(await publishes(), "strict mode: zero publishes on the broker").toEqual([]);

  await openSyncSettings(page);
  const sw = page.getByTestId("status-request-switch");
  await sw.click();
  await expect(page.getByText(/Status requests are on/)).toBeVisible();
  await expect(sw).toHaveAttribute("aria-checked", "true");
  await page.reload();
  await expect(page.getByTestId("status-request-switch")).toHaveAttribute("aria-checked", "true");
  // Turning the switch on sends nothing by itself.
  await page.waitForTimeout(1_000);
  expect(await publishes()).toEqual([]);

  const refresh = page.getByRole("button", { name: "Refresh Workshop P1S from the printer" });
  await expect(refresh).toBeEnabled();
  await refresh.click();
  await expect(page.getByText(/Asked the printer for its full status/)).toBeVisible();
  await expect.poll(async () => (await publishes()).length).toBe(1);
  const publishedAt = Date.now();
  expect(await publishes()).toMatchObject([{ topic: `device/${P1S_SERIAL}/request`, payload: PUSHALL }]);

  // A second tap within the P1S's 10 minutes is refused by the rate limit: nothing more is sent.
  await refresh.click();
  await expect(page.getByText(/The printer was asked recently/)).toBeVisible();
  await page.waitForTimeout(1_000);
  expect(await publishes()).toHaveLength(1);

  // A reconnect asks each printer once (get_version + pushall), within the per-printer limit: the
  // P1S was just asked, so only the P2S is. Still nothing outside the allowlist.
  // (A broker drop within 5 s of a request would pause requests for 24 h: kick after that window.)
  await page.waitForTimeout(Math.max(0, publishedAt + 6_000 - Date.now()));
  const kickedAt = Date.now();
  await fakeBambu.kick();
  await waitForSubscribed(kickedAt);
  await expect.poll(async () => (await publishes()).length, { timeout: 10_000 }).toBe(3);
  const all = await publishes();
  expectOnlyAllowlisted(all);
  expect(all.filter((p) => p.topic === `device/${P1S_SERIAL}/request`)).toHaveLength(1);
  expect(all.filter((p) => p.topic === `device/${P2S_SERIAL}/request`).map((p) => p.payload)).toEqual([GET_VERSION, PUSHALL]);

  // Back to the default for the rest of the story.
  await openSyncSettings(page);
  await page.getByTestId("status-request-switch").click();
  await expect(page.getByText(/Status requests are off/)).toBeVisible();
  await expect(page.getByTestId("status-request-switch")).toHaveAttribute("aria-checked", "false");
});

test("a sign-in close to its end shows the 7-day expiry banner; Reconnect with a new code clears it", async ({ page }) => {
  test.setTimeout(60_000);
  const publishedBefore = (await publishes()).length;
  await fakeBambu.configure({ expiresInS: 3 * 24 * 60 * 60 });

  await openSyncSettings(page);
  await page.getByTestId("bambu-account").getByRole("button", { name: "Reconnect" }).click();
  await expect(page.getByTestId("bambu-connect").getByLabel("Bambu account email")).toHaveValue(FAKE_EMAIL);
  let since = Date.now();
  await sendCodeAndConnect(page, FAKE_EMAIL, FAKE_CODE);
  await expect(page.getByTestId("bambu-account")).toContainText(/\([23] days left\)/, { timeout: 15_000 });
  await waitForSubscribed(since);

  await openPrinters(page);
  await expect(page.getByText(/Bambu sign-in expires in [23] days/)).toBeVisible();
  await page.goto("/");
  await expect(page.getByText(/Bambu sign-in expires in [23] days/)).toBeVisible();

  // Reconnect with a fresh 90-day sign-in: the banner goes away.
  await fakeBambu.configure({ expiresInS: 90 * 24 * 60 * 60 });
  await openSyncSettings(page);
  await page.getByTestId("bambu-account").getByRole("button", { name: "Reconnect" }).click();
  since = Date.now();
  await sendCodeAndConnect(page, FAKE_EMAIL, FAKE_CODE);
  await expect(page.getByTestId("bambu-account")).toContainText(/\((89|90) days left\)/, { timeout: 15_000 });
  await waitForSubscribed(since);
  await openPrinters(page);
  await expect(page.getByText(/Bambu sign-in expires in/)).toHaveCount(0);
  // With the switch off, reconnecting published nothing.
  expect(await publishes()).toHaveLength(publishedBefore);
});

test("a refused token stops sync with a Reconnect banner and no retry storm; a new code fixes it", async ({ page }) => {
  test.setTimeout(90_000);
  await openPrinters(page);
  const before = (await fakeBambu.state()).connects.length;
  await fakeBambu.revokeTokens();
  await fakeBambu.kick();

  await expect(page.getByText("Reconnect your Bambu account")).toBeVisible({ timeout: 30_000 });
  const refused = (await fakeBambu.state()).connects.slice(before);
  expect(refused.filter((c) => !c.ok)).toMatchObject([{ returnCode: 5, token: "revoked" }]);
  // CONNACK 5 stops every attempt until the owner reconnects: still a single refused attempt later.
  await page.waitForTimeout(12_000);
  const later = (await fakeBambu.state()).connects.slice(before);
  expect(later.filter((c) => !c.ok), "no retry storm after CONNACK 5").toHaveLength(1);
  expect(later.filter((c) => c.ok)).toHaveLength(0);
  expect(syncAccount(FAKE_TOKEN_PREFIX)?.authState).toBe("rejected");

  await page.getByRole("link", { name: "Reconnect", exact: true }).first().click();
  await expect(page).toHaveURL(/\/settings\/printers/);
  const since = Date.now();
  await sendCodeAndConnect(page, FAKE_EMAIL, FAKE_CODE);
  await expect(page.getByTestId("bambu-account")).toBeVisible({ timeout: 15_000 });
  await waitForSubscribed(since);
  await openPrinters(page);
  await expect(page.getByText("Reconnect your Bambu account")).toHaveCount(0);
  expect(syncAccount(FAKE_TOKEN_PREFIX)?.authState).toBe("ok");
});

test("an account that answers with the authenticator step gets a plain message and nothing else is attempted", async ({ page }) => {
  const callsBefore = (await fakeBambu.state()).calls.length;
  await openSyncSettings(page);
  await page.getByTestId("bambu-account").getByRole("button", { name: "Reconnect" }).click();
  await sendCodeAndConnect(page, FAKE_TFA_EMAIL, FAKE_CODE);
  await expect(page.getByTestId("tfa-message")).toBeVisible();
  await expect(page.getByTestId("tfa-message")).toContainText("Bambu asked for the authenticator code");
  await expect(page.locator('input[type="password"]')).toHaveCount(0);

  const after = (await fakeBambu.state()).calls.slice(callsBefore).map((c) => `${c.method} ${c.path}`);
  expect(after).toEqual(["POST /v1/user-service/user/sendemail/code", "POST /v1/user-service/user/login"]);
  // The connected account is untouched.
  expect(syncAccount(FAKE_TOKEN_PREFIX)).toMatchObject({ email: FAKE_EMAIL, authState: "ok" });
  // The whole story: only allowlisted status requests ever reached the broker.
  expectOnlyAllowlisted(await publishes());
});

test("the P2S's first full frame (AMS 2 Pro) asks for setup and shows its unit and slots", async ({ page }) => {
  // Report and get_version reply adapted from ha-bambulab's MIT mock (see THIRD_PARTY_NOTICES.md),
  // shared with the unit tests. Its print is turned idle here so no print job starts.
  const fixture = JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, "src", "lib", "printer-sync", "__fixtures__", "p2s-full.json"), "utf8"),
  ) as { report: { print: Record<string, unknown> }; version: unknown };
  const report = { print: { ...fixture.report.print, gcode_state: "IDLE", mc_percent: 0, task_id: "0", subtask_id: "0", subtask_name: "" } };

  await openPrinters(page);
  await fakeBambu.report(P2S_SERIAL, fixture.version);
  const sent = await fakeBambu.report(P2S_SERIAL, report);
  const setup = page.getByTestId(`setup-${P2S_SERIAL}`);
  await expect(setup).toBeVisible({ timeout: GATE_MS });
  await expect(setup).toContainText("Set up Office P2S");
  await expect(setup).toContainText("AMS 2 Pro");
  await setup.getByRole("radio", { name: "Add it as a new printer" }).check();
  await setup.getByRole("button", { name: "Set up", exact: true }).click();
  await expect(setup).toBeHidden({ timeout: GATE_MS });

  const panel = page.getByTestId(`printer-${P2S_SERIAL}`);
  await expect(panel.getByTestId("ams-unit-0")).toContainText("AMS 2 Pro");
  await expect(panel.getByTestId("slot-0-3")).toContainText("PETG");
  await panel.getByTestId("slot-0-0").click();
  await expect(slotSheet(page)).toContainText("RFID");
  await page.keyboard.press("Escape");
  await expect(slotSheet(page)).toHaveCount(0);
  console.log(`[timing] P2S full frame -> slots shown after setup: ${Date.now() - sent} ms (incl. the setup tap)`);
  // Its RFID spools are asked about, never linked silently.
  await expect(questions(page, "claim").first()).toBeVisible();
});
