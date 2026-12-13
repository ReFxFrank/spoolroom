import fs from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ROOT_DIR } from "./env.mjs";
import { openApp } from "./support/app";
import { addSpools, ensureProduct } from "./support/seed";

// Phase 6 gate (shopping list + in-app alert): a staple with a minimum of 1 sealed spool drops below
// it when its last sealed spool is opened; right after that write the item is on the shopping list
// with its store link and the alert badge shows. Then a manual item is added and the list is copied
// as text. Push and Discord aren't configured in e2e (the alert records them as skipped).

const suffix = Date.now().toString(36);
const COLOR = `Shop Teal ${suffix}`;
const TITLE = `Shopwell PLA ${COLOR}`;
const STORE = `https://store.example.test/pla-teal-${suffix}`;
const GLUE = `Glue sticks ${suffix}`;

function visibleBadge(page: Page) {
  return page.getByTestId("nav-badge").filter({ visible: true });
}

test("a staple's last sealed spool opened: list item and badge; add a manual item; copy as text", async ({ page, context }) => {
  test.setTimeout(60_000);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const productId = ensureProduct({ brandName: "Shopwell", line: null, material: "PLA", colorName: COLOR, storeHex: "#1E8C93", netWeightG: 1000, storeUrl: STORE });
  const [spool] = addSpools(productId, 1);

  // 1. Mark the product as a staple (default: keep at least 1 sealed).
  await openApp(page, `/catalog/${productId}`);
  await page.getByRole("button", { name: "Mark as staple" }).click();
  await expect(page.getByRole("heading", { name: "Staple", exact: true })).toBeVisible();
  await expect(page.getByTestId("staple-form").locator('input[name="minSealed"]')).toHaveValue("1");

  // Nothing is low yet: the product isn't on the list.
  await openApp(page, "/shopping");
  await expect(page.getByText(TITLE)).toHaveCount(0);

  // 2. Open its last sealed spool.
  await openApp(page, `/inventory/${spool.code}`);
  await page.getByRole("button", { name: "Mark opened", exact: true }).first().click();
  await expect(page.getByRole("button", { name: "Mark opened", exact: true })).toHaveCount(0);

  // 3. The in-app badge shows (fetched on the next screen), before anyone opened the list.
  await openApp(page, "/");
  await expect(visibleBadge(page)).toBeVisible();

  // 4. The item is on the list with its store link, and the alert is listed.
  await openApp(page, "/shopping");
  const item = page.getByTestId("shopping-items").locator("li").filter({ hasText: TITLE });
  await expect(item).toBeVisible();
  await expect(item.getByText("Staple", { exact: true })).toBeVisible();
  await expect(item.locator("[data-picture]")).toBeVisible();
  await expect(item.getByText("0 sealed, 1 in use · keep 1")).toBeVisible();
  await expect(item.getByRole("link", { name: /Store/ })).toHaveAttribute("href", STORE);
  await expect(page.getByTestId("alerts-list")).toContainText(`Low stock: ${TITLE}`);
  // Seeing the list clears the badge.
  await expect(visibleBadge(page)).toHaveCount(0);

  // 5. Add a manual item with a quantity of 2.
  await page.getByLabel("What to buy").fill(GLUE);
  await page.getByRole("button", { name: "Increase" }).click();
  await page.getByRole("button", { name: "Add to list" }).click();
  const glue = page.getByTestId("shopping-items").locator("li").filter({ hasText: GLUE });
  await expect(glue).toBeVisible();
  await expect(glue.getByTestId("shopping-qty")).toHaveText("2");

  // 6. Copy as text: both lines, with the store link.
  await page.getByRole("button", { name: "Copy as text" }).click();
  const fallback = page.locator("#shopping-copy-text");
  await expect(page.getByText(/^Copied \d+ items?$/).or(fallback)).toBeVisible();
  const raw = (await fallback.count()) > 0 ? await fallback.inputValue() : await page.evaluate(() => navigator.clipboard.readText());
  // The OS clipboard may hand back CRLF line ends and padding; compare lines, not bytes.
  const text = raw.split(/\r?\n/).map((l) => l.trim()).join("\n");
  expect(text.split("\n")[0]).toBe("SPOOLROOM shopping list");
  expect(text).toContain(`- 1 × ${TITLE}: ${STORE}`);
  expect(text).toContain(`- 2 × ${GLUE}`);

  // 7. Tick the glue off and clear it: it leaves the list; the staple stays until restocked.
  await glue.getByRole("checkbox", { name: `Ticked off: ${GLUE}` }).check();
  await expect(page.getByTestId("shopping-items").locator(`li[data-checked="1"]`).filter({ hasText: GLUE })).toBeVisible();
  await page.getByRole("button", { name: /^Clear ticked/ }).click();
  await expect(glue).toHaveCount(0);
  await expect(item).toBeVisible();
});

