import { expect, test, type Locator, type Page } from "@playwright/test";
import { confirmSheet, openApp, wedgeScan } from "./support/app";
import { E2E_CATALOG } from "./fixtures/catalog/codes";
import { orderEmail, setOrderAnswer } from "./support/order-import";
import { forgetCode, labelPhotoInfo, resetLabelPhotos } from "./support/seed";

// Phase 6 (order import), against the fake order reader: the e2e server answers every read from a
// canned, fictional JSON file (SPOOLROOM_ORDER_PARSE_FAKE, see e2e/support/order-import.ts) and
// never calls Anthropic. The upload checks, the shared spend log and cap, cleanup, catalog matching
// and the save are the app's real code. Covered:
// 1. Purchases > Import an order: paste a Bambu Lab US store email -> review (matched, check,
//    unmatched, skipped lines; totals check) -> skip the unknown color -> confirm -> the purchase
//    has 3 spools on the way -> scanning one box offers "Mark received" -> receive the rest.
// 2. Re-importing the same order number warns and blocks saving until the owner ticks the box.
// 3. A third-party order: brand + line + color matches, the discount is part of the totals check.
// 4. Something that isn't an order: a clear message, nothing to review.

test.describe.configure({ mode: "serial" });

function lineByTitle(page: Page, title: RegExp): Locator {
  return page.getByTestId("order-line").filter({ has: page.getByTestId("order-line-title").filter({ hasText: title }) });
}

async function pasteAndRead(page: Page, email: string): Promise<void> {
  await page.getByTestId("order-import-text").fill(email);
  await page.getByTestId("order-import-read").click();
  await expect(page.getByTestId("order-review")).toBeVisible({ timeout: 15_000 });
}

test.beforeEach(() => {
  resetLabelPhotos();
});

