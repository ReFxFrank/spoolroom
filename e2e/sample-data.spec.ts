import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ROOT_DIR } from "./env.mjs";
import { openApp } from "./support/app";
import { addSpools, ensureProduct, findProducts, restoreInventory, snapshotInventory, wipeInventory, type ProductFixture } from "./support/seed";

// "Try it with sample data": an empty SPOOLROOM offers it on Home and in Settings; loading fills
// every screen; the banner says what you're looking at; removing takes out the sample rows only.
// The e2e database is shared, so the spec saves a copy of the whole inventory, starts each test
// from an empty one and puts the copy back at the end (sign-in is never touched).

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const SHOTS = process.env.E2E_DESIGN_SHOTS === "1" ? path.join(ROOT_DIR, "e2e", ".design-review", "sample-data") : null;
const SNAPSHOT = path.join(os.tmpdir(), `spoolroom-e2e-sample-${process.pid}.json`);

const OWN: ProductFixture = { brandName: "Sample Spec Own Brand", line: null, material: "PLA", colorName: "Own Teal", storeHex: "#118899", netWeightG: 1000 };

test.describe.configure({ mode: "serial" });

test.beforeAll(() => {
  snapshotInventory(SNAPSHOT);
});
test.beforeEach(() => {
  wipeInventory();
});
test.afterAll(() => {
  restoreInventory(SNAPSHOT);
  fs.rmSync(SNAPSHOT, { force: true });
});

async function axeSerious(page: Page): Promise<string[]> {
  const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  return results.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.nodes[0]?.target.join(" ")}`);
}

async function shot(page: Page, name: string, fullPage: boolean): Promise<void> {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.waitForLoadState("networkidle");
  await page.screenshot({ path: path.join(SHOTS, name), fullPage, animations: "disabled" });
}

test("an empty SPOOLROOM offers sample data; loading fills the screens and removing leaves nothing", async ({ page }) => {
  await openApp(page, "/");
  await expect(page.getByTestId("sample-offer")).toBeVisible();
  expect(await axeSerious(page)).toEqual([]);

  await page.getByRole("button", { name: "Load sample data" }).click();
  const banner = page.getByTestId("sample-banner");
  await expect(banner).toContainText("You're looking at sample data.");
  await expect(page.getByTestId("sample-offer")).toHaveCount(0);
  expect(await axeSerious(page)).toEqual([]);

  // Home, Inventory, Purchases, Printers, Shopping, Maintenance, Drying and Stats all have something to show.
  await expect(page.getByRole("link", { name: /In stock/ })).toBeVisible();
  await page.goto("/inventory");
  await expect(page.getByText("Sample Black").filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText("Pearl White").filter({ visible: true }).first()).toBeVisible();
  await page.goto("/purchases");
  await expect(page.getByText("SAMPLE-1001").filter({ visible: true }).first()).toBeVisible();
  await page.goto("/locations");
  await expect(page.getByText("Sample P1S").filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText("Sample P2S").filter({ visible: true }).first()).toBeVisible();
  await page.goto("/shopping");
  await expect(page.getByText("Spare PTFE tube").filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText(/Sample White/).filter({ visible: true }).first()).toBeVisible();
  await page.goto("/maintenance");
  await expect(page.getByText("Clean the carbon rods").filter({ visible: true }).first()).toBeVisible();
  await page.goto("/drying");
  await expect(page.getByText(/Sample filament dryer|Drying/).filter({ visible: true }).first()).toBeVisible();
  await page.goto("/stats");
  await expect(page.getByRole("heading", { name: "Stats", level: 1 })).toBeVisible();
  await expect(page.getByTestId("stats-spend-USD")).toBeVisible();
  await expect(page.getByTestId("stats-materials")).toBeVisible();
  await expect(page.getByTestId("stats-brand-row").first()).toBeVisible();
  expect(await axeSerious(page)).toEqual([]);

  // Settings offers the removal, not the loading.
  await page.goto("/settings");
  await expect(page.getByTestId("sample-settings-loaded")).toBeVisible();
  await expect(page.getByRole("button", { name: "Load sample data" })).toHaveCount(0);

  // Remove from Settings: two taps. The empty state (and the offer) is back.
  const remove = page.getByTestId("sample-settings-loaded").getByRole("button", { name: "Remove sample data" });
  await remove.click();
  await page.getByRole("button", { name: "Tap again to remove" }).click();
  await expect(page.getByTestId("sample-settings-offer")).toBeVisible();
  await page.goto("/");
  await expect(page.getByTestId("sample-offer")).toBeVisible();
  await expect(page.getByTestId("sample-banner")).toHaveCount(0);
});

test("removing sample data keeps everything added afterwards", async ({ page }) => {
  await openApp(page, "/");
  await page.getByRole("button", { name: "Load sample data" }).click();
  await expect(page.getByTestId("sample-banner")).toBeVisible();

  const own = ensureProduct(OWN);
  const [spool] = addSpools(own, 1, "sealed");

  await page.getByTestId("sample-banner").getByRole("button", { name: "Remove sample data" }).click();
  await page.getByRole("button", { name: "Tap again to remove" }).click();
  await expect(page.getByTestId("sample-banner")).toHaveCount(0);

  // The person's own spool is the only thing left.
  await page.goto(`/inventory/${spool!.code}`);
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  await expect(page.getByText("Own Teal").filter({ visible: true }).first()).toBeVisible();
  await page.goto("/inventory");
  await expect(page.getByText("Sample Black")).toHaveCount(0);
  await expect(page.getByText("Own Teal").filter({ visible: true }).first()).toBeVisible();
  await page.goto("/settings");
  await expect(page.getByTestId("sample-settings-unavailable")).toBeVisible();
});

test("removal refuses, and says why, while something you added uses a sample product", async ({ page }) => {
  await openApp(page, "/");
  await page.getByRole("button", { name: "Load sample data" }).click();
  const banner = page.getByTestId("sample-banner");
  await expect(banner).toBeVisible();

  const [sampleBlack] = findProducts("Sample Filaments", "Sample Black");
  addSpools(sampleBlack!, 1, "sealed");

  await banner.getByRole("button", { name: "Remove sample data" }).click();
  await page.getByRole("button", { name: "Tap again to remove" }).click();
  await expect(banner.getByRole("alert")).toContainText("1 spool you added uses a sample product");
  await expect(banner.getByRole("alert")).toContainText("Nothing was removed");
  await expect(banner).toBeVisible();
  await page.goto("/inventory");
  await expect(page.getByText("Sample Black").filter({ visible: true }).first()).toBeVisible();
});

test("design shots: Home and Stats with sample data", async ({ page }) => {
  test.skip(!SHOTS, "set E2E_DESIGN_SHOTS=1 to write screenshots");
  await openApp(page, "/");
  await page.getByRole("button", { name: "Load sample data" }).click();
  await expect(page.getByTestId("sample-banner")).toBeVisible();
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  for (const [name, viewport] of [["phone", { width: 390, height: 844 }], ["desktop", { width: 1280, height: 800 }]] as const) {
    await page.setViewportSize(viewport);
    await page.goto("/");
    await expect(page.getByTestId("sample-banner")).toBeVisible();
    await shot(page, `home-${name}-dark.png`, name === "desktop");
    await page.goto("/stats");
    await expect(page.getByTestId("stats-spend-USD")).toBeVisible();
    await shot(page, `stats-${name}-dark.png`, name === "desktop");
  }
});