// Low-stock rules by grams: "remind me under 500 g" on a staple with no sealed-count limit. Weighing
// its only spool down to 320 g puts it on the shopping list ("320 g of 500 g") and opens the alert.
// Phone-sized; with E2E_DESIGN_SHOTS=1 it also saves the rule editor and the item for design review.
test("a grams rule: weigh a spool under 500 g, see the shopping item and the alert", async ({ page }) => {
  test.setTimeout(60_000);
  const color = `Grams Charcoal ${suffix}`;
  const title = `Gramwell PLA Matte ${color}`;
  const shots = process.env.E2E_DESIGN_SHOTS === "1" ? path.join(ROOT_DIR, "e2e", ".design-review", "grams") : null;
  if (shots) fs.mkdirSync(shots, { recursive: true });
  await page.setViewportSize({ width: 390, height: 844 });
  const productId = ensureProduct({ brandName: "Gramwell", line: "PLA Matte", material: "PLA", colorName: color, storeHex: "#3B3B3B", netWeightG: 1000, storeUrl: null });
  const [spool] = addSpools(productId, 1, "open");

  // 1. Mark as staple, then: no sealed limit, remind me under 500 g.
  await openApp(page, `/catalog/${productId}`);
  await page.getByRole("button", { name: "Mark as staple" }).click();
  const form = page.getByTestId("staple-form");
  await expect(form.getByRole("heading", { name: "Staple", exact: true })).toBeVisible();
  await expect(form).toContainText("A staple is a filament you always want on the shelf.");
  await form.getByLabel("Keep at least").fill("0");
  await form.getByLabel("Remind me under").fill("500");
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await expect(form.getByTestId("staple-rule")).toHaveText("Remind me under 500 g.");
  await expect(form.getByTestId("staple-now")).toContainText("1,000 g on hand");
  // Not low yet: not on the list.
  await openApp(page, "/shopping");
  await expect(page.getByText(title)).toHaveCount(0);

  // 2. Weigh the spool: 520 g on the scale with a 200 g empty spool = 320 g left.
  await openApp(page, `/inventory/${spool.code}`);
  await page.getByRole("region", { name: "Remaining and actions" }).getByRole("button", { name: "Weigh in" }).click();
  const weigh = page.getByRole("dialog", { name: `Weigh ${spool.code}` });
  const empty = weigh.getByRole("textbox", { name: /^Empty spool weight/ });
  await empty.fill("200");
  await weigh.getByLabel("Scale reading").fill("520");
  await weigh.getByRole("button", { name: "Save weigh-in" }).click();
  await expect(weigh).toBeHidden();

  // 3. The product page says it's low; the list has the item with the grams; the alert is listed.
  await openApp(page, `/catalog/${productId}`);
  await expect(form.getByTestId("staple-now")).toContainText("Low now:");
  await expect(form.getByTestId("staple-now")).toContainText("320 g on hand");
  if (shots) await form.screenshot({ path: path.join(shots, "rule-editor-phone.png") });
  await openApp(page, "/shopping");
  const item = page.getByTestId("shopping-items").locator("li").filter({ hasText: title });
  await expect(item).toBeVisible();
  await expect(item.getByText("320 g of 500 g")).toBeVisible();
  await expect(item.getByTestId("shopping-qty")).toHaveText("1");
  await expect(page.getByTestId("alerts-list")).toContainText(`Low stock: ${title}`);
  await expect(page.getByTestId("alerts-list")).toContainText("320 g left, under your 500 g");
  if (shots) {
    await item.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await item.screenshot({ path: path.join(shots, "shopping-item-phone.png") });
    await page.screenshot({ path: path.join(shots, "shopping-phone.png"), fullPage: true });
  }
});

