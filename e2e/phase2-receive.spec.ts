import { expect, test, type Page } from "@playwright/test";
import { camTag } from "./clips.mjs";
import { openApp, scannerOverlay, wedgeScan } from "./support/app";
import { barcodeInfo, CODES, ensureProduct, forgetCode, PRODUCTS, seedKnownBambuBox, spoolInfo } from "./support/seed";

// Receive a delivery: scan box after box into one list (the camera stays open), repeats add 1,
// unknown codes get a product once, and Save writes the purchase, the spools and the codes.
// The draft lives in sessionStorage, which every new Playwright page starts without.

function receiveForm(page: Page) {
  return page.getByRole("form", { name: "Receive a delivery" });
}

function lineList(page: Page) {
  return receiveForm(page).getByRole("listitem");
}

/** Spool codes linked from the "Saved N spools" summary. */
async function summaryCodes(page: Page): Promise<string[]> {
  const links = page.getByRole("region", { name: /^Spools$/ }).getByRole("link");
  const texts = await links.allTextContents();
  return texts.map((t) => /S-\d{4,}/.exec(t)?.[0]).filter((c): c is string => Boolean(c));
}

test(
  "two camera scans of the same box give one line with 2 spools, saved as one purchase",
  { tag: camTag("known-ean13") },
  async ({ page }) => {
    test.setTimeout(60_000);
    const productId = seedKnownBambuBox();
    await openApp(page, "/receive");
    await expect(page.getByRole("heading", { name: "Receive a delivery", level: 1 })).toBeVisible();
    await expect(page.getByText("Nothing scanned yet")).toBeVisible();

    const form = receiveForm(page);
    await form.getByRole("combobox", { name: "Vendor" }).or(form.getByRole("textbox", { name: "Vendor" })).fill("E2E Filament Supply");

    // First box: the overlay opens continuous and says what happened in its caption.
    const scanItems = form.getByRole("button", { name: "Scan items" });
    await scanItems.click();
    const overlay = scannerOverlay(page);
    await expect(overlay).toBeVisible();
    await expect(overlay).toContainText(/Receiving — 1 item · Added PLA Basic Test White/, { timeout: 10_000 });
    // Continuous: the camera stays open after the read.
    await expect(overlay).toBeVisible();
    await overlay.getByRole("button", { name: "Close scanner" }).click();
    await expect(overlay).toBeHidden();

    await expect(lineList(page)).toHaveCount(1);
    const line = lineList(page).first();
    await expect(line).toContainText("Bambu Lab PLA Basic Test White");
    await expect(line.getByRole("img", { name: "Test White, #F5F5F5" })).toBeVisible();
    // The product's picture leads the line (the drawing in its color here); the swatch stays beside it.
    await expect(line.locator("[data-picture]")).toHaveCount(1);
    await expect(line.locator("[data-picture]")).toBeVisible();
    await expect(line.getByRole("spinbutton")).toHaveValue("1");

    // Second scan of the same box: +1 on the same line, no second line.
    await scanItems.click();
    await expect(overlay).toContainText(/Receiving — 2 items · PLA Basic Test White ×2/, { timeout: 10_000 });
    await overlay.getByRole("button", { name: "Close scanner" }).click();
    await expect(overlay).toBeHidden();
    await expect(lineList(page)).toHaveCount(1);
    await expect(line.getByRole("spinbutton")).toHaveValue("2");
    await expect(page.getByText("2 spools", { exact: true })).toBeVisible();

    await line.getByLabel("Price per spool").fill("18.50");
    await form.getByLabel("Shipping").fill("5.00");
    const save = form.getByRole("button", { name: "Save 2 spools" });
    await expect(save).toBeEnabled();
    await save.click();

    const summary = page.getByRole("region", { name: "Saved 2 spools" });
    await expect(summary).toBeVisible();
    await expect(summary).toContainText("E2E Filament Supply");
    await expect(summary).toContainText("$42.00");
    await expect(summary.getByRole("link", { name: "Print labels for these" })).toHaveAttribute("href", /^\/labels\?ids=\d+,\d+$/);
    await expect(summary.getByRole("link", { name: "View the purchase" })).toHaveAttribute("href", /^\/purchases\/\d+$/);
    // One small picture per saved spool in the list.
    await expect(summary.getByRole("region", { name: "Spools" }).locator("[data-picture]")).toHaveCount(2);

    const codes = await summaryCodes(page);
    expect(codes).toHaveLength(2);
    const saved = spoolInfo(codes);
    expect(saved.map((s) => [s.productId, s.status])).toEqual([
      [productId, "sealed"],
      [productId, "sealed"],
    ]);
  },
);

