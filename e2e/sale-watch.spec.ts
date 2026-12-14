import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { openApp, waitForHydrated } from "./support/app";
import { ensureProduct, ensurePurchase, saleWatch } from "./support/seed";
import { SALE_LINKS, setTealPrice } from "./support/sale-watch";

// Sale alerts for staples: SPOOLROOM reads each staple's store page once a day and says when the
// price drops or it is back in stock. The daily worker is off in e2e; "Check now" runs the same
// check against fictional store pages (e2e/fixtures/sale-watch), never the network.
// A Shopify-shaped page: the first reading is the baseline, a drop to 19.99 shows "On sale", the
// price it was, the lowest seen and what was last paid, on the product page and Home's Staples
// card. A page with the price only in its text says "Can't watch this store"; a store answering
// 429 is left alone; a staple without a link says to add one. Phone-sized, axe-checked.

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

async function checkNow(page: Page) {
  const button = page.getByTestId("price-watch-check").getByRole("button", { name: "Check now" });
  await waitForHydrated(button);
  await button.click();
}

test.afterAll(() => {
  setTealPrice("regular");
});

test("a staple's price drop: baseline, then On sale with was, lowest seen and last paid", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 390, height: 844 });
  setTealPrice("regular");
  const color = `Sale Teal ${suffix}`;
  const productId = ensureProduct({ brandName: "Salewell", line: null, material: "PETG", colorName: color, storeHex: "#1E8C93", netWeightG: 1000, storeUrl: SALE_LINKS.teal });
  // An open spool bought at 21.99: "you last paid", and the staple (keep 1 sealed) stays low so Home lists it.
  ensurePurchase("Salewell e2e", `SALE-${suffix}`, [{ productId, quantity: 1, status: "open", pricePaidCents: 2199 }]);

  // Not a staple yet: the card says what it would do.
  await openApp(page, `/catalog/${productId}`);
  const card = page.getByTestId("price-watch");
  await expect(card).toContainText("Mark this product as a staple to watch it.");
  await expect(card.getByRole("button", { name: "Check now" })).toHaveCount(0);

  saleWatch(productId, { staple: true, reset: true });
  await page.reload();
  await expect(card).toContainText("Not checked yet. SPOOLROOM reads store.fixture.test once a day.");

  // 1. First reading: the baseline, nothing announced.
  await checkNow(page);
  await expect(card.getByRole("status")).toHaveText("Now watching this price. SPOOLROOM checks it once a day.");
  await expect(card.getByTestId("price-watch-price")).toContainText("$24.99");
  await expect(card.getByTestId("price-watch-price")).toContainText("In stock at store.fixture.test");
  await expect(card.getByTestId("price-watch-paid")).toContainText("$21.99");
  await expect(card.getByTestId("price-watch-checked")).toHaveText("just now");
  await expect(card.getByText("On sale")).toHaveCount(0);
  expect(saleWatch(productId)).toMatchObject({ status: "ok", priceCents: 2499, currency: "USD", available: true, saleFromCents: null, lowestCents: 2499 });

  // 2. Check now again at once: the 10-minute limit.
  await checkNow(page);
  await expect(card.getByRole("alert")).toContainText("Checked a moment ago. Try again in");

  // 3. A day later the store drops it to 19.99.
  setTealPrice("drop");
  saleWatch(productId, { rewind: true });
  await page.reload();
  await checkNow(page);
  await expect(card.getByRole("status")).toHaveText(`Price drop: Salewell PETG ${color}`);
  await expect(card.getByText("On sale")).toBeVisible();
  await expect(card.getByTestId("price-watch-price")).toContainText("$19.99");
  await expect(card.getByTestId("price-watch-price")).toContainText("was $24.99");
  await expect(card.getByTestId("price-watch-lowest")).toContainText("$19.99");
  await expect(card.getByTestId("price-watch-paid")).toContainText("$21.99");
  await card.getByText("Price history", { exact: true }).click();
  await expect(card.getByRole("list", { name: "Price history" }).locator("li")).toHaveCount(2);
  expect(saleWatch(productId)).toMatchObject({ priceCents: 1999, saleFromCents: 2499, lowestCents: 1999 });
  await noSeriousAxe(page);

  // 4. Home's Staples card tags it.
  await openApp(page, "/");
  const row = page.getByTestId(`home-staple-${productId}`);
  await expect(row).toBeVisible();
  await expect(row.getByTestId("staple-on-sale")).toHaveText("On sale");

  // 5. Settings › Alerts: the sale route (push on, Discord off by default).
  await openApp(page, "/settings");
  await expect(page.getByText("A staple's price dropped or it's back in stock")).toBeVisible();
});

test("stores SPOOLROOM can't read, a store that says too many requests, and a staple without a link", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 390, height: 844 });

  // The price is only in the page's text: never guessed.
  const grey = ensureProduct({ brandName: "Salewell", line: null, material: "PLA", colorName: `Sale Grey ${suffix}`, storeHex: "#808080", netWeightG: 1000, storeUrl: SALE_LINKS.grey });
  saleWatch(grey, { staple: true, reset: true });
  await openApp(page, `/catalog/${grey}`);
  const card = page.getByTestId("price-watch");
  await checkNow(page);
  await expect(card.getByRole("alert")).toContainText("Can't watch this store: The store page has no price SPOOLROOM can read.");
  await expect(card.getByTestId("price-watch-cant")).toContainText("Can't watch this store");
  await expect(card.getByTestId("price-watch-price")).toHaveCount(0);
  expect(saleWatch(grey)).toMatchObject({ status: "unreadable", priceCents: null });
  await noSeriousAxe(page);

  // 429: left alone for a day, no price shown.
  const ember = ensureProduct({ brandName: "Salewell", line: null, material: "PLA", colorName: `Sale Ember ${suffix}`, storeHex: "#C0392B", netWeightG: 1000, storeUrl: SALE_LINKS.busy });
  saleWatch(ember, { staple: true, reset: true });
  await openApp(page, `/catalog/${ember}`);
  await checkNow(page);
  await expect(card.getByRole("alert")).toContainText("busy.fixture.test answered HTTP 429 (asked SPOOLROOM to stop), so the store is left alone for a day.");
  await expect(card.getByTestId("price-watch-error")).toContainText("Next try in 24 h.");
  expect(saleWatch(ember)).toMatchObject({ status: "blocked", priceCents: null });

  // No store link: say how to fix it.
  const plain = ensureProduct({ brandName: "Salewell", line: null, material: "PLA", colorName: `Sale Plain ${suffix}`, storeHex: "#EEEEEE", netWeightG: 1000, storeUrl: null });
  saleWatch(plain, { staple: true, reset: true });
  await openApp(page, `/catalog/${plain}`);
  await expect(card).toContainText("Add a store link to watch the price.");
  await expect(card.getByRole("link", { name: "Edit the product" })).toHaveAttribute("href", `/catalog/${plain}/edit`);
  await expect(card.getByRole("button", { name: "Check now" })).toHaveCount(0);
});
