import { expect, test, type Locator, type Page } from "@playwright/test";
import { confirmSheet, learnSheet, openApp, wedgeScan } from "./support/app";
import {
  closeLabelSheet,
  expectBadge,
  labelField,
  labelReview,
  labelSheet,
  PHOTOS,
  takeLabelPhoto,
  setLabelAnswer,
} from "./support/label-photo";
import {
  barcodeInfo,
  counts,
  forgetCode,
  labelPhotoInfo,
  productInfo,
  resetLabelPhotos,
  seedLabelSpend,
  spoolInfo,
} from "./support/seed";

// Phase 4 (Label photo parsing), against the fake label reader: the e2e server answers every read
// from a canned, fictional JSON file (SPOOLROOM_LABEL_PARSE_FAKE, see e2e/support/label-photo.ts)
// and never calls Anthropic (there is no API key). The fake replaces only the Anthropic client, so
// the upload validation, the spend log, the monthly cap, field cleanup and catalog matching are
// the app's real code. Covered:
// 1. Add spools: Read a label -> fields with confidence badges + the Bambu fixture candidate ->
//    edit a field -> Use this -> Add spool. Nothing is saved before the owner confirms.
// 2. Unknown barcode -> learn sheet -> Read the label -> Use this -> barcode learned; next scan known.
// 3. Third-party label, no match -> "Search the catalog" -> "Not listed? Enter it yourself" ->
//    the learn sheet's product form, prefilled -> saved with the barcode. Add spools' "Enter it
//    yourself" goes to /catalog/new with the label's fields.
// 4. Over the monthly cap: the read is refused (logged at cost 0), the button is disabled with the
//    reason, Settings shows the spend.
// 5. Turned off in Settings: button disabled with the reason, the server refuses too.
// 6. Refusal, max_tokens and unreadable answers: a friendly message, nothing saved, the cost logged.
// Not covered here: "not configured" (no key and no fake) needs a second server; the unit tests in
// src/lib/label-photo/__tests__ cover it, and test 5 covers the disabled button the same way.

const MODEL = "claude-opus-5-5";
/** GS1 restricted-circulation EAN-13s (valid check digits) in no catalog fixture, only used here. */
const CODE_LEARN = "2005555000015";
const CODE_THIRD_PARTY = "2005555000022";

const EMBER = { name: "E2E Test Ember", hex: "#C8553D", code: "99002" } as const;
const LAGOON = { name: "E2E Test Lagoon", hex: "#2A6F97", code: "99001" } as const;
const THIRD = { brand: "E2E Label Works", line: "E2E Matte PLA", color: "E2E Test Fog", hex: "#9AA5B1" } as const;

/** "January 1": the first of next month, in UTC, as the app writes it. */
function resetDay(now = new Date()): string {
  const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", timeZone: "UTC" }).format(first);
}

/** The ordinary known-product confirm sheet (no catalog form inside). */
function knownSheet(page: Page): Locator {
  return confirmSheet(page).filter({ hasNot: page.getByTestId("scan-catalog-sheet") });
}

/**
 * "Use this" on a candidate. A catalog color goes through the catalog confirm step (Spool/Refill
 * and weight) first; the owner's own product is used at once. Which one depends on whether an earlier
 * spec (phase 3) already added the fixture color as a product, so both are accepted. Returns the
 * kind that was used.
 */
async function useCandidate(page: Page, candidate: Locator, expectWeight = "1000"): Promise<"catalog" | "product"> {
  await candidate.getByTestId("label-candidate-use").click();
  const confirm = page.getByTestId("label-review-confirm");
  // Either the confirm step shows (a catalog color), or the sheet closes at once (a product pick).
  const isConfirm = await confirm
    .waitFor({ state: "visible", timeout: 2_000 })
    .then(() => true)
    .catch(() => false);
  if (!isConfirm) return "product";
  await expect(confirm.getByRole("heading", { name: "Spool or refill?" })).toBeVisible();
  await expect(confirm.getByRole("radio", { name: "Spool" })).toBeChecked();
  await expect(confirm.getByLabel("Net weight")).toHaveValue(expectWeight);
  await confirm.getByRole("button", { name: "Use this color" }).click();
  return "catalog";
}