test("paste a Bambu order, review, confirm as ordered, then receive a box by scanning it", async ({ page }) => {
  setOrderAnswer("bambu-us-order");
  const before = labelPhotoInfo().calls.length;

  await openApp(page, "/purchases");
  await page.getByTestId("import-order-link").click();
  await expect(page.getByRole("heading", { name: "Import an order", level: 1 })).toBeVisible();
  await pasteAndRead(page, orderEmail("bambu-us-order"));

  // The read is one row in the spend log shared with label photos.
  expect(labelPhotoInfo().calls.length).toBe(before + 1);

  await expect(page.getByTestId("order-vendor")).toHaveValue("Bambu Lab US Store");
  await expect(page.getByTestId("order-number")).toHaveValue("US-E2E-100245");
  await expect(page.getByTestId("order-date")).toHaveValue("2026-12-03");
  await expect(page.getByTestId("order-line")).toHaveCount(5);

  const lagoon = lineByTitle(page, /E2E Test Lagoon/);
  await expect(lagoon).toHaveAttribute("data-state", "matched");
  await expect(lagoon.getByTestId("order-line-selection").getByRole("img", { name: /E2E Test Lagoon, #2A6F97/ })).toBeVisible();
  await expect(lagoon.getByTestId("order-line-selection").locator("[data-picture]")).toBeVisible();
  await expect(lagoon.getByTestId("order-line-quantity")).toHaveValue("2");
  await expect(lagoon.getByTestId("order-line-price")).toHaveValue("19.99");
  await expect(lineByTitle(page, /E2E Test Ember/)).toHaveAttribute("data-state", /matched|check/);
  await expect(lineByTitle(page, /E2E Test Meadow/)).toHaveAttribute("data-state", /matched|check/);
  const charcoal = lineByTitle(page, /E2E Test Charcoal/);
  await expect(charcoal).toHaveAttribute("data-state", "unmatched");
  await expect(charcoal.getByTestId("order-line-unmatched")).toBeVisible();
  await expect(lineByTitle(page, /Textured PEI Plate/)).toHaveAttribute("data-state", "skipped");

  // The totals add up (the plate is still part of the order total).
  await expect(page.getByTestId("order-totals-ok")).toBeVisible();

  // The unknown color blocks saving until it is picked or skipped.
  const save = page.getByTestId("order-import-save");
  await expect(save).toBeDisabled();
  await expect(page.getByTestId("order-unresolved")).toBeVisible();
  await charcoal.getByTestId("order-line-skip").click();
  await expect(charcoal).toHaveAttribute("data-state", "skipped");
  // A matched line can be skipped too. (Ember also stays out of the owner's products, because
  // phase3-catalog picks it as a catalog color that still asks "Spool or refill?".)
  const ember = lineByTitle(page, /E2E Test Ember/);
  await ember.getByTestId("order-line-skip").click();
  await expect(ember).toHaveAttribute("data-state", "skipped");

  // A wrong price warns but doesn't block.
  await lagoon.getByTestId("order-line-price").fill("18.99");
  await expect(page.getByTestId("order-totals-warning")).toBeVisible();
  await lagoon.getByTestId("order-line-price").fill("19.99");
  await expect(page.getByTestId("order-totals-ok")).toBeVisible();

  // A retried run (CI) finds the order already saved: confirm and add to it.
  const duplicate = page.getByTestId("order-duplicate-confirm");
  if (await duplicate.isVisible()) await duplicate.check();

  await expect(save).toHaveText("Add 3 spools as ordered");
  await save.click();
  await expect(page.getByTestId("order-import-saved")).toContainText("3 spools added as ordered");

  await page.getByTestId("order-import-open-purchase").click();
  await expect(page).toHaveURL(/\/purchases\/\d+$/);
  const purchaseUrl = page.url();
  const onTheWay = page.getByRole("heading", { name: /spools? on the way$/ });
  await expect(onTheWay).toHaveText(/^\d+ spools on the way$/);
  // Each spool line of the purchase has its picture.
  await expect(page.locator("main [data-picture]").first()).toBeVisible();
  const startCount = Number((await onTheWay.textContent())?.match(/^\d+/)?.[0]);
  expect(startCount).toBeGreaterThanOrEqual(3);

  // The Lagoon box arrives: a wedge scan of its GTIN offers the ordered spool.
  forgetCode(E2E_CATALOG.gtinBambuJoined);
  await openApp(page, "/");
  await wedgeScan(page, E2E_CATALOG.gtinBambuJoined);
  const primary = page.getByTestId("scan-confirm-primary");
  await expect(primary).toHaveText("Mark received");
  await primary.click();
  await expect(page.getByTestId("scan-saved-notice")).toBeVisible();
  await expect(confirmSheet(page)).toHaveCount(0);

  await page.goto(purchaseUrl);
  const remaining = startCount - 1;
  await expect(page.getByRole("heading", { name: /on the way$/ })).toHaveText(remaining === 1 ? "1 spool on the way" : `${remaining} spools on the way`);

  // The rest arrive together: Receive order flips them all, so later specs see no spools on order.
  await page.getByRole("button", { name: "Receive order" }).click();
  await expect(page.getByRole("heading", { name: /on the way$/ })).toHaveCount(0);
});

test("re-importing the same order number warns and needs a tick before saving", async ({ page }) => {
  setOrderAnswer("bambu-us-order");
  await openApp(page, "/receive");
  await page.getByRole("link", { name: "Import an order" }).click();
  await pasteAndRead(page, orderEmail("bambu-us-order"));

  const notice = page.getByTestId("order-duplicate");
  await expect(notice).toContainText("Order US-E2E-100245 from Bambu Lab US Store is already in Purchases");
  await lineByTitle(page, /E2E Test Charcoal/).getByTestId("order-line-skip").click();
  const save = page.getByTestId("order-import-save");
  await expect(save).toBeDisabled();
  await page.getByTestId("order-duplicate-confirm").check();
  await expect(save).toBeEnabled();
  // Not saved: leaving the screen keeps nothing.
});

test("a third-party order matches by brand, line and color; the discount is in the totals check", async ({ page }) => {
  setOrderAnswer("third-party-order");
  await openApp(page, "/purchases/import");
  await pasteAndRead(page, orderEmail("third-party-order"));

  await expect(page.getByTestId("order-vendor")).toHaveValue("E2E Filaments Shop");
  const coral = lineByTitle(page, /E2E Test Coral/);
  await expect(coral).toHaveAttribute("data-state", /matched|check/);
  await expect(coral.getByTestId("order-line-selection")).toContainText("E2E Filaments");
  await expect(coral.getByTestId("order-line-selection").getByRole("img", { name: /E2E Test Coral, #F28482/ })).toBeVisible();
  await expect(coral.getByTestId("order-line-quantity")).toHaveValue("3");
  await expect(lineByTitle(page, /Gift card/)).toHaveAttribute("data-state", "skipped");
  await expect(page.getByTestId("order-discount")).toHaveValue("10.00");
  await expect(page.getByTestId("order-totals-ok")).toBeVisible();
});

test("something that isn't an order gets a clear message and no review", async ({ page }) => {
  setOrderAnswer("not-an-order");
  await openApp(page, "/purchases/import");
  await page.getByTestId("order-import-text").fill("Your weekly newsletter: ten tips for better first layers.");
  await page.getByTestId("order-import-read").click();
  await expect(page.getByTestId("order-import-error")).toContainText(/order confirmation/i);
  await expect(page.getByTestId("order-review")).toHaveCount(0);
});
