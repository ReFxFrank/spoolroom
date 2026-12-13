import path from "node:path";
import { expect, test } from "@playwright/test";
import { ROOT_DIR } from "./env.mjs";
import { openApp } from "./support/app";
import { ensurePurchase, ensureProduct, spoolsOfProduct } from "./support/seed";

// Reorder flow: a past purchase (Bambu Lab + a Shopify-style third party + one with no store link)
// becomes a Reorder screen grouped by store. The links are asserted, never opened (no network to
// real stores). "I placed the order" records a purchase with ordered spools; before it nothing is.

const sfx = Date.now().toString(36);
const BAMBU_A_URL = "https://us.store.bambulab.com/products/pla-basic-filament?id=41195746295944";
const BAMBU_B_URL = "https://us.store.bambulab.com/products/pla-matte?id=40475105460360";
const SHOP_HOST = `reorder-${sfx}.example.test`;
const SHOP_URL = `https://${SHOP_HOST}/products/teal-pla?variant=1234567890`;
const SHOTS = path.join(ROOT_DIR, "e2e", ".design-review", "reorder");

test("reorder a past Bambu + third-party purchase: links per store, then 'I placed the order'", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const jade = ensureProduct({ brandName: "Bambu Lab", line: "PLA Basic", material: "PLA", colorName: `Jade ${sfx}`, storeHex: "#00AE42", netWeightG: 1000, storeUrl: BAMBU_A_URL, bambuColorCode: "10601" });
  const ivory = ensureProduct({ brandName: "Bambu Lab", line: "PLA Matte", material: "PLA", colorName: `Ivory ${sfx}`, storeHex: "#F4EEE2", netWeightG: 1000, storeUrl: BAMBU_B_URL });
  const teal = ensureProduct({ brandName: "Reorderco", line: null, material: "PLA", colorName: `Teal ${sfx}`, storeHex: "#2A9D8F", netWeightG: 1000, storeUrl: SHOP_URL });
  const grey = ensureProduct({ brandName: "Reorderco", line: null, material: "PETG", colorName: `Grey ${sfx}`, storeHex: "#8A8D8F", netWeightG: 1000 });
  const purchaseId = ensurePurchase(`Reorder shop ${sfx}`, `RO-${sfx}-0`, [
    { productId: jade, quantity: 2, pricePaidCents: 1999 },
    { productId: ivory, quantity: 1, pricePaidCents: 2199 },
    { productId: teal, quantity: 2, status: "open", pricePaidCents: 1800 },
    { productId: grey, quantity: 1 },
  ]);
  const before = { jade: spoolsOfProduct(jade).length, teal: spoolsOfProduct(teal).length };

  // From the Purchases list row.
  await openApp(page, "/purchases");
  await page.getByRole("link", { name: `Reorder Reorder shop ${sfx} RO-${sfx}-0` }).filter({ visible: true }).click();
  await expect(page).toHaveURL(new RegExp(`/reorder\\?purchase=${purchaseId}$`));
  await expect(page.getByRole("heading", { level: 1 })).toContainText(`Reorder Reorder shop ${sfx}`);

  // Bambu: no cart link, each line keeps its exact page, quantity shown.
  const bambu = page.getByTestId("reorder-store").filter({ has: page.getByRole("heading", { name: "Bambu Lab US store" }) });
  await expect(bambu.getByTestId("open-cart")).toHaveCount(0);
  const bambuLinks = bambu.getByTestId("open-page");
  await expect(bambuLinks).toHaveCount(2);
  await expect(bambuLinks.nth(0)).toHaveAttribute("href", BAMBU_A_URL);
  await expect(bambuLinks.nth(1)).toHaveAttribute("href", BAMBU_B_URL);
  await expect(bambuLinks.nth(0)).toContainText("add 2");
  await expect(bambu.getByText(`Jade ${sfx}`).first()).toBeVisible();
  await expect(bambu.getByText("2 sealed")).toBeVisible();

  // Shopify-style third party: one cart link for the store.
  const shop = page.getByTestId("reorder-store").filter({ has: page.getByRole("heading", { name: SHOP_HOST }) });
  await expect(shop.getByTestId("open-cart")).toHaveAttribute("href", `https://${SHOP_HOST}/cart/1234567890:2`);
  await shop.getByRole("button", { name: "Increase" }).click();
  await expect(shop.getByTestId("open-cart")).toHaveAttribute("href", `https://${SHOP_HOST}/cart/1234567890:3`);
  await shop.getByRole("button", { name: "Decrease" }).click();

  // No link: honest text and a way to add one.
  const none = page.getByTestId("reorder-nolink");
  await expect(none).toContainText(`Grey ${sfx}`);
  await expect(none.getByText("No store link.")).toBeVisible();
  await expect(none.getByRole("link", { name: "Add one on the product page" })).toHaveAttribute("href", `/catalog/${grey}/edit`);

  // 0 leaves a line out (and out of the links).
  await bambu.getByRole("spinbutton", { name: new RegExp(`Amount of Bambu Lab PLA Matte Ivory ${sfx}`) }).fill("0");
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("reorder-leftout")).toContainText(`Ivory ${sfx}`);
  await expect(bambu.getByTestId("open-page")).toHaveCount(1);

  await page.screenshot({ path: path.join(SHOTS, "reorder-top-phone.png"), fullPage: false });
  await page.getByTestId("reorder-place").scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(SHOTS, "reorder-place-phone.png"), fullPage: true });

  // Nothing is recorded yet.
  expect(spoolsOfProduct(jade).length).toBe(before.jade);

  // "I placed the order".
  const place = page.getByTestId("reorder-place");
  await place.getByLabel("Order number").fill(`RO-${sfx}-1`);
  await place.getByLabel(/Order total/).fill("77.50");
  await page.getByTestId("place-order").click();
  const done = page.getByTestId("reorder-done");
  await expect(done).toContainText("Order recorded");
  await expect(done).toContainText("5 spools are on order now"); // jade 2 + teal 2 + grey 1 (ivory was left out)
  await page.screenshot({ path: path.join(SHOTS, "reorder-done-phone.png") });

  const jadeSpools = spoolsOfProduct(jade);
  expect(jadeSpools.length).toBe(before.jade + 2);
  expect(jadeSpools.filter((s) => s.status === "ordered")).toHaveLength(2);
  expect(spoolsOfProduct(teal).length).toBe(before.teal + 2);

  await done.getByRole("link", { name: "Open the order" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Reorder shop ${sfx}`);
  await expect(page.getByText("Awaiting delivery").first()).toBeVisible();
});