test.beforeAll(() => {
  // A clean month: no spend, label reading on, $50 cap (earlier runs against a reused server).
  resetLabelPhotos();
});

// ---------------------------------------------------------------------------
// 1. Add spools
// ---------------------------------------------------------------------------

test("Add spools: Read a label shows every field with its confidence and the Bambu candidate; Use this, then Add spool saves it", async ({
  page,
}) => {
  test.setTimeout(60_000);
  resetLabelPhotos();
  setLabelAnswer("bambu-ember");
  // The photo goes to SPOOLROOM only (POST /api/label-photo), never from the browser to Anthropic.
  const offHost: string[] = [];
  page.on("request", (r) => {
    const url = r.url();
    if (!url.startsWith("http://localhost:") && !url.startsWith("blob:") && !url.startsWith("data:")) offHost.push(url);
  });
  const uploads: { path: string; size: number }[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.headers()["content-type"]?.startsWith("multipart/form-data")) {
      uploads.push({ path: new URL(r.url()).pathname, size: r.postDataBuffer()?.length ?? 0 });
    }
  });
  await openApp(page, "/inventory/new");
  const form = page.getByRole("region", { name: "Product and quantity" });
  const before = counts();

  await takeLabelPhoto(page, form, PHOTOS.bambu);
  expect(offHost, "requests to other hosts").toEqual([]);
  // One multipart upload: the downscaled JPEG, far under the server's 4 MB limit.
  expect(uploads.map((u) => u.path)).toEqual(["/api/label-photo"]);
  for (const { size } of uploads) expect(size).toBeLessThan(4 * 1024 * 1024);
  const sheetEl = labelSheet(page);
  await expect(sheetEl).toHaveAccessibleName("Check the label");
  const review = labelReview(page);
  await expect(review).toBeVisible();
  await expect(review.getByRole("heading", { name: /^Read 8 of 10 fields\. (1 possible match|\d+ possible matches)\.$/ })).toBeVisible();
  await expect(review.getByTestId("label-review-cost")).toHaveText("This read cost about 1¢");
  await expect(review.getByRole("img", { name: "Your label photo" })).toBeVisible();

  // Every field, as read, with its badge. Blank = not printed (never filled from elsewhere).
  await expect(labelField(page, "brand")).toHaveValue("Bambu Lab");
  await expect(labelField(page, "line")).toHaveValue("PLA Basic");
  await expect(labelField(page, "material")).toHaveValue("PLA");
  await expect(labelField(page, "colorName")).toHaveValue(EMBER.name);
  await expect(labelField(page, "makerCode")).toHaveValue(EMBER.code);
  await expect(labelField(page, "hexOnLabel")).toHaveValue("");
  await expect(labelField(page, "netWeightG")).toHaveValue("1000");
  await expect(labelField(page, "diameterMm")).toHaveValue("1.75");
  await expect(labelField(page, "barcode")).toHaveValue("");
  for (const name of ["Brand", "Line", "Material", "Color name", "Color code", "Net weight", "Diameter"]) await expectBadge(page, name, "High");
  await expectBadge(page, "Spool or refill", "Check");
  await expectBadge(page, "Hex on the label", "Not found");
  await expectBadge(page, "Barcode digits", "Not found");
  // No hex printed: no swatch next to the hex field (a color is never taken from the photo).
  await expect(labelField(page, "hexOnLabel").locator("xpath=..").getByRole("img")).toHaveCount(0);

  // The best match: the fixture's Bambu color, by its 5-digit code.
  const candidates = review.getByTestId("label-candidate");
  const best = candidates.first();
  await expect(best).toContainText("Bambu Lab PLA Basic");
  await expect(best.getByRole("img", { name: `${EMBER.name}, ${EMBER.hex}` })).toBeVisible();
  // "Your product. " first when an earlier spec already added the color as the owner's product.
  await expect(best).toContainText(new RegExp(`Best match · (Your product\\. )?Color code ${EMBER.code} matches`));
  await expect(best.getByTestId("label-candidate-use")).toHaveAccessibleName(`Use Bambu Lab PLA Basic ${EMBER.name}`);

  // Every field is editable; an edit is marked as such.
  await labelField(page, "barcode").fill("2005555000039");
  await expectBadge(page, "Barcode digits", "Edited");
  await labelField(page, "barcode").fill("");
  await expectBadge(page, "Barcode digits", "Not found");

  // Nothing saved by reading: only the spend log row.
  expect(counts()).toEqual(before);
  const { calls } = labelPhotoInfo();
  expect(calls).toEqual([{ model: MODEL, inputTokens: 2000, outputTokens: 300, estCostCents: expect.closeTo(1.4, 5), outcome: "ok", errorCode: null }]);

  const kind = await useCandidate(page, best);
  await expect(sheetEl).toHaveCount(0);
  await expect(form.getByRole("img", { name: `${EMBER.name}, ${EMBER.hex}` })).toBeVisible();
  // Still no spool: only "Add spool" saves (a catalog color was added as a product on "Use this color").
  expect(counts().spools).toBe(before.spools);
  expect(counts().products).toBe(before.products + (kind === "catalog" ? 1 : 0));

  await page.getByRole("button", { name: "Add spool", exact: true }).click();
  await expect(page).toHaveURL(/\/inventory\/S-\d{4,}$/);
  const code = /S-\d{4,}/.exec(page.url())![0];
  expect(counts().spools).toBe(before.spools + 1);
  const product = productInfo(spoolInfo([code])[0].productId);
  expect(product).toMatchObject({ brandName: "Bambu Lab", line: "PLA Basic", colorName: EMBER.name, bambuColorCode: EMBER.code, storeHex: EMBER.hex });
});

