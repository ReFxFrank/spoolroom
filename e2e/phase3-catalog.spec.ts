import { expect, test, type Locator, type Page } from "@playwright/test";
import { camTag } from "./clips.mjs";
import { E2E_CATALOG } from "./fixtures/catalog/codes";
import {
  confirmSheet,
  learnSheet,
  openApp,
  recordTiming,
  savedNotice,
  scanEntry,
  scannerOverlay,
  sheet,
  UserActions,
  wedgeScan,
} from "./support/app";
import {
  barcodeInfo,
  brandInfo,
  catalogStatus,
  dropBrandPrefixes,
  forgetCode,
  productInfo,
  spoolInfo,
} from "./support/seed";

// Phase 3 gate (Catalogs), against the fictional catalog fixtures the e2e server imports at start
// (e2e/fixtures/catalog, see e2e/catalog.setup.ts):
// - a box whose barcode the catalog knows becomes a saved spool in 2 taps (Scan, Add), with the
//   color and where it came from shown first; the next scan of it is a normal known box;
// - unknown packaging asks Spool/Refill once (the choice is saved with the barcode), a code listed
//   for both a spool and a refill asks every time, a barcode shared by rebadged products asks which one;
// - an unknown code opens the cascade picker (brand -> line -> color), the brand preselected from
//   Bambu Lab's GTIN blocks or a prefix the owner taught it;
// - typeahead finds a Bambu PLA Basic color by name or 5-digit code in under 200 ms;
// - Add spools can start from the catalog; Settings > Catalogs lists the three sources.

const C = E2E_CATALOG;
/** A second code under the 7-digit prefix spec 5 teaches (valid check digit, in no fixture). */
const SAME_PREFIX_UNKNOWN = "2009876000013";
const SPOOL_WORKS = C.spoolmanOnly[1].brand; // "E2E Spool Works", a SpoolmanDB-only brand
const SEARCH_PLACEHOLDER = "Color, line, 5-digit code or hex";

function codesIn(text: string): string[] {
  return [...text.matchAll(/S-\d{4,}/g)].map((m) => m[0]);
}

/** The catalog confirm sheet (its form carries data-testid="scan-catalog-sheet"). */
function catalogSheet(page: Page): Locator {
  return page.getByRole("dialog").filter({ has: page.getByTestId("scan-catalog-sheet") });
}

/** The ordinary known-product confirm sheet (no catalog form inside). */
function knownSheet(page: Page): Locator {
  return confirmSheet(page).filter({ hasNot: page.getByTestId("scan-catalog-sheet") });
}

/** The saved spool's code from the notice, after waiting for it. */
async function savedCodes(page: Page): Promise<string[]> {
  const notice = savedNotice(page);
  await expect(notice).toContainText(/Added (S-\d{4}|\d+ spools)/);
  return codesIn((await notice.textContent()) ?? "");
}

async function dismissNotice(page: Page): Promise<void> {
  const dismiss = savedNotice(page).getByRole("button", { name: "Dismiss" });
  if (await dismiss.isVisible()) await dismiss.click();
}

// ---------------------------------------------------------------------------
// 1. A catalog GTIN with a known format: Scan, Add
// ---------------------------------------------------------------------------