// Any-brand staples (staple groups): "any PLA Matte <color>, whichever brand: keep 2 sealed". Two
// brands with different hexes count together; the shopping item suggests the one bought last with
// its store link and lists the other; the rule is edited from the item and removed. Phone-sized;
// axe-checked in light and dark; with E2E_DESIGN_SHOTS=1 it saves the Staples card and the editor.
test("an any-brand staple: two brands count together, the list suggests the one bought last", async ({ page }) => {
  test.setTimeout(90_000);
  const color = `Any Charcoal ${suffix}`;
  const storeA = `https://store.example.test/anywell-${suffix}`;
  const storeB = `https://store.example.test/otherbrand-${suffix}`;
  const groupTitle = `PLA Matte ${color} · any brand`;
  const shots = process.env.E2E_DESIGN_SHOTS === "1" ? path.join(ROOT_DIR, "e2e", ".design-review", "staple-groups") : null;
  if (shots) fs.mkdirSync(shots, { recursive: true });
  await page.setViewportSize({ width: 390, height: 844 });
  // Bambu-style catalog naming (PLA + line PLA Matte) and a third-party product typed as "PLA Matte",
  // same color name in another case, another hex and a 750 g spool.
  const a = ensureProduct({ brandName: "Anywell", line: "PLA Matte", material: "PLA", colorName: color, storeHex: "#111111", netWeightG: 1000, storeUrl: storeA });
  const b = ensureProduct({ brandName: "Otherbrand", line: null, material: "PLA Matte", colorName: color.toLowerCase(), storeHex: "#2B2B2D", netWeightG: 750, storeUrl: storeB });
  addSpools(a, 1, "sealed");
  addSpools(b, 1, "open"); // bought last

  // 1. From product A's page: also keep any brand, 2 sealed.
  await openApp(page, `/catalog/${a}`);
  const card = page.getByTestId("any-brand-card");
  await card.getByText(`Also keep any brand of PLA Matte ${color}`).click();
  await card.getByLabel("Keep at least").fill("2");
  await card.getByRole("button", { name: "Keep any brand stocked" }).click();
  await expect(card.getByRole("heading", { name: `Any brand of PLA Matte ${color}` })).toBeVisible();
  await expect(card.getByTestId("any-brand-rule")).toHaveText("Keep 2 sealed, counting 2 products from 2 brands.");
  await expect(card.getByTestId("any-brand-now")).toContainText("Low now: 1 sealed · 1 in use · 1,750 g on hand");
  const groupHref = await card.getByRole("link", { name: "Matching products" }).getAttribute("href");
  const groupId = Number(groupHref?.split("/").pop());
  expect(groupId).toBeGreaterThan(0);

  // 2. Home's Staples card shows it with the swatch of the product bought last (name and hex).
  await openApp(page, "/");
  const row = page.getByTestId(`home-staple-group-${groupId}`);
  await expect(row).toContainText(`PLA Matte ${color} · any brand`);
  await expect(row).toContainText("Low");
  await expect(row).toContainText("#2B2B2D");
  await expect(row).toContainText("Rule: keep 2");
  if (shots) {
    const staples = page.getByTestId("home-staples");
    await staples.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await staples.screenshot({ path: path.join(shots, "home-staples-card-phone.png") });
  }

  // 3. The shopping list: one item for the group, suggesting Otherbrand (bought last) with its link.
  await openApp(page, "/shopping");
  const item = page.getByTestId("shopping-items").locator("li").filter({ hasText: groupTitle });
  await expect(item).toBeVisible();
  await expect(item.getByText("1 sealed, 1 in use · keep 2")).toBeVisible();
  await expect(item.getByTestId("shopping-suggestion")).toContainText(`Buy: Otherbrand PLA Matte ${color.toLowerCase()} (bought last)`);
  await expect(item.getByTestId("shopping-suggestion")).toContainText(`Also fits: Anywell PLA Matte ${color}`);
  await expect(item.getByRole("link", { name: /^Store/ })).toHaveAttribute("href", storeB);
  await expect(item.getByTestId("shopping-qty")).toHaveText("1");
  await expect(page.getByTestId("alerts-list")).toContainText(`Low stock: ${groupTitle}`);
  if (shots) {
    await item.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await item.screenshot({ path: path.join(shots, "shopping-item-phone.png") });
  }

  // 4. Edit the rule from the item: its page lists both products; keep 1 -> not low, item gone.
  await item.getByRole("link", { name: "Edit any-brand rule" }).click();
  await expect(page).toHaveURL(new RegExp(`/staples/${groupId}$`));
  await expect(page.getByRole("heading", { level: 1, name: `PLA Matte ${color}` })).toBeVisible();
  const products = page.getByTestId("group-products");
  await expect(products.locator("li")).toHaveCount(2);
  await expect(products.locator("li").first()).toContainText("Bought last");
  await expect(products.locator("li").first()).toContainText("Otherbrand");
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    // Reload so axe sees the page drawn in this scheme, not mid-switch.
    await page.reload();
    await page.waitForLoadState("networkidle");
    const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.nodes.map((n) => `${n.target.join(" ")} ${n.failureSummary ?? ""}`).join(" | ")}`)).toEqual([]);
    if (shots) await page.screenshot({ path: path.join(shots, `rule-editor-phone-${scheme}.png`), fullPage: true });
  }
  await page.emulateMedia({ colorScheme: "light" });
  const form = page.getByTestId("staple-group-form");
  await form.getByLabel("Keep at least").fill("1");
  await form.getByLabel("Remind me under").fill("500");
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByTestId("group-now")).toHaveText("Now: 1 sealed · 1 in use · 1,750 g on hand");
  await openApp(page, "/shopping");
  await expect(page.getByTestId("shopping-items").locator("li").filter({ hasText: groupTitle })).toHaveCount(0);

  // 5. The product page shows the rule too; remove it from its own page (back to Home, row gone).
  await openApp(page, `/catalog/${b}`);
  await expect(page.getByTestId("any-brand-rule")).toHaveText("Keep 1 sealed · remind me under 500 g, counting 2 products from 2 brands.");
  if (shots) {
    const anyBrand = page.getByTestId("any-brand-card");
    await anyBrand.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await anyBrand.screenshot({ path: path.join(shots, "product-any-brand-card-phone.png") });
  }
  await openApp(page, `/staples/${groupId}`);
  await page.getByRole("button", { name: "Remove any-brand rule" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId(`home-staple-group-${groupId}`)).toHaveCount(0);
});