test("a photo the browser can't open says so; nothing is sent", async ({ page }) => {
  resetLabelPhotos();
  await openApp(page, "/inventory/new");
  const form = page.getByRole("region", { name: "Product and quantity" });
  await form.getByTestId("label-photo-input").setInputFiles({ name: "label.jpg", mimeType: "image/jpeg", buffer: Buffer.from("not a photo") });
  const error = page.getByTestId("label-photo-error");
  await expect(error).toBeVisible();
  await expect(labelSheet(page)).toHaveAccessibleName("Couldn't open that photo");
  await expect(error).toContainText("Take the photo again, or choose a JPEG or PNG.");
  await expect(page.getByTestId("label-photo-retake")).toBeVisible();
  await closeLabelSheet(page);
  await expect(labelSheet(page)).toHaveCount(0);
  expect(labelPhotoInfo().calls).toEqual([]);
});

// ---------------------------------------------------------------------------
// 2. Unknown barcode -> learn sheet -> Read the label
// ---------------------------------------------------------------------------

test("an unknown barcode: the learn sheet's Read the label instead -> Use this learns the barcode; the next scan is known", async ({ page }) => {
  test.setTimeout(60_000);
  resetLabelPhotos();
  forgetCode(CODE_LEARN);
  setLabelAnswer("bambu-lagoon-learn");
  await openApp(page, "/");
  const before = counts();
  await wedgeScan(page, CODE_LEARN);

  const learn = learnSheet(page);
  await expect(learn).toBeVisible();
  await expect(learn).toHaveAccessibleName("New barcode");
  const section = learn.getByRole("region", { name: "Read the label" });
  await expect(section.getByTestId("label-photo-button")).toHaveText(/Read the label instead/);

  await takeLabelPhoto(page, section, PHOTOS.bambu);
  const review = labelReview(page);
  await expect(labelSheet(page)).toContainText("Pick the product and this barcode is saved for it.");
  // The digits on the label are the scanned code: no mismatch warning.
  await expect(labelField(page, "barcode")).toHaveValue(CODE_LEARN);
  await expectBadge(page, "Barcode digits", "High");
  await expect(review.getByRole("note")).toHaveCount(0);

  const best = review.getByTestId("label-candidate").first();
  await expect(best.getByRole("img", { name: `${LAGOON.name}, ${LAGOON.hex}` })).toBeVisible();
  await expect(best).toContainText(`Color code ${LAGOON.code} matches`);
  expect(barcodeInfo(CODE_LEARN)).toHaveLength(0);

  await useCandidate(page, best);
  // The barcode is learned and the ordinary confirm sheet shows the product.
  const known = knownSheet(page);
  await expect(known).toBeVisible();
  await expect(known).toContainText("Bambu Lab PLA Basic");
  await expect(known.getByRole("img", { name: `${LAGOON.name}, ${LAGOON.hex}` })).toBeVisible();
  const [barcode] = barcodeInfo(CODE_LEARN);
  expect(barcode).toBeDefined();
  expect(productInfo(barcode.productId)).toMatchObject({ brandName: "Bambu Lab", colorName: LAGOON.name, bambuColorCode: LAGOON.code });
  // Learning a barcode adds no spool.
  expect(counts().spools).toBe(before.spools);
  await known.getByRole("button", { name: "Close" }).click();
  await expect(known).toBeHidden();

  // The next scan of the box is known: no learn sheet, no photo.
  await wedgeScan(page, CODE_LEARN);
  await expect(knownSheet(page)).toBeVisible();
  await expect(learnSheet(page)).toHaveCount(0);
  await expect(knownSheet(page)).toContainText(LAGOON.name);
  expect(labelPhotoInfo().calls.map((c) => c.outcome)).toEqual(["ok"]);
});