test("a third-party Code 128 from a wedge scanner gets its product once and is learned on save", async ({ page }) => {
  test.setTimeout(60_000);
  const productId = ensureProduct(PRODUCTS.esunGrey);
  const code = "ES-PETG-GREY-0042";
  forgetCode(code, "Unknown");
  await openApp(page, "/receive");

  const form = receiveForm(page);
  await form.getByRole("combobox", { name: "Vendor" }).or(form.getByRole("textbox", { name: "Vendor" })).fill("E2E Filament Supply");

  await wedgeScan(page, code);
  const line = lineList(page).first();
  await expect(line).toContainText("Needs a product");
  await expect(line).toContainText(code);
  await expect(page.getByText(/1 code needs a product/)).toBeVisible();

  // The same box again before picking: still one line, × 2.
  await wedgeScan(page, code);
  await expect(lineList(page)).toHaveCount(1);
  await expect(line).toContainText("× 2");

  await line.getByRole("button", { name: "Pick the product" }).click();
  const pick = page.getByRole("dialog", { name: "Pick the product" });
  await expect(pick).toBeVisible();
  // Phase 3: the sheet is the cascade CatalogPicker; search finds the owner's product, one tap picks it.
  await pick.getByRole("searchbox", { name: "Search the catalog" }).fill("esun test grey");
  await pick.getByRole("button", { name: /^eSUN .*Test Grey, #8A8D8F, in your catalog$/ }).first().click();
  await expect(pick).toBeHidden();

  await expect(line).toContainText("eSUN");
  await expect(line.getByRole("img", { name: "Test Grey, #8A8D8F" })).toBeVisible();
  await expect(line.getByRole("spinbutton")).toHaveValue("2");

  await form.getByRole("button", { name: "Save 2 spools" }).click();
  const summary = page.getByRole("region", { name: "Saved 2 spools" });
  await expect(summary).toBeVisible();
  await expect(page.getByRole("region", { name: "Barcodes" })).toContainText(`Learned ${code} for`);

  expect(barcodeInfo(code, "Unknown")).toEqual([expect.objectContaining({ code, productId })]);
  const codes = await summaryCodes(page);
  expect(spoolInfo(codes).map((s) => s.productId)).toEqual([productId, productId]);

  // Learned: the next wedge read of it on Home goes straight to the confirm sheet.
  await openApp(page, "/");
  await wedgeScan(page, code);
  await expect(page.getByRole("dialog", { name: "Add to inventory" })).toContainText("eSUN");
});

test("spool labels and URLs scanned while receiving are skipped with a message", async ({ page }) => {
  seedKnownBambuBox();
  await openApp(page, "/receive");
  const origin = new URL(page.url()).origin;
  await wedgeScan(page, `${origin}/s/S-0001`, 5);
  await expect(page.getByText("Skipped spool label S-0001")).toBeVisible();
  await wedgeScan(page, CODES.knownEan13);
  await expect(lineList(page)).toHaveCount(1);
  await expect(page).toHaveURL((url) => url.pathname === "/receive");
});

test(
  "on /receive the app's own Scan button scans into the delivery, not a stand-alone quick add",
  { tag: camTag("known-ean13") },
  async ({ page }) => {
    seedKnownBambuBox();
    await openApp(page, "/receive");
    await expect(page.getByText("Nothing scanned yet")).toBeVisible();
    // The sidebar / tab-bar Scan entry, not the screen's own "Scan items".
    await page.getByRole("link", { name: /^Scan( S)?$/ }).filter({ visible: true }).first().click();
    const overlay = scannerOverlay(page);
    await expect(overlay).toContainText(/Receiving — 1 item · Added PLA Basic Test White/, { timeout: 10_000 });
    await expect(page.getByRole("dialog", { name: "Add to inventory" })).toHaveCount(0);
    await overlay.getByRole("button", { name: "Close scanner" }).click();
    await expect(lineList(page)).toHaveCount(1);
  },
);
