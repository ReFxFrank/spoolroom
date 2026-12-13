import path from "node:path";
import { expect, test } from "@playwright/test";
import { ROOT_DIR } from "./env.mjs";
import { confirmSheet, openApp, wedgeScan } from "./support/app";
import { addSpools, CODES, ensureProduct, forgetCode, PRODUCTS, seedKnownBambuBox } from "./support/seed";

// Item pictures beyond Inventory (phone size): Receive lines and its saved summary, the scan confirm
// sheet, the catalog list, count mode and the purchase's spool lines. Nothing here has a store link,
// so the drawing in the product's color shows; the swatch (color name + hex) always stays beside it.
// Screenshots go to the git-ignored e2e/.design-review/pictures-more/ folder.

test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true });

const SHOTS = path.join(ROOT_DIR, "e2e", ".design-review", "pictures-more");

test("phone: Receive shows each line's and saved spool's picture", async ({ page }) => {
  test.setTimeout(60_000);
  seedKnownBambuBox();
  await openApp(page, "/receive");
  await wedgeScan(page, CODES.knownEan13);
  const form = page.getByRole("form", { name: "Receive a delivery" });
  const line = form.getByRole("listitem").first();
  await expect(line).toContainText("Test White");
  await expect(line.locator("[data-picture]")).toBeVisible();
  await expect(line.getByRole("img", { name: "Test White, #F5F5F5" })).toBeVisible();
  // Scroll the line up under the top bar, clear of the Save bar.
  await line.evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().top - 140));
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(SHOTS, "receive-line.png"), animations: "disabled" });
});

test("phone: the scan confirm sheet shows the product's picture next to its swatch", async ({ page }) => {
  seedKnownBambuBox();
  await openApp(page, "/");
  await wedgeScan(page, CODES.knownEan13);
  const confirm = confirmSheet(page);
  await expect(confirm).toBeVisible();
  const card = confirm.getByTestId("scan-confirm-product");
  await expect(card.locator("[data-picture]")).toBeVisible();
  await expect(card.getByRole("img", { name: "Test White, #F5F5F5" })).toBeVisible();
  await expect(card).toContainText("#F5F5F5");
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(SHOTS, "scan-confirm-sheet.png"), animations: "disabled" });
});

test("phone: the catalog list, count mode and a purchase's spools show pictures", async ({ page }) => {
  test.setTimeout(60_000);
  const productId = ensureProduct(PRODUCTS.esunGrey);
  forgetCode(CODES.knownEan13);

  await openApp(page, "/catalog");
  await expect(page.getByRole("list", { name: "Products" }).locator("[data-picture]").first()).toBeVisible();

  await openApp(page, `/inventory/count?product=${productId}`);
  await page.getByRole("button", { name: /^Add spool/ }).click();
  const added = page.getByRole("list").filter({ has: page.locator("[data-picture]") }).last();
  await expect(added.locator("[data-picture]").first()).toBeVisible();

  const [spool] = addSpools(productId, 1);
  await openApp(page, `/labels?ids=${spool.id}`);
  await expect(page.getByRole("list", { name: "Spools to label" }).locator("[data-picture]")).toHaveCount(1);
});