test("a label showing other barcode digits than the scanned code gets a warning", async ({ page }) => {
  resetLabelPhotos();
  forgetCode(CODE_THIRD_PARTY);
  setLabelAnswer("bambu-lagoon-learn"); // its label says 2005555000015
  await openApp(page, "/");
  await wedgeScan(page, CODE_THIRD_PARTY);
  const learn = learnSheet(page);
  await expect(learn).toBeVisible();
  await takeLabelPhoto(page, learn.getByRole("region", { name: "Read the label" }), PHOTOS.bambu);
  const note = labelReview(page).getByRole("note");
  await expect(note).toHaveText(`The label shows barcode ${CODE_LEARN}, but you scanned ${CODE_THIRD_PARTY}. Check it's the same box.`);
  // Closing the review leaves the learn sheet open; nothing was learned.
  await closeLabelSheet(page);
  await expect(labelSheet(page)).toHaveCount(0);
  await expect(learn).toBeVisible();
  expect(barcodeInfo(CODE_THIRD_PARTY)).toHaveLength(0);
  await learn.getByRole("button", { name: "Close" }).click();
  await expect(learn).toHaveCount(0);
});

// ---------------------------------------------------------------------------
// 3. Third-party label, no match
// ---------------------------------------------------------------------------

test("a third-party label with no match: Search the catalog -> Not listed? -> the product form prefilled from the label -> saved with the barcode", async ({
  page,
}) => {
  test.setTimeout(60_000);
  resetLabelPhotos();
  forgetCode(CODE_THIRD_PARTY);
  setLabelAnswer("third-party");
  await openApp(page, "/");
  const before = counts();
  await wedgeScan(page, CODE_THIRD_PARTY);
  const learn = learnSheet(page);
  await expect(learn).toBeVisible();
  await takeLabelPhoto(page, learn.getByRole("region", { name: "Read the label" }), PHOTOS.thirdParty);

  const review = labelReview(page);
  await expect(review.getByRole("heading", { name: "Read 10 of 10 fields. No matches in your products or the catalog." })).toBeVisible();
  await expect(review.getByRole("heading", { name: "No match found" })).toBeVisible();
  await expect(review.getByTestId("label-candidate")).toHaveCount(0);
  await expect(labelField(page, "brand")).toHaveValue(THIRD.brand);
  await expect(labelField(page, "makerCode")).toHaveValue("ELW-204");
  // A hex printed on the label is kept (uppercased), shown with its swatch, hex and name.
  await expect(labelField(page, "hexOnLabel")).toHaveValue(THIRD.hex);
  await expect(review.getByRole("img", { name: `${THIRD.color}, ${THIRD.hex}` })).toBeVisible();
  await expect(labelField(page, "netWeightG")).toHaveValue("750");
  await expect(review.getByRole("radio", { name: "Refill" })).toBeChecked();
  await expectBadge(page, "Color code", "Check");
  await expectBadge(page, "Spool or refill", "High");
  await expect(review.getByRole("note")).toHaveCount(0);

  // The owner corrects the line before going on.
  await labelField(page, "line").fill("E2E Matte PLA+");
  await expectBadge(page, "Line", "Edited");

  await review.getByTestId("label-review-none").click();
  const search = page.getByTestId("label-review-search");
  await expect(search).toBeVisible();
  await search.getByRole("button", { name: "Not listed? Enter it yourself" }).click();
  await expect(labelSheet(page)).toHaveCount(0);

  // The learn sheet's product form, filled from the label (as edited).
  await expect(learn.locator('input[name="brandName"]')).toHaveValue(THIRD.brand);
  await expect(learn.locator('input[name="line"]')).toHaveValue("E2E Matte PLA+");
  await expect(learn.locator('input[name="material"]')).toHaveValue("PLA");
  await expect(learn.locator('input[name="colorName"]')).toHaveValue(THIRD.color);
  await expect(learn.locator('input[name="storeHex"]')).toHaveValue(THIRD.hex);
  await expect(learn.locator('input[name="netWeightG"]')).toHaveValue("750");
  // The label said refill, so the product is saved as one.
  await expect(learn.getByRole("radio", { name: "Refill" })).toBeChecked();
  expect(counts()).toEqual(before);

  // Don't teach a brand prefix for the shared test code range.
  const prefix = learn.getByTestId("scan-learn-prefix");
  if (await prefix.count()) await prefix.uncheck();
  const primary = page.getByTestId("scan-learn-primary");
  await expect(primary).toHaveText("Add product and save barcode");
  await primary.click();

  const known = knownSheet(page);
  await expect(known).toBeVisible();
  await expect(known).toContainText(THIRD.brand);
  await expect(known.getByRole("img", { name: `${THIRD.color}, ${THIRD.hex}` })).toBeVisible();
  const [barcode] = barcodeInfo(CODE_THIRD_PARTY);
  expect(productInfo(barcode.productId)).toMatchObject({
    brandName: THIRD.brand,
    line: "E2E Matte PLA+",
    material: "PLA",
    colorName: THIRD.color,
    storeHex: THIRD.hex,
    bambuColorCode: null,
    format: "refill",
    netWeightG: 750,
  });
  expect(counts().spools).toBe(before.spools);
  await known.getByRole("button", { name: "Close" }).click();
});