test.describe("catalog GTIN, packaging known", () => {
  test("wedge: the confirm sheet shows the catalog color and its source; Add saves the spool; the next scan is known", async ({
    page,
  }, testInfo) => {
    forgetCode(C.gtinKnownSpool);
    await openApp(page, "/");

    const user = new UserActions();
    const t0 = Date.now();
    user.log.push("Scan (wedge)");
    await wedgeScan(page, C.gtinKnownSpool);

    const sheetEl = catalogSheet(page);
    await expect(sheetEl).toBeVisible();
    recordTiming(testInfo, "wedge scan -> catalog confirm sheet", Date.now() - t0);
    await expect(sheetEl).toHaveAccessibleName("Add to inventory");
    await expect(sheetEl).toContainText(C.gtinKnownSpool);

    // The color: brand + line, swatch with name and hex, weight; where it came from.
    const card = sheetEl.getByTestId("scan-catalog-candidate");
    await expect(card).toHaveCount(1);
    await expect(card).toContainText(`${C.brand} ${C.lines.silk}`);
    await expect(card.getByRole("img", { name: "E2E Test Coral, #F28482" })).toBeVisible();
    await expect(card).toContainText("1 kg");
    await expect(sheetEl.getByTestId("scan-catalog-provenance")).toContainText(
      "From Open Filament Database — check it matches the box.",
    );
    // Packaging is known from the GTIN: no Spool/Refill switch, no extra tap.
    await expect(sheetEl.getByRole("radiogroup", { name: "Packaging" })).toHaveCount(0);
    await expect(sheetEl.getByRole("spinbutton")).toHaveValue("1");

    const primary = page.getByTestId("scan-confirm-primary");
    await expect(primary).toHaveText("Add spool");
    await user.tap(primary, "Add spool");
    const [code] = await savedCodes(page);
    const toSaved = Date.now() - t0;
    recordTiming(testInfo, "wedge scan -> spool saved (catalog GTIN)", toSaved);
    expect(user.log).toEqual(["Scan (wedge)", "Add spool"]);
    expect(user.count).toBeLessThanOrEqual(2);
    expect(toSaved, "catalog barcode -> saved spool under 10 s").toBeLessThan(10_000);

    // One transaction made the product, the confirmed barcode and the spool.
    const [spool] = spoolInfo([code]);
    expect(spool).toMatchObject({ code, status: "sealed" });
    const product = productInfo(spool.productId);
    expect(product).toMatchObject({
      brandName: C.brand,
      line: C.lines.silk,
      colorName: "E2E Test Coral",
      storeHex: "#F28482",
      amsHex: null,
      bambuColorCode: null,
      format: "spool",
      netWeightG: 1000,
      dataSource: "open_filament_db",
    });
    expect(product?.sourceRef).toMatch(/\|spool\|1000$/);
    const [barcode] = barcodeInfo(C.gtinKnownSpool);
    expect(barcode).toMatchObject({ code: C.gtinKnownSpool, productId: spool.productId, source: "seeded" });
    expect(barcode.verifiedAt, "Robin's Add confirmed the barcode").not.toBeNull();

    // The same box again: the owner's own barcode now, the ordinary confirm sheet.
    await dismissNotice(page);
    const t1 = Date.now();
    await wedgeScan(page, C.gtinKnownSpool);
    const known = knownSheet(page);
    await expect(known).toBeVisible();
    recordTiming(testInfo, "second wedge scan -> known confirm sheet", Date.now() - t1);
    await expect(catalogSheet(page)).toHaveCount(0);
    await expect(known).toContainText(C.brand);
    await expect(known.getByRole("img", { name: "E2E Test Coral, #F28482" })).toBeVisible();
    await known.getByRole("button", { name: "Close" }).click();
    await expect(known).toBeHidden();
  });

  test(
    "camera: Scan, Add — the catalog box is a saved spool in 2 taps, and scanning it again is known",
    { tag: camTag("known-ean13") },
    async ({ page }, testInfo) => {
      test.setTimeout(60_000);
      // Clip known-ean13 shows 2009876543213, the fixture's known-format spool GTIN.
      forgetCode(C.gtinKnownSpool);
      await openApp(page, "/");

      const user = new UserActions();
      const t0 = Date.now();
      await user.tap(scanEntry(page), "Scan");
      await expect(scannerOverlay(page)).toBeVisible();
      const sheetEl = catalogSheet(page);
      await expect(sheetEl).toBeVisible({ timeout: 10_000 });
      recordTiming(testInfo, "Scan tap -> catalog confirm sheet (camera)", Date.now() - t0);
      await expect(sheetEl.getByTestId("scan-catalog-candidate").getByRole("img", { name: "E2E Test Coral, #F28482" })).toBeVisible();
      await expect(sheetEl.getByTestId("scan-catalog-provenance")).toContainText("From Open Filament Database");

      await user.tap(page.getByTestId("scan-confirm-primary"), "Add spool");
      const [code] = await savedCodes(page);
      const toSaved = Date.now() - t0;
      recordTiming(testInfo, "Scan tap -> spool saved (catalog GTIN, camera)", toSaved);
      expect(user.log).toEqual(["Scan", "Add spool"]);
      expect(toSaved).toBeLessThan(10_000);
      await expect(scannerOverlay(page)).toBeHidden();
      expect(barcodeInfo(C.gtinKnownSpool)[0]).toMatchObject({ source: "seeded", productId: spoolInfo([code])[0].productId });

      await dismissNotice(page);
      const t1 = Date.now();
      await scanEntry(page).click();
      const known = knownSheet(page);
      await expect(known).toBeVisible({ timeout: 10_000 });
      recordTiming(testInfo, "second camera scan -> known confirm sheet", Date.now() - t1);
      await expect(catalogSheet(page)).toHaveCount(0);
      await expect(known).toContainText(C.brand);
      await known.getByRole("button", { name: "Close" }).click();
    },
  );

  test("a Bambu Lab GTIN from the Open Filament Database shows Bambu's own color name, hex and code", async ({ page }) => {
    forgetCode(C.gtinBambuJoined);
    await openApp(page, "/");
    await wedgeScan(page, C.gtinBambuJoined);
    const sheetEl = catalogSheet(page);
    await expect(sheetEl).toBeVisible();
    const card = sheetEl.getByTestId("scan-catalog-candidate");
    await expect(card).toContainText("Bambu Lab PLA Basic");
    await expect(card.getByRole("img", { name: "E2E Test Lagoon, #2A6F97" })).toBeVisible();
    await expect(card).toContainText("Code 99001");
    await expect(sheetEl.getByTestId("scan-catalog-provenance")).toContainText(
      "From Open Filament Database (color from Bambu Lab's color table) — check it matches the box.",
    );
    await page.getByTestId("scan-confirm-primary").click();
    const [code] = await savedCodes(page);
    const product = productInfo(spoolInfo([code])[0].productId);
    expect(product).toMatchObject({
      brandName: "Bambu Lab",
      line: "PLA Basic",
      colorName: "E2E Test Lagoon",
      storeHex: "#2A6F97",
      amsHex: null,
      bambuColorCode: "99001",
      dataSource: "bambu_seed",
    });
    // Making or finding the Bambu Lab brand adds Bambu's GTIN blocks to its prefixes.
    expect(brandInfo("Bambu Lab")?.barcodePrefixes).toEqual(expect.arrayContaining(["697533703"]));
  });
});

// ---------------------------------------------------------------------------
// 2. Packaging unknown: Spool / Refill, then Add
// ---------------------------------------------------------------------------

