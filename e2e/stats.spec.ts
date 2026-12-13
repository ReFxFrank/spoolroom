import { expect, test } from "@playwright/test";
import { openApp } from "./support/app";
import { statsHistory } from "./support/seed";

// Stats (Phase 6): back-dated history for a third-party brand in a month no other spec writes to
// (3 months ago), then the page's totals: spend in that month, grams by material after the
// weigh-in correction, cost per kg of the brand and the color with its swatch hex.

const BRAND = "Statsworks";
const MATERIAL = "PCTG";
const COLOR = "Stats Teal";
const HEX = "#11AA99";

function monthName(key: string): string {
  const [y, m] = key.split("-").map(Number);
  return `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1]} ${y}`;
}

test("stats show spend, grams by material, cost per kg and colors", async ({ page }) => {
  const { months } = statsHistory({ brandName: BRAND, material: MATERIAL, colorName: COLOR, storeHex: HEX, monthsAgo: 3, orderNumber: "STATS-E2E-1" });

  // Home links to Stats.
  await openApp(page, "/");
  await page.getByTestId("home-stats-link").click();
  await expect(page).toHaveURL(/\/stats$/);
  await expect(page.getByRole("heading", { name: "Stats", level: 1 })).toBeVisible();
  await expect(page.getByRole("link", { name: "Last 12 months" })).toHaveAttribute("aria-current", "true");

  // Summary row.
  await expect(page.getByTestId("stat-spools-value")).not.toHaveText("0");

  // Spend per month: the $45.00 order in its month, as a chart with a table behind it.
  const spend = page.getByTestId("stats-spend-USD");
  await expect(spend.getByRole("img")).toHaveAttribute("aria-label", /Spend per month in USD/);
  await spend.getByText("Show as table").click();
  const spendRow = spend.getByRole("row", { name: new RegExp(`^${monthName(months.purchase)}`) });
  await expect(spendRow).toContainText("$45.00");

  // Grams by material: 150 g printed, 30 g back from the weigh-in, then 60 g the month after.
  const materials = page.getByTestId("stats-materials");
  await expect(materials.getByRole("img")).toHaveAttribute("aria-label", new RegExp(`${MATERIAL} 180 g`));
  await materials.getByText("Show as table").click();
  const table = materials.getByTestId("stats-materials-table");
  const col = await table.getByRole("columnheader").allTextContents();
  const idx = col.indexOf(MATERIAL);
  expect(idx).toBeGreaterThan(0);
  await expect(table.getByRole("row", { name: new RegExp(`^${monthName(months.purchase)}`) }).getByRole("cell").nth(idx - 1)).toHaveText("120 g");
  await expect(table.getByRole("row", { name: new RegExp(`^${monthName(months.next)}`) }).getByRole("cell").nth(idx - 1)).toHaveText("60 g");

  // Cost per kg: $45.00 over two 1 kg spools.
  const brand = page.getByTestId("stats-brand-row").filter({ hasText: BRAND });
  await expect(brand.getByTestId("stats-brand-cost")).toHaveText("$22.50/kg");
  await expect(brand).toContainText("2.0 kg bought · 2 spools · $45.00");

  // Most-used colors: the swatch with its name and hex.
  const color = page.getByTestId("stats-color-row").filter({ hasText: COLOR });
  await expect(color).toContainText(HEX);
  await expect(color.getByTestId("stats-color-grams")).toHaveText("180 g");

  // Range picker: 6 months still covers it ("3 months ago" is inside); the URL carries the range.
  await page.getByRole("link", { name: "Last 6 months" }).click();
  await expect(page).toHaveURL(/\/stats\?range=6m$/);
  await expect(page.getByRole("link", { name: "Last 6 months" })).toHaveAttribute("aria-current", "true");
  await expect(page.getByTestId("stats-brand-row").filter({ hasText: BRAND }).getByTestId("stats-brand-cost")).toHaveText("$22.50/kg");
});