test("Add spools: Enter it yourself opens the new product form with the label's fields", async ({ page }) => {
  resetLabelPhotos();
  setLabelAnswer("third-party");
  await openApp(page, "/inventory/new");
  const form = page.getByRole("region", { name: "Product and quantity" });
  await takeLabelPhoto(page, form, PHOTOS.thirdParty);
  await labelReview(page).getByTestId("label-review-manual").click();
  await expect(page).toHaveURL(/\/catalog\/new\?/);
  const url = new URL(page.url());
  expect(Object.fromEntries(url.searchParams)).toEqual({
    brandName: THIRD.brand,
    line: THIRD.line,
    material: "PLA",
    colorName: THIRD.color,
    storeHex: THIRD.hex,
    netWeightG: "750",
    diameterMm: "1.75",
    format: "refill",
    returnTo: "/inventory/new",
  });
  await expect(page.getByRole("heading", { level: 1, name: "New product" })).toBeVisible();
  // The brand exists by now (the learn-sheet spec above created it), so it is matched by name.
  await expect(page.getByRole("combobox", { name: /^Brand/ })).toHaveValue(THIRD.brand);
  await expect(page.getByRole("combobox", { name: /^Material/ })).toHaveValue("PLA");
  await expect(page.getByRole("textbox", { name: /^Line/ })).toHaveValue(THIRD.line);
  // Everything the owner confirmed in the review carries over: color, printed hex, weight and refill.
  await expect(page.getByRole("textbox", { name: /^Color name/ })).toHaveValue(THIRD.color);
  await expect(page.getByRole("textbox", { name: /^Color hex/ })).toHaveValue(THIRD.hex);
  await expect(page.getByRole("textbox", { name: /^Net weight/ })).toHaveValue("750");
  await expect(page.getByRole("radio", { name: "Refill" })).toBeChecked();
});

// ---------------------------------------------------------------------------
// Receive a delivery
// ---------------------------------------------------------------------------

