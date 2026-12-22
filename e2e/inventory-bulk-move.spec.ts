import path from "node:path";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { ROOT_DIR } from "./env.mjs";
import { openApp, scanEntry, sheet } from "./support/app";
import { addSpools, ensureLocation, ensureProduct, spoolInfo, type ProductFixture } from "./support/seed";

// Inventory multi-select and "Move to…": select rows (click, Shift-click, header, "Select all N
// matching"), move them in one go, and Undo from the toast. Desktop table and a 390 x 844 phone
// (selection mode, cards). With E2E_SCREENSHOTS=1 the phone shots go to
// docs/screenshots/inventory-bulk-*.png. Every run seeds its own product (unique color name) so
// the search filter shows only this test's spools.

const WRITE_DOCS = process.env.E2E_SCREENSHOTS === "1";
const STORAGE = "Bulk Storage Room";

function uniqueProduct(tag: string): ProductFixture {
  const color = `Bulk${tag} ${Date.now().toString(36)}`;
  return { brandName: "eSUN", line: null, material: "PLA", colorName: color, storeHex: "#2F8F6B", netWeightG: 1000 };
}

function toastRegion(page: Page): Locator {
  return page.getByRole("region", { name: "Notifications" });
}

async function dismissToasts(page: Page): Promise<void> {
  const close = page.locator(".toast-region .toast:not([data-leaving]) .toast-close");
  // One may leave by itself just then.
  while ((await close.count()) > 0) await close.first().click({ timeout: 1000 }).catch(() => {});
}

function bulkBar(page: Page): Locator {
  return page.getByRole("region", { name: "Selected spools" });
}

function checkbox(page: Page, code: string, color: string): Locator {
  return page.getByRole("checkbox", { name: `Select ${code} ${color}`, exact: true });
}

async function locationsOf(codes: string[]): Promise<(number | null)[]> {
  const rows = spoolInfo(codes);
  return codes.map((c) => rows.find((r) => r.code === c)?.locationId ?? null);
}

async function moveTo(page: Page, title: string | RegExp, location: string): Promise<Locator> {
  await bulkBar(page).getByRole("button", { name: "Move to…" }).click();
  const moveSheet = sheet(page, title);
  await expect(moveSheet).toBeVisible();
  await moveSheet.getByRole("radio", { name: location }).check();
  return moveSheet;
}

async function snap(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const file = WRITE_DOCS
    ? path.join(ROOT_DIR, "docs", "screenshots", `inventory-bulk-${name}.png`)
    : testInfo.outputPath(`inventory-bulk-${name}.png`);
  await page.waitForTimeout(400);
  await page.screenshot({ path: file, animations: "disabled" });
  await testInfo.attach(`inventory-bulk-${name}`, { path: file, contentType: "image/png" });
}

test("desktop: select three, move, undo, then select all matching the search and move", async ({ page }) => {
  test.setTimeout(60_000);
  const product = uniqueProduct("Desk");
  const productId = ensureProduct(product);
  const spools = addSpools(productId, 5, "sealed");
  const storageId = ensureLocation(STORAGE);
  // A spool outside the search: "all matching" must not touch it.
  const outsider = addSpools(ensureProduct(uniqueProduct("Other")), 1, "sealed")[0];
  const color = product.colorName;

  await openApp(page, `/inventory?q=${encodeURIComponent(color)}`);
  const table = page.getByRole("table", { name: "Spools" });
  await expect(table.getByRole("row")).toHaveCount(6); // header + 5

  // Click the first row, Shift-click the third: rows 1-3 (in table order) are selected.
  const rowCodes = (await table.locator("tbody tr").allInnerTexts()).map((t) => /S-\d{4}/.exec(t)?.[0] ?? "");
  expect(rowCodes).toHaveLength(5);
  await checkbox(page, rowCodes[0], color).click();
  await checkbox(page, rowCodes[2], color).click({ modifiers: ["Shift"] });
  await expect(bulkBar(page)).toContainText("3 selected");
  for (const code of rowCodes.slice(0, 3)) await expect(checkbox(page, code, color)).toBeChecked();
  await expect(checkbox(page, rowCodes[3], color)).not.toBeChecked();
  // The header checkbox shows "some" as indeterminate.
  const header = page.getByRole("checkbox", { name: "Select all 5 spools shown" });
  expect(await header.evaluate((el) => (el as HTMLInputElement).indeterminate)).toBe(true);

  // Move the three; three or fewer plain spools need no confirm step.
  const moveSheet = await moveTo(page, "Move 3 spools", STORAGE);
  await moveSheet.getByRole("button", { name: "Move here" }).click();
  await expect(toastRegion(page)).toContainText(`Moved 3 spools to ${STORAGE}`);
  await expect(bulkBar(page)).toBeHidden();
  await expect.poll(() => locationsOf(rowCodes.slice(0, 3))).toEqual([storageId, storageId, storageId]);
  await expect(table.locator("tbody tr").filter({ hasText: rowCodes[0] })).toContainText(STORAGE);

  // Undo puts them back where they were (no location).
  await toastRegion(page).getByRole("button", { name: "Undo" }).click();
  await expect(toastRegion(page)).toContainText("Moved 3 spools back");
  await expect.poll(() => locationsOf(rowCodes.slice(0, 3))).toEqual([null, null, null]);
  await dismissToasts(page);

  // Select one, then "Select all 5 matching": the whole filtered result, nothing else.
  await checkbox(page, rowCodes[4], color).click();
  await bulkBar(page).getByRole("button", { name: "Select all 5 matching" }).click();
  await expect(bulkBar(page)).toContainText("5 selected");
  await expect(bulkBar(page)).toContainText("All 5 matching selected");
  expect(await header.evaluate((el) => (el as HTMLInputElement).indeterminate)).toBe(false);
  await expect(header).toBeChecked();
  const allSheet = await moveTo(page, "Move 5 spools", STORAGE);
  await allSheet.getByRole("button", { name: "Move here" }).click();
  await expect(toastRegion(page)).toContainText(`Moved 5 spools to ${STORAGE}`);
  const codes = spools.map((s) => s.code);
  await expect.poll(() => locationsOf(codes)).toEqual(codes.map(() => storageId));
  expect(await locationsOf([outsider.code])).toEqual([null]);

  // Header checkbox: clear and select every shown row.
  await header.click();
  await expect(bulkBar(page)).toContainText("5 selected");
  await header.click();
  await expect(bulkBar(page)).toBeHidden();
});