test("a catalog GTIN with unknown packaging shows Spool/Refill once; the packaging chosen is saved with the barcode, so the next scan is known", async ({
  page,
}, testInfo) => {
  forgetCode(C.gtinNullFormat);
  await openApp(page, "/");
  await wedgeScan(page, C.gtinNullFormat);

  const sheetEl = catalogSheet(page);
  await expect(sheetEl).toBeVisible();
  await expect(sheetEl.getByRole("img", { name: /^E2E Test Indigo, #/ })).toBeVisible();
  const packaging = sheetEl.getByRole("radiogroup", { name: "Packaging" });
  await expect(packaging).toBeVisible();
  await expect(packaging.getByRole("radio", { name: "Spool" })).toBeChecked();
  await expect(sheetEl).toContainText("Your choice is saved with it.");
  // Spool is preselected, so Add is ready at once: still Scan, Add for a spool.
  const primary = page.getByTestId("scan-confirm-primary");
  await expect(primary).toBeEnabled();
  await expect(primary).toHaveText("Add spool");

  await packaging.getByText("Refill", { exact: true }).click();
  await expect(packaging.getByRole("radio", { name: "Refill" })).toBeChecked();
  await primary.click();
  const [code] = await savedCodes(page);
  const product = productInfo(spoolInfo([code])[0].productId);
  expect(product).toMatchObject({ brandName: C.brand, colorName: "E2E Test Indigo", format: "refill", amsHex: null });
  expect(product?.sourceRef).toMatch(/\|refill\|\d+$/);
  // The GTIN doesn't say spool or refill, and the source doesn't list it for both: the owner's choice
  // is the truth, saved as a confirmed barcode of the refill product.
  const [barcode] = barcodeInfo(C.gtinNullFormat);
  expect(barcode).toMatchObject({ code: C.gtinNullFormat, productId: product!.id, source: "seeded" });
  expect(barcode.verifiedAt).not.toBeNull();

  // Next scan: a plain known box (no catalog sheet, no Spool/Refill question).
  await dismissNotice(page);
  const t1 = Date.now();
  await wedgeScan(page, C.gtinNullFormat);
  const known = knownSheet(page);
  await expect(known).toBeVisible();
  recordTiming(testInfo, "second wedge scan of an unknown-packaging GTIN -> known confirm sheet", Date.now() - t1);
  await expect(catalogSheet(page)).toHaveCount(0);
  await expect(known.getByRole("img", { name: /^E2E Test Indigo, #/ })).toBeVisible();
  await expect(known).toContainText("refill");

  // Wrong packaging after all (the same code on a spool box)? The known sheet has a way out: the
  // learn sheet on the same brand, which re-points the code to the product picked there.
  await known.getByTestId("scan-known-not-this").click();
  const learn = learnSheet(page);
  await expect(learn).toBeVisible();
  await expect(learn).toHaveAccessibleName("Which product is it?");
  await expect(learn).toContainText("Pick the right product and it's fixed for next time.");
  await expect(learn.getByTestId("scan-learn-picker").getByRole("heading", { name: `${C.brand}: pick a line` })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(learn).toHaveCount(0);
  // Leaving without a pick changes nothing.
  expect(barcodeInfo(C.gtinNullFormat)).toEqual([expect.objectContaining({ productId: product!.id })]);

  // The same code on a spool box: one tap reopens the catalog color with Spool selected. With "on
  // both boxes" unticked, Add moves the code to the spool product (Scan, switch, untick, Add).
  await wedgeScan(page, C.gtinNullFormat);
  const switchLink = knownSheet(page).getByTestId("scan-known-switch-packaging");
  await expect(switchLink).toHaveText("It's a spool, not a refill");
  await switchLink.click();
  await expect(sheetEl).toBeVisible();
  await expect(packaging.getByRole("radio", { name: "Spool" })).toBeChecked();
  await expect(page.getByTestId("scan-catalog-repoint")).toContainText(`This barcode was saved for ${C.brand}`);
  const both = page.getByTestId("scan-catalog-both-packagings");
  await expect(both).toBeChecked();
  await both.uncheck();
  await expect(primary).toHaveText("Add spool");
  await primary.click();
  const [spoolCode] = await savedCodes(page);
  const spoolProduct = productInfo(spoolInfo([spoolCode])[0].productId);
  expect(spoolProduct).toMatchObject({ brandName: C.brand, colorName: "E2E Test Indigo", format: "spool" });
  expect(barcodeInfo(C.gtinNullFormat)).toEqual([expect.objectContaining({ productId: spoolProduct!.id, source: "seeded" })]);

  // The next scan is known for the spool product, with the way back to Refill.
  await dismissNotice(page);
  await wedgeScan(page, C.gtinNullFormat);
  await expect(knownSheet(page).getByTestId("scan-known-switch-packaging")).toHaveText("It's a refill, not a spool");

  // On both boxes after all: switching with the box ticked (the default) releases the code, so
  // every later scan asks Spool or Refill.
  await knownSheet(page).getByTestId("scan-known-switch-packaging").click();
  await expect(packaging.getByRole("radio", { name: "Refill" })).toBeChecked();
  await expect(both).toBeChecked();
  await primary.click();
  await savedCodes(page);
  expect(barcodeInfo(C.gtinNullFormat)).toHaveLength(0);
  await dismissNotice(page);
  await wedgeScan(page, C.gtinNullFormat);
  await expect(sheetEl).toBeVisible();
  await expect(knownSheet(page)).toHaveCount(0);
  await expect(sheetEl).toContainText("You marked this barcode as on both spool and refill boxes, so Spoolroom asks every time.");
  // A repeat scan while the sheet is open isn't counted silently: the sheet asks instead.
  await wedgeScan(page, C.gtinNullFormat);
  await expect(page.getByTestId("scan-catalog-repeat-ask")).toBeVisible();
  await expect(primary).toHaveText("Add spool");
  await page.keyboard.press("Escape");
  await expect(sheetEl).toHaveCount(0);
});

test("a GTIN the catalog lists as both a spool and a refill is never saved: every scan asks, with 'In your catalog' per packaging", async ({
  page,
}) => {
  forgetCode(C.gtinFormatConflict);
  await openApp(page, "/");
  await wedgeScan(page, C.gtinFormatConflict);

  const sheetEl = catalogSheet(page);
  await expect(sheetEl).toBeVisible();
  await expect(sheetEl.getByRole("img", { name: /^E2E Test Plum, #/ })).toBeVisible();
  const packaging = sheetEl.getByRole("radiogroup", { name: "Packaging" });
  await expect(packaging).toBeVisible();
  await expect(sheetEl).toContainText("listed for both a spool and a refill");
  const provenance = page.getByTestId("scan-catalog-provenance");
  // A refill product from an earlier run (retries) preselects Refill; pick it either way.
  await packaging.getByText("Refill", { exact: true }).click();
  await expect(packaging.getByRole("radio", { name: "Refill" })).toBeChecked();
  await page.getByTestId("scan-confirm-primary").click();
  const [code] = await savedCodes(page);
  const product = productInfo(spoolInfo([code])[0].productId);
  expect(product).toMatchObject({ brandName: C.brand, colorName: "E2E Test Plum", format: "refill", amsHex: null });
  // Not pinned to the refill product: the same code is on the spool box too.
  expect(barcodeInfo(C.gtinFormatConflict)).toHaveLength(0);

  // Next scan: the same sheet, Refill preselected (the owner only has the refill) and marked as their;
  // switching to Spool drops the mark, since Add would create the spool product.
  await dismissNotice(page);
  await wedgeScan(page, C.gtinFormatConflict);
  await expect(sheetEl).toBeVisible();
  await expect(knownSheet(page)).toHaveCount(0);
  await expect(packaging.getByRole("radio", { name: "Refill" })).toBeChecked();
  await expect(provenance).toContainText("In your catalog");
  await packaging.getByText("Spool", { exact: true }).click();
  await expect(provenance).not.toContainText("In your catalog");
  await page.keyboard.press("Escape");
  await expect(sheetEl).toHaveCount(0);
});

// ---------------------------------------------------------------------------
// 3. One GTIN, two catalog colors (rebadged): choose, then Add
// ---------------------------------------------------------------------------

test("a GTIN shared by two catalog colors asks which one first, then Add saves the chosen one", async ({ page }) => {
  forgetCode(C.gtinTwoVariants);
  await openApp(page, "/");
  await wedgeScan(page, C.gtinTwoVariants);

  const sheetEl = catalogSheet(page);
  await expect(sheetEl).toBeVisible();
  await expect(sheetEl).toHaveAccessibleName("Which one is it?");
  await expect(sheetEl).toContainText("matches 2 catalog colors");
  const choices = sheetEl.getByTestId("scan-catalog-candidates");
  await expect(choices).toContainText("Pick the one on the box");
  const rows = sheetEl.getByTestId("scan-catalog-candidate");
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: "E2E Filaments" })).toHaveCount(1);
  await expect(rows.filter({ hasText: "E2E Rebadge Co" })).toHaveCount(1);
  for (const row of await rows.all()) await expect(row.getByRole("img", { name: /^E2E Test Pearl, #/ })).toBeVisible();

  const primary = page.getByTestId("scan-confirm-primary");
  await expect(primary).toBeDisabled();
  await expect(primary).toHaveText("Pick the color first");

  await rows.filter({ hasText: "E2E Rebadge Co" }).click();
  await expect(sheetEl).toHaveAccessibleName("Add to inventory");
  await expect(primary).toBeEnabled();
  await primary.click();
  const [code] = await savedCodes(page);
  const product = productInfo(spoolInfo([code])[0].productId);
  expect(product).toMatchObject({ brandName: "E2E Rebadge Co", colorName: "E2E Test Pearl" });
  expect(barcodeInfo(C.gtinTwoVariants)[0]).toMatchObject({ source: "seeded", productId: product?.id });
});

// ---------------------------------------------------------------------------
// 4. Unknown Bambu-prefixed GTIN: picker opens on Bambu Lab -> line -> color
// ---------------------------------------------------------------------------

test("the catalog sheet's 'Not this? Pick the product' opens the learn sheet on the match's brand", async ({ page }) => {
  forgetCode(C.gtinPetgSpool);
  await openApp(page, "/");
  await wedgeScan(page, C.gtinPetgSpool);
  const sheetEl = catalogSheet(page);
  await expect(sheetEl).toBeVisible();
  await sheetEl.getByTestId("scan-catalog-not-this").click();
  const learn = learnSheet(page);
  await expect(learn).toBeVisible();
  await expect(learn).toHaveAccessibleName("New barcode");
  await expect(learn.getByTestId("scan-learn-picker").getByRole("heading", { name: `${C.brand}: pick a line` })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(learn).toHaveCount(0);
  // Nothing was saved: the next scan is the catalog sheet again.
  expect(barcodeInfo(C.gtinPetgSpool)).toHaveLength(0);
});

test("an unknown Bambu-prefixed GTIN opens the picker on Bambu Lab; line -> color saves it; the next scan is instant", async ({
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  forgetCode(C.gtinBambuPrefixUnknown);
  await openApp(page, "/");
  await wedgeScan(page, C.gtinBambuPrefixUnknown);

  const learn = learnSheet(page);
  await expect(learn).toBeVisible();
  await expect(learn).toHaveAccessibleName("New barcode");
  await expect(learn).toContainText(C.gtinBambuPrefixUnknown);
  const picker = learn.getByTestId("scan-learn-picker");
  // Bambu Lab is preselected (Bambu's GTIN block): the picker opens on its lines.
  await expect(picker.getByRole("heading", { name: "Bambu Lab: pick a line" })).toBeVisible();
  await expect(learn.getByTestId("scan-learn-prefix")).toHaveCount(0);

  await picker.getByRole("list", { name: "Lines and materials" }).getByRole("button", { name: /^PLA Basic/ }).click();
  await expect(picker.getByRole("heading", { name: "Bambu Lab PLA Basic: pick a color" })).toBeVisible();
  const colors = picker.getByRole("list", { name: "Colors" });
  for (const b of C.bambu) {
    await expect(colors.getByRole("button", { name: new RegExp(`${b.name}, code ${b.code}, ${b.hex}`) })).toBeVisible();
  }
  await colors.getByRole("button", { name: /E2E Test Ember, code 99002/ }).click();

  // A catalog color asks Spool or Refill (Spool) and the weight (1000 g) first.
  await expect(picker.getByRole("heading", { name: "Spool or refill?" })).toBeVisible();
  await expect(picker.getByRole("radio", { name: "Spool" })).toBeChecked();
  await picker.getByRole("button", { name: "Use this color" }).click();

  // Bambu Lab never gets a learned prefix, so no review step: straight to the confirm sheet.
  const known = knownSheet(page);
  await expect(known).toBeVisible();
  await expect(known).toContainText("Bambu Lab PLA Basic");
  await expect(known.getByRole("img", { name: "E2E Test Ember, #C8553D" })).toBeVisible();
  await page.getByTestId("scan-confirm-primary").click();
  const [code] = await savedCodes(page);

  const product = productInfo(spoolInfo([code])[0].productId);
  expect(product).toMatchObject({
    brandName: "Bambu Lab",
    line: "PLA Basic",
    colorName: "E2E Test Ember",
    bambuColorCode: "99002",
    storeHex: "#C8553D",
    amsHex: null,
    dataSource: "bambu_seed",
  });
  const [barcode] = barcodeInfo(C.gtinBambuPrefixUnknown);
  expect(barcode).toMatchObject({ productId: product?.id });
  expect(["learned", "manual"]).toContain(barcode.source);

  await dismissNotice(page);
  const t0 = Date.now();
  await wedgeScan(page, C.gtinBambuPrefixUnknown);
  await expect(knownSheet(page)).toBeVisible();
  recordTiming(testInfo, "second scan of the learned Bambu code -> confirm sheet", Date.now() - t0);
  await expect(learnSheet(page)).toHaveCount(0);
  await expect(knownSheet(page)).toContainText("E2E Test Ember");
});

// ---------------------------------------------------------------------------
// 5. Unknown third-party GTIN: picker + prefix learning
// ---------------------------------------------------------------------------

test("an unknown third-party GTIN is learned from the picker with its 7-digit prefix; the next code like it opens on that brand", async ({
  page,
}) => {
  test.setTimeout(60_000);
  forgetCode(C.gtinUnknown);
  forgetCode(SAME_PREFIX_UNKNOWN);
  dropBrandPrefixes(SPOOL_WORKS, ["2009876"]);
  await openApp(page, "/");
  await wedgeScan(page, C.gtinUnknown);

  const learn = learnSheet(page);
  await expect(learn).toBeVisible();
  const picker = learn.getByTestId("scan-learn-picker");
  await expect(picker.getByRole("heading", { name: "Pick a brand" })).toBeVisible();

  await picker.getByRole("button", { name: new RegExp(`^${SPOOL_WORKS}`) }).click();
  await expect(picker.getByRole("heading", { name: `${SPOOL_WORKS}: pick a line` })).toBeVisible();
  await picker.getByRole("list", { name: "Lines and materials" }).getByRole("button").first().click();
  const rust = picker.getByRole("list", { name: "Colors" }).getByRole("button", { name: /E2E Test Rust, #B7410E/ });
  await expect(rust).toBeVisible();
  // SpoolmanDB colors are marked as community data.
  await expect(rust).toContainText("Community");
  await rust.click();
  await picker.getByRole("button", { name: "Use this color" }).click();

  // Review step: the prefix offer, ticked by default.
  const prefix = learn.getByTestId("scan-learn-prefix");
  await expect(prefix).toBeChecked();
  await expect(learn.getByText(`Codes starting with 2009876 are ${SPOOL_WORKS}`)).toBeVisible();
  const primary = page.getByTestId("scan-learn-primary");
  await expect(primary).toHaveText("Save barcode");
  await primary.click();

  const known = knownSheet(page);
  await expect(known).toBeVisible();
  await expect(known).toContainText(SPOOL_WORKS);
  await expect(known.getByRole("img", { name: "E2E Test Rust, #B7410E" })).toBeVisible();
  await known.getByRole("button", { name: "Close" }).click();
  await expect(known).toBeHidden();

  expect(brandInfo(SPOOL_WORKS)?.barcodePrefixes).toContain("2009876");
  const [barcode] = barcodeInfo(C.gtinUnknown);
  expect(productInfo(barcode.productId)).toMatchObject({ brandName: SPOOL_WORKS, colorName: "E2E Test Rust", dataSource: "spoolmandb" });

  // Another unknown box with the same first 7 digits: the picker opens on E2E Spool Works.
  await wedgeScan(page, SAME_PREFIX_UNKNOWN);
  await expect(learn).toBeVisible();
  await expect(learn).toContainText(SAME_PREFIX_UNKNOWN);
  await expect(learn.getByRole("heading", { name: `Looks like ${SPOOL_WORKS}` })).toBeVisible();
  await expect(learn.getByTestId("scan-learn-picker").getByRole("heading", { name: `${SPOOL_WORKS}: pick a line` })).toBeVisible();
  await learn.getByRole("button", { name: "Close" }).click();
  await expect(learn).toBeHidden();
});

// ---------------------------------------------------------------------------
// 6. Typeahead speed
// ---------------------------------------------------------------------------

/**
 * Types `query` into the open picker's search box in one go (like a paste) and measures, in the
 * page, how long until a "Matching colors" button whose accessible name matches `pattern` is in
 * the DOM. Starts from a cleared search. Also returns the server round trip of the search request.
 */
async function timeSearch(page: Page, query: string, pattern: RegExp): Promise<{ uiMs: number; serverMs: number | null }> {
  const input = page.getByPlaceholder(SEARCH_PLACEHOLDER);
  await input.fill("");
  await expect(page.getByRole("region", { name: "Search results" })).toHaveCount(0);

  const responsePromise = page
    .waitForResponse((r) => r.request().method() === "POST" && Boolean(r.request().headers()["next-action"]) && r.status() === 200, {
      timeout: 5_000,
    })
    .catch(() => null);
  const uiMs = await input.evaluate(
    (el, { query, source, flags }) =>
      new Promise<number>((resolve, reject) => {
        const re = new RegExp(source, flags);
        const found = () =>
          [...document.querySelectorAll('[aria-label="Matching colors"] button')].some((b) => re.test(b.getAttribute("aria-label") ?? ""));
        const input = el as HTMLInputElement;
        const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
        const t0 = performance.now();
        const observer = new MutationObserver(() => {
          if (!found()) return;
          observer.disconnect();
          clearTimeout(timer);
          resolve(performance.now() - t0);
        });
        const timer = setTimeout(() => {
          observer.disconnect();
          reject(new Error(`no result for "${query}" within 5 s`));
        }, 5_000);
        observer.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
        setValue.call(input, query);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }),
    { query, source: pattern.source, flags: pattern.flags },
  );
  const response = await responsePromise;
  if (response) await response.finished();
  const timing = response?.request().timing();
  const serverMs = timing && timing.responseEnd > 0 ? timing.responseEnd : null;
  return { uiMs, serverMs };
}

test("typeahead finds the Bambu PLA Basic fixture color by 5-digit code, name and hex in under 200 ms", async ({ page }, testInfo) => {
  await openApp(page, "/catalog");
  await page.getByRole("button", { name: "From catalog" }).first().click();
  const pickerSheet = sheet(page, "Add from catalog");
  await expect(pickerSheet).toBeVisible();
  await expect(pickerSheet.getByRole("heading", { name: "Pick a brand" })).toBeVisible();
  const lagoon = /^Bambu Lab PLA Basic, E2E Test Lagoon, code 99001, #2A6F97, /;

  // Warm up once (first server action call of the page compiles nothing in production, but opens
  // the connection), then measure.
  await timeSearch(page, "99002", /E2E Test Ember/);

  const byCode = await timeSearch(page, "99001", lagoon);
  recordTiming(testInfo, "search '99001' -> result shown (UI)", byCode.uiMs);
  recordTiming(testInfo, "search '99001' server round trip", byCode.serverMs ?? -1);

  const byName = await timeSearch(page, "e2e test lagoon", lagoon);
  recordTiming(testInfo, "search 'e2e test lagoon' -> result shown (UI, includes the 150 ms typing pause)", byName.uiMs);
  recordTiming(testInfo, "search 'e2e test lagoon' server round trip", byName.serverMs ?? -1);

  const byLine = await timeSearch(page, "pla basic lagoon", lagoon);
  recordTiming(testInfo, "search 'pla basic lagoon' -> result shown (UI, includes the typing pause)", byLine.uiMs);

  const byHex = await timeSearch(page, "#2A6F97", lagoon);
  recordTiming(testInfo, "search '#2A6F97' -> result shown (UI)", byHex.uiMs);

  // The gate: on screen in under 200 ms from the moment the query is in the box. A code or hex
  // is sent at once; a name waits for the picker's 150 ms typing pause, which counts here too.
  expect(byCode.uiMs, "5-digit code -> result").toBeLessThan(200);
  expect(byHex.uiMs, "hex -> result").toBeLessThan(200);
  // A name has ~40 ms of headroom over the 150 ms pause on a dev machine; shared CI runners get
  // more room for that one check (the server round trip below stays strict everywhere).
  const nameBudget = process.env.CI ? 350 : 200;
  expect(byName.uiMs, "color name -> result (typing pause included)").toBeLessThan(nameBudget);
  expect(byLine.uiMs, "line + color name -> result (typing pause included)").toBeLessThan(nameBudget);
  for (const r of [byCode, byName]) if (r.serverMs !== null) expect(r.serverMs).toBeLessThan(200);

  // The result row shows the swatch with name and hex, the code and the source.
  const row = pickerSheet.getByRole("list", { name: "Matching colors" }).getByRole("button", { name: lagoon });
  await expect(row).toContainText("E2E Test Lagoon");
  await expect(row).toContainText("#2A6F97");
  await expect(row).toContainText("99001");
  await expect(row).toContainText("Bambu Lab");

  // Picking a catalog color from /catalog adds it as the owner's product and opens it. (Meadow, 99003,
  // is already their when order-import.spec ran first, or on a re-run against the same server.)
  await timeSearch(page, "99003", /E2E Test Meadow, code 99003/);
  const meadow = pickerSheet.getByRole("list", { name: "Matching colors" }).getByRole("button", { name: /E2E Test Meadow, code 99003/ });
  const alreadyMine = /in your catalog$/.test((await meadow.getAttribute("aria-label")) ?? "");
  await meadow.click();
  if (alreadyMine) {
    await expect(page).toHaveURL(/\/catalog\/\d+$/);
  } else {
    await expect(pickerSheet.getByRole("heading", { name: "Spool or refill?" })).toBeVisible();
    await pickerSheet.getByRole("button", { name: "Use this color" }).click();
    // The toast first: the page drops `?saved=fromCatalog` from the address bar once it has shown it.
    await expect(page.getByText(/Added from the catalog/)).toBeVisible();
    await expect(page).toHaveURL(/\/catalog\/\d+(\?saved=fromCatalog)?$/);
  }
  await expect(page.getByRole("heading", { level: 1 })).toContainText("E2E Test Meadow");
});

test("/catalog: the header actions fit on one row at 390 and 320 px, with 44 px targets and their full names", async ({ page }) => {
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await openApp(page, "/catalog");
    const actions = [
      page.getByRole("link", { name: "Brands", exact: true }),
      page.getByRole("button", { name: "From catalog", exact: true }),
      page.getByRole("link", { name: "New product", exact: true }),
    ];
    const boxes = [];
    for (const a of actions) {
      await expect(a).toBeVisible();
      const box = (await a.boundingBox())!;
      expect(box.x, `${width} px: starts on screen`).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, `${width} px: ends on screen`).toBeLessThanOrEqual(width);
      expect(box.height, `${width} px: 44 px target`).toBeGreaterThanOrEqual(44);
      expect(box.width, `${width} px: 44 px target`).toBeGreaterThanOrEqual(44);
      boxes.push(box);
    }
    // One row: the same top for all three.
    expect(new Set(boxes.map((b) => Math.round(b.y))).size, `${width} px: one row`).toBe(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), `${width} px: no sideways scroll`).toBeLessThanOrEqual(width);
  }
});

// ---------------------------------------------------------------------------
// 7. Add spools, starting from the catalog
// ---------------------------------------------------------------------------

test("/inventory/new: Find in catalog -> brand -> line -> color, then Add spool", async ({ page }) => {
  await openApp(page, "/inventory/new");
  await page.getByRole("button", { name: "Find in catalog", exact: true }).click();
  const pickerSheet = sheet(page, "Find in catalog");
  await expect(pickerSheet).toBeVisible();

  await pickerSheet.getByRole("button", { name: new RegExp(`^${C.brand}`) }).first().click();
  await expect(pickerSheet.getByRole("heading", { name: `${C.brand}: pick a line` })).toBeVisible();
  const lines = pickerSheet.getByRole("list", { name: "Lines and materials" });
  // E2E Silk PLA and E2E Tough PETG from OFD, plus plain PLA for the SpoolmanDB-only color.
  await expect(lines.getByRole("button")).toHaveCount(3);
  await lines.getByRole("button", { name: new RegExp(`^${C.lines.tough}`) }).click();
  await pickerSheet.getByRole("list", { name: "Colors" }).getByRole("button", { name: /E2E Test Sand/ }).click();
  await expect(pickerSheet.getByRole("heading", { name: "Spool or refill?" })).toBeVisible();
  await expect(pickerSheet.getByLabel("Net weight")).toHaveValue("1000");
  await pickerSheet.getByRole("button", { name: "Use this color" }).click();
  await expect(pickerSheet).toBeHidden();

  const form = page.getByRole("region", { name: "Product and quantity" });
  await expect(form.getByRole("img", { name: /^E2E Test Sand, #/ })).toBeVisible();
  await page.getByRole("button", { name: "Add spool", exact: true }).click();
  await expect(page).toHaveURL(/\/inventory\/S-\d{4,}$/);
  const code = /S-\d{4,}/.exec(page.url())![0];
  const product = productInfo(spoolInfo([code])[0].productId);
  expect(product).toMatchObject({ brandName: C.brand, line: C.lines.tough, material: "PETG", colorName: "E2E Test Sand", dataSource: "open_filament_db" });
});

test("/inventory/new: the product typeahead lists catalog colors with their source", async ({ page }) => {
  await openApp(page, "/inventory/new");
  const combo = page.getByRole("combobox", { name: /Product/ });
  await combo.fill("E2E Test Graphite");
  const option = page.getByRole("option", { name: /E2E Test Graphite/ }).first();
  await expect(option).toBeVisible();
  await expect(option).toContainText("Open Filament DB");
  await option.click();
  const confirm = sheet(page, "Add from the catalog");
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "Use this color" }).click();
  await expect(confirm).toBeHidden();
  await expect(page.getByRole("region", { name: "Product and quantity" }).getByRole("img", { name: /^E2E Test Graphite, #3A3A3C$/ })).toBeVisible();
});

// ---------------------------------------------------------------------------
// Receiving a catalog box
// ---------------------------------------------------------------------------

test("receive: every box of a GTIN listed for both a spool and a refill gets its own line with its own packaging", async ({ page }) => {
  forgetCode(C.gtinFormatConflict);
  await openApp(page, "/receive");
  const form = page.getByRole("form", { name: "Receive a delivery" });
  await wedgeScan(page, C.gtinFormatConflict);
  const lines = form.getByTestId("receive-catalog-line");
  await expect(lines).toHaveCount(1);
  await lines.first().getByRole("radiogroup", { name: "Packaging" }).getByText("Refill", { exact: true }).click();
  await wedgeScan(page, C.gtinFormatConflict);
  await expect(lines).toHaveCount(2);
  await expect(lines.first().getByRole("radiogroup", { name: "Packaging" }).getByRole("radio", { name: "Refill" })).toBeChecked();
  await expect(lines.nth(1).getByRole("radiogroup", { name: "Packaging" })).toBeVisible();
  await expect(lines.nth(1)).toContainText("so every box gets its own line. Set each one.");
  await expect(form).not.toContainText("asks every time");
  await expect(form.getByRole("button", { name: "Save 2 spools" })).toBeVisible();
});

test("receive: a catalog GTIN becomes a line with its source, and Save creates the product and the spool", async ({ page }) => {
  test.setTimeout(60_000);
  forgetCode(C.gtinPetgSpool);
  await openApp(page, "/receive");
  const form = page.getByRole("form", { name: "Receive a delivery" });
  await wedgeScan(page, C.gtinPetgSpool);
  const line = form.getByTestId("receive-catalog-line");
  await expect(line).toBeVisible();
  await expect(line.getByRole("img", { name: /^E2E Test Sand, #/ })).toBeVisible();
  await expect(line.getByTestId("receive-catalog-provenance")).toContainText("From Open Filament Database");
  await form.getByRole("button", { name: "Save 1 spool" }).click();
  const summary = page.getByRole("region", { name: "Saved 1 spool" });
  await expect(summary).toBeVisible();
  const [barcode] = barcodeInfo(C.gtinPetgSpool);
  expect(barcode).toMatchObject({ source: "seeded" });
  expect(productInfo(barcode.productId)).toMatchObject({ brandName: C.brand, colorName: "E2E Test Sand", format: "spool" });
});

// ---------------------------------------------------------------------------
// 8. Settings > Catalogs
// ---------------------------------------------------------------------------

test("Settings > Catalogs lists the three sources with counts and licenses; Update now works and adds no duplicates", async ({ page }) => {
  const before = catalogStatus();
  await openApp(page, "/settings");
  const region = page.getByRole("region", { name: "Catalogs", exact: true });
  await expect(region).toBeVisible();
  await expect(region.getByTestId("catalog-state")).toContainText("Catalogs are checked about once a week");

  const labels = { bambustudio: "BambuStudio", ofd: "Open Filament Database", spoolmandb: "SpoolmanDB" } as const;
  for (const s of before.sources) {
    const row = region.getByTestId(`catalog-source-${s.source}`);
    await expect(row).toBeVisible();
    await expect(row).toContainText(labels[s.source]);
    await expect(row).toContainText(`License: ${s.license}`);
    const colors = `${s.itemCount.toLocaleString("en-US")} ${s.itemCount === 1 ? "color" : "colors"}`;
    const codes = `${s.gtinCount.toLocaleString("en-US")} ${s.gtinCount === 1 ? "barcode" : "barcodes"}`;
    await expect(row).toContainText(`${colors} · ${codes}`);
    expect(s.itemCount, `${s.source} has colors`).toBeGreaterThan(0);
    await expect(row.getByRole("alert")).toHaveCount(0);
  }
  await expect(region.getByRole("link", { name: /Open Filament Database/ }).first()).toHaveAttribute("href", "https://openfilamentdatabase.org");

  // Update now right after the startup import: throttled (or, after a long run, up to date).
  const update = region.getByRole("button", { name: "Update now" });
  await update.click();
  await expect(region).toContainText(/Catalogs were checked a few minutes ago|Catalogs are up to date/);

  // "Download again" forces it: the fixtures haven't changed, so nothing is rebuilt.
  await region.getByRole("checkbox", { name: /Download again/ }).check();
  await update.click();
  await expect(region).toContainText("Catalogs are up to date.");
  const after = catalogStatus();
  expect(after.counts).toEqual(before.counts);
  for (const s of after.sources) {
    const prev = before.sources.find((p) => p.source === s.source)!;
    expect(s.lastError).toBeNull();
    expect(s.checkedAt ?? 0).toBeGreaterThanOrEqual(prev.checkedAt ?? 0);
    expect(s.importedAt).toBe(prev.importedAt);
  }
});