test("receive: Read a label adds the confirmed product as a line; nothing is saved until Save", async ({ page }) => {
  test.setTimeout(60_000);
  resetLabelPhotos();
  setLabelAnswer("bambu-ember");
  await openApp(page, "/receive");
  const before = counts();
  const receive = page.getByRole("form", { name: "Receive a delivery" });
  await takeLabelPhoto(page, page, PHOTOS.bambu);
  await useCandidate(page, labelReview(page).getByTestId("label-candidate").first());
  await expect(labelSheet(page)).toHaveCount(0);
  await expect(receive.getByRole("img", { name: `${EMBER.name}, ${EMBER.hex}` }).first()).toBeVisible();
  await expect(receive.getByRole("button", { name: /^Save \d+ spools?$/ })).toBeVisible();
  expect(counts().spools).toBe(before.spools);
});

test("receive: an unknown code's line is resolved from its box label and keeps the scanned code", async ({ page }) => {
  test.setTimeout(60_000);
  resetLabelPhotos();
  forgetCode(CODE_LEARN);
  setLabelAnswer("bambu-ember");
  await openApp(page, "/receive");
  const before = counts();
  const receive = page.getByRole("form", { name: "Receive a delivery" });
  await wedgeScan(page, CODE_LEARN);
  const line = receive.locator("li[data-line-key]").first();
  await expect(line).toContainText("Needs a product");

  // The line's own "Read the label": the confirmed product fills this line, no second line.
  await takeLabelPhoto(page, line, PHOTOS.bambu);
  await useCandidate(page, labelReview(page).getByTestId("label-candidate").first());
  await expect(labelSheet(page)).toHaveCount(0);
  await expect(receive.locator("li[data-line-key]")).toHaveCount(1);
  await expect(line).toContainText(EMBER.name);
  await expect(line).toContainText(CODE_LEARN);
  await expect(line).toContainText("New code, saved with this product");
  await expect(page.getByText(/needs? a product/)).toHaveCount(0);
  expect(counts().spools).toBe(before.spools);
});

// ---------------------------------------------------------------------------
// 4. The monthly cap
// ---------------------------------------------------------------------------