test.describe("phone", () => {
  // A real phone user agent: phones get the card list (a narrow desktop window gets the table).
  test.use({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    hasTouch: true,
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  });

  test("phone: selection mode, move three with undo, then all matching with the confirm step", async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    const product = uniqueProduct("Phone");
    const productId = ensureProduct(product);
    const spools = addSpools(productId, 22, "sealed");
    const storageId = ensureLocation(STORAGE);
    const color = product.colorName;
    const [a, b, c] = spools;

    await openApp(page, `/inventory?q=${encodeURIComponent(color)}`);
    await dismissToasts(page);
    // Normal taps open spools: no checkboxes until "Select".
    await expect(checkbox(page, a.code, color)).toBeHidden();
    await page.getByRole("button", { name: "Select", exact: true }).click();
    await expect(bulkBar(page)).toContainText("Tap spools to select them");

    // Two checkboxes, and a tap on a card body (selects instead of opening it).
    await checkbox(page, a.code, color).check();
    await checkbox(page, b.code, color).check();
    await page.getByRole("list", { name: "Spools" }).getByText(c.code, { exact: true }).click();
    await expect(page).toHaveURL(/\/inventory\?/);
    await expect(bulkBar(page)).toContainText("3 selected");
    await expect(checkbox(page, c.code, color)).toBeChecked();

    // The bar is thumb-reachable and stays clear of the raised Scan button.
    const bar = bulkBar(page);
    const moveButton = bar.getByRole("button", { name: "Move to…" });
    await expect(moveButton).toBeInViewport();
    const barBox = (await bar.boundingBox())!;
    const scanCircle = (await scanEntry(page).locator("span").first().boundingBox())!;
    expect(barBox.y + barBox.height, "bar ends above the Scan circle").toBeLessThanOrEqual(scanCircle.y + 1);
    expect(barBox.y, "bar in the bottom third").toBeGreaterThan(844 * 0.66);
    for (const btn of await bar.getByRole("button").filter({ visible: true }).all()) {
      expect(Math.round((await btn.boundingBox())?.height ?? 0)).toBeGreaterThanOrEqual(44);
    }
    await expect(checkbox(page, a.code, color).locator("xpath=..")).toHaveCSS("width", "44px");
    await snap(page, testInfo, "phone-selection");

    const moveSheet = await moveTo(page, "Move 3 spools", STORAGE);
    await snap(page, testInfo, "phone-move-sheet");
    await moveSheet.getByRole("button", { name: "Move here" }).click();
    await expect(toastRegion(page)).toContainText(`Moved 3 spools to ${STORAGE}`);
    await expect.poll(() => locationsOf([a.code, b.code, c.code])).toEqual([storageId, storageId, storageId]);
    // Moving ends selection mode.
    await expect(page.getByRole("button", { name: "Select", exact: true })).toBeVisible();
    await toastRegion(page).getByRole("button", { name: "Undo" }).click();
    await expect(toastRegion(page)).toContainText("Moved 3 spools back");
    await expect.poll(() => locationsOf([a.code, b.code, c.code])).toEqual([null, null, null]);
    await dismissToasts(page);

    // All 22 matching: more than 20 asks once more before moving.
    await page.getByRole("button", { name: "Select", exact: true }).click();
    await bulkBar(page).getByRole("button", { name: "Select all 22 matching" }).click();
    await expect(bulkBar(page)).toContainText("22 selected");
    const allSheet = await moveTo(page, "Move 22 spools", STORAGE);
    await allSheet.getByRole("button", { name: "Move here" }).click();
    const confirm = sheet(page, "Move 22 spools?");
    await expect(confirm).toContainText(`22 spools will move to ${STORAGE}`);
    await confirm.getByRole("button", { name: "Move 22 spools" }).click();
    await expect(toastRegion(page)).toContainText(`Moved 22 spools to ${STORAGE}`);
    const codes = spools.map((s) => s.code);
    await expect.poll(() => locationsOf(codes)).toEqual(codes.map(() => storageId));
  });
});
