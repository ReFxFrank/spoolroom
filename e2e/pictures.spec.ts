import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { openApp, waitForHydrated } from "./support/app";
import { addSpools, ensureProduct } from "./support/seed";

// Pictures (the owner, 2026-12-12): official product pictures from the store page, the owner's own photo
// over that, and a drawing made in code when there is neither. Every fetch is answered from the
// fictional fixtures in e2e/fixtures/pictures (SPOOLROOM_IMAGES_FIXTURES): no network. Plus adding
// a build plate through the catalog picker (brand, then plate, then size / printer).

const suffix = Date.now().toString(36);
const OWN_PHOTO = path.join(process.cwd(), "e2e", "fixtures", "pictures", "own-photo.jpg");
const STORE = "https://shop.fixture.test/products/fixture-pla?variant=1001";

/** The picture box of the product overview (the first one on the page). */
function overviewPicture(page: Page): Locator {
  return page.locator("[data-picture]").first();
}

async function expectLoadedImage(box: Locator) {
  const img = box.locator("img");
  await expect(img).toBeVisible();
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
  return img.getAttribute("src");
}

test("official picture from the store page, then an own photo replaces it", async ({ page }) => {
  test.setTimeout(60_000);
  const color = `Lagoon Blue ${suffix}`;
  const productId = ensureProduct({ brandName: "Fixture Filament Co", line: "PLA", material: "PLA", colorName: color, storeHex: "#1E6FA8", netWeightG: 1000, storeUrl: STORE });
  const [spool] = addSpools(productId, 1);

  // Before anything is fetched: the drawing, in the product's real color.
  await openApp(page, `/catalog/${productId}`);
  await expect(overviewPicture(page)).toHaveAttribute("data-picture", "drawn");
  await expect(overviewPicture(page).locator('[data-hex="#1E6FA8"]')).toBeAttached();

  // "Find picture": the exact variant's image from the store page's product data.
  await page.getByRole("button", { name: "Find picture" }).click();
  await expect(page.getByText("Found the official picture.")).toBeVisible();
  await expect(overviewPicture(page)).toHaveAttribute("data-picture", "official");
  const officialSrc = await expectLoadedImage(overviewPicture(page));
  await expect(page.getByTestId("picture-source")).toHaveText("Official picture from the store page.");

  // The spool page shows its product's picture, with the swatch, hex and color name next to it.
  await openApp(page, `/inventory/${spool.code}`);
  await expect(page.locator('[data-picture="official"]').first()).toBeVisible();
  await expect(page.getByText("#1E6FA8").first()).toBeVisible();
  await expect(page.getByText(color).first()).toBeVisible();

  // Own photo (uploaded from the phone): wins over the official picture.
  await openApp(page, `/catalog/${productId}`);
  await waitForHydrated(page.getByTestId("picture-file"));
  await page.getByTestId("picture-file").setInputFiles(OWN_PHOTO);
  await expect(page.getByText("Photo saved.")).toBeVisible();
  await expect(overviewPicture(page)).toHaveAttribute("data-picture", "own");
  const ownSrc = await expectLoadedImage(overviewPicture(page));
  expect(ownSrc).not.toBe(officialSrc);
  await expect(page.getByTestId("picture-source")).toHaveText("Your photo.");

  // The inventory list shows the thumbnail next to the swatch.
  await openApp(page, `/inventory?q=${encodeURIComponent(color)}`);
  const row = page.locator('[data-picture="own"]').filter({ visible: true }).first();
  await expect(row).toBeVisible();
  await expect(page.getByText("#1E6FA8").filter({ visible: true }).first()).toBeVisible();

  // Removing the own photo brings the official picture back.
  await openApp(page, `/catalog/${productId}`);
  await page.getByRole("button", { name: "Remove my photo" }).click();
  await expect(page.getByText("Your photo was removed.")).toBeVisible();
  await expect(overviewPicture(page)).toHaveAttribute("data-picture", "official");
});

test("a third-party product without a store link shows the drawing", async ({ page }) => {
  const productId = ensureProduct({ brandName: "Drawn Only Filaments", line: null, material: "PETG", colorName: `Ember ${suffix}`, storeHex: "#B3261E", netWeightG: 1000 });
  await openApp(page, `/catalog/${productId}`);
  const box = overviewPicture(page);
  await expect(box).toHaveAttribute("data-picture", "drawn");
  await expect(box.locator('svg[data-drawing="filament"]')).toBeVisible();
  await expect(box.locator('[data-hex="#B3261E"]')).toBeAttached();
  await expect(box.locator('[data-part="flange"]')).toBeAttached(); // a spool, not a refill
  await expect(page.getByRole("button", { name: "Find picture" })).toHaveCount(0);
  await expect(page.getByTestId("picture-source")).toContainText("Drawing");
  await expect(page.getByRole("button", { name: "Take or upload a photo" })).toBeVisible();
});

test("adding a build plate through the brand / plate / size picker", async ({ page }) => {
  test.setTimeout(60_000);
  const name = `Panda ${suffix}`;
  await openApp(page, "/accessories/new?kind=build_plate");
  await page.getByLabel("Catalog brand").selectOption("BIQU");
  await page.getByLabel("Catalog product").selectOption("Panda Build Plate");
  const variant = page.getByLabel("Catalog variant");
  const option = variant.locator("option", { hasText: "257mm*257mm(X2D,P1,X1,A1) / Textured PEI x Smooth PEI" });
  await variant.selectOption((await option.getAttribute("value"))!);

  const picked = page.getByTestId("catalog-picked");
  await expect(picked).toContainText("BIQU Panda Build Plate");
  await expect(picked).toContainText("Fits X2D, P1P, P1S, X1, X1C, X1E, A1");
  await expect(picked.getByRole("link", { name: "Maker's page" })).toHaveAttribute("href", /^https:\/\/biqu\.equipment\/products\/panda-build-plate\?variant=41154576253026$/);
  // The pick filled the form: plate type and the printers it fits.
  await expect(page.locator('select[name="plateType"]')).toHaveValue("textured_pei");
  await expect(page.locator('input[name="fitsModels"][value="P1S"]')).toBeChecked();
  await expect(page.locator('input[name="fitsModels"][value="A1 mini"]')).not.toBeChecked();

  await page.locator('input[name="label"]').fill(name);
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page).toHaveURL(/\/accessories$/);
  const item = page.getByRole("link", { name: new RegExp(name) });
  await expect(item).toContainText("BIQU Panda Build Plate");
  // No official picture fetched in this run: the drawing shows the two-sided surface.
  await expect(item.locator('[data-surface="textured_smooth_pei"]')).toBeAttached();

  await item.click();
  await expect(page.getByTestId("accessory-catalog")).toContainText("BIQU Panda Build Plate");
  await expect(page.getByRole("button", { name: "Find picture" })).toBeVisible();
});
