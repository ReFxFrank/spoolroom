import path from "node:path";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { ROOT_DIR } from "./env.mjs";
import { confirmSheet, learnSheet, openApp, wedgeScan } from "./support/app";
import { addSpools, CODES, ensureProduct, ensureSpool, forgetCode, PRODUCTS, seedKnownBambuBox } from "./support/seed";

// Phone-viewport (390 x 844) checks of the Phase 2 screens. Each test asserts the screen works at
// phone size and takes a screenshot. With E2E_SCREENSHOTS=1 they are written to
// docs/screenshots/phase2-*.png for the docs; otherwise they go to the test's output folder.

test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true });

const WRITE_DOCS = process.env.E2E_SCREENSHOTS === "1";

/** Closes the stacked toasts so they don't cover the screen in a screenshot. */
async function dismissToasts(page: Page): Promise<void> {
  const close = page.locator(".toast-region .toast:not([data-leaving]) .toast-close");
  // One may leave by itself just then.
  while ((await close.count()) > 0) await close.first().click({ timeout: 1000 }).catch(() => {});
}

/** Scrolls so the element sits just under the phone top bar. */
async function scrollToTop(target: Locator): Promise<void> {
  await target.evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().top - 72));
}

async function snap(page: Page, testInfo: TestInfo, name: string, target?: Locator): Promise<void> {
  const file = WRITE_DOCS ? path.join(ROOT_DIR, "docs", "screenshots", `phase2-${name}.png`) : testInfo.outputPath(`phase2-${name}.png`);
  // Let sheet and toast transitions settle.
  await page.waitForTimeout(400);
  if (target) await target.screenshot({ path: file, animations: "disabled" });
  else await page.screenshot({ path: file, animations: "disabled" });
  await testInfo.attach(`phase2-${name}`, { path: file, contentType: "image/png" });
}

test("phone: confirm sheet after a known scan", async ({ page }, testInfo) => {
  seedKnownBambuBox();
  await openApp(page, "/");
  // The phone tab bar's raised Scan button is the entry point at this size.
  await expect(page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Scan", exact: true })).toBeVisible();
  await wedgeScan(page, CODES.knownEan13);
  const confirm = confirmSheet(page);
  await expect(confirm).toBeVisible();
  const primary = page.getByTestId("scan-confirm-primary");
  await expect(primary).toBeInViewport();
  // Thumb-reachable: the primary action sits in the bottom third of the screen.
  const box = await primary.boundingBox();
  expect(box && box.y + box.height).toBeGreaterThan(844 * 0.66);
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  await snap(page, testInfo, "phone-confirm-sheet");
});

test("phone: learn flow for an unknown code", async ({ page }, testInfo) => {
  ensureProduct(PRODUCTS.esunGrey);
  forgetCode("2001234567893");
  await openApp(page, "/");
  await wedgeScan(page, "2001234567893");
  const learn = learnSheet(page);
  await expect(learn).toBeVisible();
  // Phase 3: the sheet opens on the cascade picker (no primary button until "New product").
  await expect(learn.getByTestId("scan-learn-picker").getByRole("searchbox", { name: "Search the catalog" })).toBeInViewport();
  await snap(page, testInfo, "phone-learn-sheet");

  await learn.getByRole("button", { name: "New product" }).click();
  await learn.getByLabel("Brand").fill("Polymaker");
  await learn.getByLabel("Color name").fill("Test Teal");
  await expect(page.getByTestId("scan-learn-primary")).toHaveText("Add product and save barcode");
  await snap(page, testInfo, "phone-learn-new-product");
});

test("phone: receiving with items in the list", async ({ page }, testInfo) => {
  seedKnownBambuBox();
  ensureProduct(PRODUCTS.esunGrey);
  forgetCode("2001234567893");
  await openApp(page, "/receive");
  const form = page.getByRole("form", { name: "Receive a delivery" });
  await form.getByRole("combobox", { name: "Vendor" }).or(form.getByRole("textbox", { name: "Vendor" })).fill("E2E Filament Supply");
  await wedgeScan(page, CODES.knownEan13);
  await expect(form.getByRole("listitem")).toHaveCount(1);
  await wedgeScan(page, CODES.knownEan13);
  await expect(form.getByRole("listitem").first().getByRole("spinbutton")).toHaveValue("2");
  await wedgeScan(page, "2001234567893");
  await expect(form.getByRole("listitem")).toHaveCount(2);
  await form.getByRole("listitem").first().getByLabel("Price per spool").fill("18.50");
  // Viewport shots (a full-page capture smears the fixed tab bar and sticky Save over the page).
  await dismissToasts(page);
  await scrollToTop(page.getByRole("heading", { name: "In this box" }));
  await snap(page, testInfo, "phone-receive-items");
});

test("phone: print labels", async ({ page }, testInfo) => {
  const productId = ensureProduct(PRODUCTS.esunGrey);
  const spools = addSpools(productId, 3);
  await openApp(page, `/labels?ids=${spools.map((s) => s.id).join(",")}`);
  await expect(page.getByTestId("print-labels")).toHaveText(/Print 3 labels/);
  await expect(page.getByTestId("label-sheet-picker")).toBeVisible();
  await snap(page, testInfo, "phone-labels");
  await scrollToTop(page.getByRole("heading", { name: "Label sheet" }));
  await snap(page, testInfo, "phone-labels-sheet-picker");
});

test("phone: Settings > Labels", async ({ page }, testInfo) => {
  await openApp(page, "/settings");
  const labels = page.getByRole("region", { name: "Labels", exact: true });
  await expect(labels.getByTestId("print-alignment-test")).toBeAttached();
  await scrollToTop(labels.getByRole("heading", { name: "Labels", exact: true }));
  await snap(page, testInfo, "phone-settings-labels");
  await scrollToTop(labels.getByTestId("print-alignment-test"));
  await expect(labels.getByTestId("print-alignment-test")).toBeInViewport();
  await snap(page, testInfo, "phone-settings-labels-alignment");
});

test("phone: spool page opened from its label", async ({ page }, testInfo) => {
  const productId = ensureProduct(PRODUCTS.esunGrey);
  ensureSpool("S-0001", productId);
  await openApp(page, "/inventory/S-0001?from=label");
  const quick = page.getByTestId("label-quick-actions");
  await expect(quick).toBeVisible();
  await expect(quick.getByRole("button", { name: "Weigh in" })).toBeVisible();
  await snap(page, testInfo, "phone-spool-from-label");
});
