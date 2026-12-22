import path from "node:path";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { ROOT_DIR } from "./env.mjs";
import { E2E_CATALOG } from "./fixtures/catalog/codes";
import { learnSheet, openApp, sheet, wedgeScan } from "./support/app";
import { forgetCode } from "./support/seed";

// Phone-viewport (390 x 844) checks of the Phase 3 catalog screens: the catalog confirm sheet,
// the cascade picker's brand / line / color steps, search results, and Settings > Catalogs. Each
// test asserts the screen works at phone size (44 px targets, primary action in reach) and takes a
// screenshot. With E2E_SCREENSHOTS=1 they are written to docs/screenshots/phase3-*.png.

test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true });

const WRITE_DOCS = process.env.E2E_SCREENSHOTS === "1";
const C = E2E_CATALOG;

async function dismissToasts(page: Page): Promise<void> {
  const close = page.locator(".toast-region .toast:not([data-leaving]) .toast-close");
  // One may leave by itself just then.
  while ((await close.count()) > 0) await close.first().click({ timeout: 1000 }).catch(() => {});
}

async function scrollToTop(target: Locator): Promise<void> {
  await target.evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().top - 72));
}

async function snap(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const file = WRITE_DOCS ? path.join(ROOT_DIR, "docs", "screenshots", `phase3-${name}.png`) : testInfo.outputPath(`phase3-${name}.png`);
  await page.waitForTimeout(400);
  await page.screenshot({ path: file, animations: "disabled" });
  await testInfo.attach(`phase3-${name}`, { path: file, contentType: "image/png" });
}

/** Every visible button in `scope` is at least 44 px tall (phone tap targets). */
async function expectTapTargets(scope: Locator): Promise<void> {
  const heights = await scope
    .getByRole("button")
    .filter({ visible: true })
    .evaluateAll((els) => els.map((el) => ({ name: el.getAttribute("aria-label") ?? el.textContent?.trim() ?? "", h: el.getBoundingClientRect().height })));
  const small = heights.filter((b) => b.h < 43.5 && b.h > 0);
  expect(small, "buttons under 44 px").toEqual([]);
}

function catalogSheet(page: Page): Locator {
  return page.getByRole("dialog").filter({ has: page.getByTestId("scan-catalog-sheet") });
}

test("phone: catalog confirm sheet after scanning a known catalog GTIN", async ({ page }, testInfo) => {
  forgetCode(C.gtinBambuJoined);
  await openApp(page, "/");
  await wedgeScan(page, C.gtinBambuJoined);
  const sheetEl = catalogSheet(page);
  await expect(sheetEl).toBeVisible();
  await expect(sheetEl.getByTestId("scan-catalog-provenance")).toBeVisible();
  const primary = page.getByTestId("scan-confirm-primary");
  await expect(primary).toBeInViewport();
  const box = await primary.boundingBox();
  expect(box && box.y + box.height, "Add sits in the bottom third").toBeGreaterThan(844 * 0.66);
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  await snap(page, testInfo, "phone-catalog-confirm-sheet");
});

test("phone: catalog confirm sheet when one barcode matches two colors", async ({ page }, testInfo) => {
  forgetCode(C.gtinTwoVariants);
  await openApp(page, "/");
  await wedgeScan(page, C.gtinTwoVariants);
  const sheetEl = catalogSheet(page);
  await expect(sheetEl).toHaveAccessibleName("Which one is it?");
  const rows = sheetEl.getByTestId("scan-catalog-candidate");
  await expect(rows).toHaveCount(2);
  for (const row of await rows.all()) expect((await row.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  await snap(page, testInfo, "phone-catalog-confirm-choices");
});

test("phone: catalog confirm sheet with unknown packaging (Spool/Refill)", async ({ page }, testInfo) => {
  forgetCode(C.gtinNullFormat);
  await openApp(page, "/");
  await wedgeScan(page, C.gtinNullFormat);
  const sheetEl = catalogSheet(page);
  await expect(sheetEl.getByRole("radiogroup", { name: "Packaging" })).toBeVisible();
  await snap(page, testInfo, "phone-catalog-confirm-packaging");
});

test("phone: cascade picker brand, line and color steps, and search results", async ({ page }, testInfo) => {
  await openApp(page, "/catalog");
  await page.getByRole("button", { name: "From catalog" }).first().click();
  const pickerSheet = sheet(page, "Add from catalog");
  await expect(pickerSheet.getByRole("heading", { name: "Pick a brand" })).toBeVisible();
  await expect(pickerSheet.getByRole("searchbox", { name: "Search the catalog" })).toBeInViewport();
  await expectTapTargets(pickerSheet);
  await snap(page, testInfo, "phone-picker-brands");

  await pickerSheet.getByRole("button", { name: new RegExp(`^${C.brand}`) }).first().click();
  await expect(pickerSheet.getByRole("heading", { name: `${C.brand}: pick a line` })).toBeVisible();
  await expectTapTargets(pickerSheet);
  await snap(page, testInfo, "phone-picker-lines");

  await pickerSheet.getByRole("list", { name: "Lines and materials" }).getByRole("button", { name: new RegExp(`^${C.lines.silk}`) }).click();
  const colors = pickerSheet.getByRole("list", { name: "Colors" });
  await expect(colors.getByRole("button").first()).toBeVisible();
  await expectTapTargets(pickerSheet);
  await snap(page, testInfo, "phone-picker-colors");

  await pickerSheet.getByRole("button", { name: "Back" }).click();
  await pickerSheet.getByRole("button", { name: "Back" }).click();
  await expect(pickerSheet.getByRole("heading", { name: "Pick a brand" })).toBeVisible();
  await pickerSheet.getByRole("searchbox", { name: "Search the catalog" }).fill("e2e test");
  await expect(pickerSheet.getByRole("list", { name: "Matching colors" }).getByRole("button").first()).toBeVisible();
  await expectTapTargets(pickerSheet);
  await snap(page, testInfo, "phone-picker-search");

  await pickerSheet.getByRole("searchbox", { name: "Search the catalog" }).fill("99001");
  await expect(pickerSheet.getByRole("button", { name: /E2E Test Lagoon, code 99001/ })).toBeVisible();
  await snap(page, testInfo, "phone-picker-search-code");
});

test("phone: learn sheet for an unknown Bambu-prefixed code opens on Bambu Lab", async ({ page }, testInfo) => {
  forgetCode("6975337039983");
  await openApp(page, "/");
  // Another fictional code in Bambu Lab's GTIN block (valid check digit), never saved by a spec.
  await wedgeScan(page, "6975337039983");
  const learn = learnSheet(page);
  await expect(learn.getByTestId("scan-learn-picker").getByRole("heading", { name: "Bambu Lab: pick a line" })).toBeVisible();
  await snap(page, testInfo, "phone-learn-bambu-lines");
});

test("phone: Settings > Catalogs", async ({ page }, testInfo) => {
  await openApp(page, "/settings");
  const region = page.getByRole("region", { name: "Catalogs", exact: true });
  await expect(region.getByRole("list", { name: "Catalog sources" }).getByRole("listitem")).toHaveCount(3);
  await dismissToasts(page);
  await scrollToTop(region.getByRole("heading", { name: "Catalogs", exact: true }));
  const update = region.getByRole("button", { name: "Update now" });
  expect((await update.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  await snap(page, testInfo, "phone-settings-catalogs");
  await scrollToTop(update);
  await snap(page, testInfo, "phone-settings-catalogs-credits");
});