test.describe("monthly cap and on/off", () => {
  test.afterEach(() => resetLabelPhotos());

  test("over the cap: the read is refused and logged at no cost, the button is disabled with the reason, Settings shows the spend", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    resetLabelPhotos();
    setLabelAnswer("bambu-ember");
    const day = resetDay();

    // Settings: a $1 cap (the lowest). Nothing spent yet, so one more read still fits.
    await openApp(page, "/settings");
    const region = page.getByRole("region", { name: "Label photos", exact: true });
    await expect(region.getByTestId("label-photo-headline")).toHaveText("On. Take a photo of a box or spool label to read it.");
    await region.getByTestId("label-photo-cap").fill("1");
    await region.getByTestId("label-photo-settings").getByRole("button", { name: "Save" }).click();
    await expect(region.getByText("Label photo settings saved")).toBeVisible();
    expect(labelPhotoInfo()).toMatchObject({ enabled: true, capCents: 100 });
    await expect(region.getByTestId("label-photo-spend")).toHaveText("$0.00 of $1.00 this month");

    // Add spools opens with label reading available...
    await openApp(page, "/inventory/new");
    const form = page.getByRole("region", { name: "Product and quantity" });
    const button = form.getByTestId("label-photo-button");
    await expect(button).toBeEnabled();
    // ...then 80¢ of reads land (another tab, say). 80¢ + one worst-case read (~26¢) > $1.
    seedLabelSpend(80);
    const before = counts();

    await form.getByTestId("label-photo-input").setInputFiles(PHOTOS.bambu);
    const error = page.getByTestId("label-photo-error");
    await expect(error).toBeVisible({ timeout: 15_000 });
    await expect(labelSheet(page)).toHaveAccessibleName("Monthly limit reached");
    await expect(error).toContainText(`Monthly limit reached — label reading is off until ${day}.`);
    // No retry and no new photo: only the way to Settings.
    await expect(page.getByTestId("label-photo-retry")).toHaveCount(0);
    await expect(page.getByTestId("label-photo-retake")).toHaveCount(0);
    await expect(labelSheet(page).getByRole("link", { name: "Open Settings" })).toHaveAttribute("href", "/settings#settings-label-photos");
    await closeLabelSheet(page);
    await expect(labelSheet(page)).toHaveCount(0);

    // The button now says why it's off, with the way to Settings.
    await expect(button).toBeDisabled();
    const reason = form.getByTestId("label-photo-reason");
    await expect(reason).toContainText(`Monthly limit reached. Back on ${day}.`);
    await expect(reason.getByRole("link", { name: "Settings" })).toHaveAttribute("href", "/settings#settings-label-photos");
    await expect(button).toHaveAccessibleDescription(`Monthly limit reached. Back on ${day}. Settings`);

    // The server refuses on its own too (a stale page, or a forced upload).
    await form.getByTestId("label-photo-input").setInputFiles(PHOTOS.bambu);
    await expect(page.getByTestId("label-photo-error")).toContainText("Monthly limit reached");
    await closeLabelSheet(page);

    // Two refusals logged at cost 0; Claude was never asked; nothing saved.
    const { calls } = labelPhotoInfo();
    expect(calls.map((c) => [c.outcome, c.estCostCents])).toEqual([
      ["ok", 80],
      ["over_cap", 0],
      ["over_cap", 0],
    ]);
    expect(counts()).toEqual(before);

    // Settings: the spend against the cap, Paused, the reset day.
    await openApp(page, "/settings");
    await expect(region.getByTestId("label-photo-headline")).toHaveText(`Monthly limit reached. Label reading is off until ${day}.`);
    await expect(region.getByTestId("label-photo-spend")).toHaveText("$0.80 of $1.00 this month");
    await expect(region.getByRole("meter", { name: "Spent this month" })).toHaveAttribute("aria-valuenow", "80");
    await expect(region).toContainText(`1 read · resets ${day}`);
    await expect(region).toContainText("Paused");

    // Raising the cap turns it back on at once.
    await region.getByTestId("label-photo-cap").fill("50");
    await region.getByTestId("label-photo-settings").getByRole("button", { name: "Save" }).click();
    await expect(region.getByTestId("label-photo-headline")).toHaveText("On. Take a photo of a box or spool label to read it.");
    await expect(region.getByTestId("label-photo-spend")).toHaveText("$0.80 of $50.00 this month");
  });

  test("the cap field only takes $1 to $500", async ({ page }) => {
    resetLabelPhotos();
    await openApp(page, "/settings");
    const region = page.getByRole("region", { name: "Label photos", exact: true });
    await region.getByTestId("label-photo-cap").fill("0.5");
    await region.getByTestId("label-photo-settings").getByRole("button", { name: "Save" }).click();
    await expect(region.getByText("The monthly limit must be between $1 and $500.").first()).toBeVisible();
    await expect(region.getByTestId("label-photo-cap")).toHaveAccessibleDescription(/The monthly limit must be between \$1 and \$500\./);
    expect(labelPhotoInfo().capCents).toBe(5000);
  });

  // -------------------------------------------------------------------------
  // 5. Turned off
  // -------------------------------------------------------------------------

  test("turned off in Settings: the photo buttons are disabled with the reason, and the server refuses a read", async ({ page }) => {
    test.setTimeout(60_000);
    resetLabelPhotos();
    await openApp(page, "/settings");
    const region = page.getByRole("region", { name: "Label photos", exact: true });
    await expect(region).toContainText("Configured");
    await region.getByTestId("label-photo-enabled").uncheck();
    await region.getByTestId("label-photo-settings").getByRole("button", { name: "Save" }).click();
    await expect(region.getByText("Label photo settings saved")).toBeVisible();
    await expect(region.getByTestId("label-photo-headline")).toHaveText("Off. The photo buttons stay visible but can't be used.");
    await expect(region.getByTestId("label-photo-enabled")).not.toBeChecked();
    expect(labelPhotoInfo().enabled).toBe(false);

    for (const path of ["/inventory/new", "/receive"]) {
      await openApp(page, path);
      const photo = page.getByTestId("label-photo").first();
      await expect(photo.getByTestId("label-photo-button")).toBeDisabled();
      await expect(photo.getByTestId("label-photo-library")).toBeDisabled();
      await expect(photo.getByTestId("label-photo-reason")).toContainText("Label reading is turned off.");
    }

    // The learn sheet's button too.
    forgetCode(CODE_THIRD_PARTY);
    await openApp(page, "/");
    await wedgeScan(page, CODE_THIRD_PARTY);
    await expect(learnSheet(page).getByTestId("label-photo-button")).toBeDisabled();
    await page.keyboard.press("Escape");

    // A forced upload is refused by the server, before any call.
    await openApp(page, "/inventory/new");
    await page.getByTestId("label-photo-input").first().setInputFiles(PHOTOS.bambu);
    await expect(page.getByTestId("label-photo-error")).toContainText("Label reading is turned off in Settings.");
    await expect(labelSheet(page)).toHaveAccessibleName("Label reading is off");
    await labelSheet(page).getByRole("link", { name: "Open Settings" }).click();
    await expect(page).toHaveURL(/\/settings#settings-label-photos$/);
    expect(labelPhotoInfo().calls).toEqual([]);

    // Back on.
    const settings = page.getByRole("region", { name: "Label photos", exact: true });
    await settings.getByTestId("label-photo-enabled").check();
    await settings.getByTestId("label-photo-settings").getByRole("button", { name: "Save" }).click();
    await expect(settings.getByTestId("label-photo-headline")).toHaveText("On. Take a photo of a box or spool label to read it.");
    expect(labelPhotoInfo().enabled).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 6. Refused or unreadable
// ---------------------------------------------------------------------------

test("a refused, cut-off or unreadable read shows a friendly message and saves nothing; its cost is still counted", async ({ page }) => {
  test.setTimeout(90_000);
  resetLabelPhotos();
  await openApp(page, "/inventory/new");
  const form = page.getByRole("region", { name: "Product and quantity" });
  const before = counts();

  const cases = [
    { answer: "refusal", title: "Couldn't read this label", message: "Couldn't read this label. Try another photo, closer and straight on." },
    { answer: "max-tokens", title: "Couldn't read this label", message: "Couldn't finish reading this label. Try again, or a photo of just the label." },
    { answer: "unreadable", title: "Couldn't read this label", message: "Couldn't read this label. Try another photo with the label filling the frame." },
  ] as const;
  for (const c of cases) {
    setLabelAnswer(c.answer);
    await takeLabelPhoto(page, form, PHOTOS.blurry);
    const error = page.getByTestId("label-photo-error");
    await expect(error, c.answer).toBeVisible();
    await expect(labelSheet(page)).toHaveAccessibleName(c.title);
    await expect(error.getByRole("alert")).toHaveText(c.message);
    await expect(page.getByTestId("label-photo-retake")).toBeVisible();
    await expect(labelReview(page)).toHaveCount(0);
    await closeLabelSheet(page);
    await expect(labelSheet(page)).toHaveCount(0);
  }
  expect(counts()).toEqual(before);
  await expect(form.getByRole("img")).toHaveCount(0);

  const { calls } = labelPhotoInfo();
  expect(calls.map((c) => [c.outcome, c.errorCode])).toEqual([
    ["refusal", "refusal"],
    ["max_tokens", "max_tokens"],
    ["error", "unreadable"],
  ]);
  // Every billed call is logged with its estimated cost, failures included.
  expect(calls[0].estCostCents).toBeCloseTo(1900 * 0.0004 + 40 * 0.002, 5);
  expect(calls[1].estCostCents).toBeCloseTo(1900 * 0.0004 + 4096 * 0.002, 5);
  expect(calls[2].estCostCents).toBeCloseTo(1.4, 5);

  // "Take another photo" from the error sheet reads again.
  setLabelAnswer("refusal");
  await takeLabelPhoto(page, form, PHOTOS.blurry);
  setLabelAnswer("bambu-ember");
  await labelSheet(page).locator('input[type="file"][capture]').setInputFiles(PHOTOS.bambu);
  await expect(labelReview(page)).toBeVisible({ timeout: 15_000 });
  await closeLabelSheet(page);
  await expect(labelSheet(page)).toHaveCount(0);
  expect(counts()).toEqual(before);

  // Settings names the last failure.
  setLabelAnswer("unreadable");
  await takeLabelPhoto(page, form, PHOTOS.blurry);
  await closeLabelSheet(page);
  await openApp(page, "/settings");
  await expect(page.getByTestId("label-photo-last-error")).toHaveText("Last read failed: The last answer couldn't be read as a label.");
  await expect(page.getByTestId("label-photo-spend")).toContainText("of $50.00 this month");
  setLabelAnswer("bambu-ember");
});

// Keep the spend log tidy for whatever runs next against this server.
test.afterAll(() => {
  resetLabelPhotos();
  setLabelAnswer("bambu-ember");
});
