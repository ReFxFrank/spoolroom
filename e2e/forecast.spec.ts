import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { openApp } from "./support/app";
import { addSpools, addUsageHistory, ensureProduct } from "./support/seed";

// Runs-out forecast (the owner, 2026-12-13): "Based on how fast I actually use each filament, show
// 'about 3 weeks left' and remind me to reorder before I run out, not after." A third-party PETG
// used over the last month (750 g in 30 days = 25 g a day; 250 g left on the open spool plus a
// sealed 1 kg = 1,250 g, about 7 weeks) shows its forecast on the product page; a "days left under
// 60" staple rule then fires the low-stock alert and puts it on the shopping list with the reason;
// Home's Staples row and the any-brand rule page show the days too.
// A filament with too little history says so instead of guessing. Phone-sized, axe-checked.

const suffix = Date.now().toString(36);

async function noSeriousAxe(page: Page) {
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    await page.reload();
    await page.waitForLoadState("networkidle");
    const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(
      axe.violations
        .filter((v) => v.impact === "serious" || v.impact === "critical")
        .map((v) => `${v.id}: ${v.nodes.map((n) => `${n.target.join(" ")} ${n.failureSummary ?? ""}`).join(" | ")}`),
    ).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: "light" });
}

test("a filament's pace: about 7 weeks left, a 60-day reminder fires before it runs out", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const color = `Pace Teal ${suffix}`;
  const title = `Pacewell PETG ${color}`;
  const productId = ensureProduct({ brandName: "Pacewell", line: null, material: "PETG", colorName: color, storeHex: "#1E8C93", netWeightG: 1000, storeUrl: null });
  // New 40 days ago; 700 g left 30 days ago, 250 g left 2 days ago: 750 g used over 30 days.
  addUsageHistory(productId, 40, [
    [30, 700],
    [2, 250],
  ]);
  // A sealed spare: "Mark as staple" (keep 1 sealed) is not low, so the first alert is the days one.
  addSpools(productId, 1, "sealed");

  // 1. The product page: the forecast and what it is based on.
  await openApp(page, `/catalog/${productId}`);
  const forecast = page.getByTestId("product-forecast");
  await expect(forecast).toContainText("About 7 weeks left at your pace");
  await expect(forecast).toContainText("Based on 750 g used in the last 30 days.");

  // 2. Make it a staple with only the days reminder: under 60 days left.
  await page.getByRole("button", { name: "Mark as staple" }).click();
  const form = page.getByTestId("staple-form");
  await expect(form.getByRole("heading", { name: "Staple", exact: true })).toBeVisible();
  await form.getByLabel("Keep at least").fill("0");
  await form.getByLabel("Days left under").fill("60");
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await expect(form.getByTestId("staple-rule")).toHaveText("Remind me under 60 days left.");
  await expect(form.getByTestId("staple-now")).toContainText("Low now:");
  await expect(form.getByTestId("staple-now")).toContainText("1,250 g on hand · about 7 weeks left");
  await noSeriousAxe(page);

  // 3. The shopping list: one item saying why, and the low-stock alert.
  await openApp(page, "/shopping");
  const item = page.getByTestId("shopping-items").locator("li").filter({ hasText: title });
  await expect(item).toHaveCount(1);
  await expect(item.getByText("about 7 weeks left (rule: 60 days)")).toBeVisible();
  await expect(item.getByTestId("shopping-qty")).toHaveText("1");
  await expect(page.getByTestId("alerts-list")).toContainText(`Low stock: ${title}`);
  await expect(page.getByTestId("alerts-list")).toContainText("about 7 weeks left at your pace (rule: 60 days)");

  // 4. Home's Staples row shows the days left and the rule.
  await openApp(page, "/");
  const row = page.getByTestId(`home-staple-${productId}`);
  await expect(row).toContainText("About 7 weeks left");
  await expect(row).toContainText("Rule: under 60 days");
  await expect(row).toContainText("Low");

  // 5. Any brand of PETG <color>: the same pace across brands on the rule's page.
  await openApp(page, `/catalog/${productId}`);
  const card = page.getByTestId("any-brand-card");
  await card.getByText(`Also keep any brand of PETG ${color}`).click();
  await card.getByLabel("Keep at least").fill("0");
  await card.getByLabel("Days left under").fill("7");
  await card.getByRole("button", { name: "Keep any brand stocked" }).click();
  await expect(card.getByTestId("any-brand-rule")).toHaveText("Remind me under 7 days left, counting 1 product from 1 brand.");
  await expect(card.getByTestId("any-brand-now")).toContainText("about 7 weeks left");
  const groupHref = await card.getByRole("link", { name: "Matching products" }).getAttribute("href");
  await openApp(page, groupHref!);
  await expect(page.getByTestId("group-now")).toHaveText("Now: 1 sealed · 1 in use · 1,250 g on hand · about 7 weeks left");
  await expect(page.getByTestId("group-forecast")).toHaveText("Based on 750 g used across brands in the last 30 days.");
  await noSeriousAxe(page);
  // Not low under 7 days: no item for the group.
  await openApp(page, "/shopping");
  await expect(page.getByTestId("shopping-items").locator("li").filter({ hasText: `PETG ${color} · any brand` })).toHaveCount(0);
});

test("too little history: the product page says so and never guesses", async ({ page }) => {
  const color = `New Grey ${suffix}`;
  const productId = ensureProduct({ brandName: "Pacewell", line: null, material: "PLA", colorName: color, storeHex: "#8A8D8F", netWeightG: 1000, storeUrl: null });
  addUsageHistory(productId, 6, [[3, 600]]); // 400 g in the last 3 days only
  await openApp(page, `/catalog/${productId}`);
  const forecast = page.getByTestId("product-forecast");
  await expect(forecast).toHaveText("Not enough history yet: it needs 14 days and 50 g of use in the last 60 days.");
  await expect(forecast).not.toContainText("left at your pace");
});
