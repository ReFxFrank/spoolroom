import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { ROOT_DIR } from "./env.mjs";
import { openApp } from "./support/app";
import { dryingInfo, ensureProduct, openSpools } from "./support/seed";

// Drying log: start a session on two spools from Inventory's bulk select, see it on Home and the
// spool page, finish it there (both spools get their dried date, history shows it), and an open
// spool left 45 days without drying is flagged on its page and under Needs drying.
// A third-party filament on purpose: nothing here needs a Bambu field.

const PRODUCT = { brandName: "Dryworks", line: null, material: "PETG", colorName: "Drying Teal", storeHex: "#1F8A8A", netWeightG: 1000 };
const OLD = { brandName: "Dryworks", line: null, material: "PETG", colorName: "Drying Plum", storeHex: "#6B2D5C", netWeightG: 1000 };
/** E2E_DESIGN_SHOTS=1: phone screenshots, light and dark, for the design review (git-ignored). */
const SHOTS = process.env.E2E_DESIGN_SHOTS === "1" ? path.join(ROOT_DIR, "e2e", ".design-review", "drying") : null;

async function shots(page: Page, route: string, name: string): Promise<void> {
  if (!SHOTS) return;
  const size = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    await openApp(page, route);
    await page.waitForLoadState("networkidle");
    await page.screenshot({ path: path.join(SHOTS, `${name}-phone-${scheme}.png`), fullPage: true, animations: "disabled" });
  }
  await page.emulateMedia({ colorScheme: "light", reducedMotion: null });
  if (size) await page.setViewportSize(size);
}

test("drying log: start on two spools, see it running, finish, history and the open-too-long flag", async ({ page }) => {
  test.setTimeout(120_000);
  const productId = ensureProduct(PRODUCT);
  const [a, b] = openSpools(productId, 2, 2);
  const [old] = openSpools(ensureProduct(OLD), 1, 45);

  // Inventory: select both spools and start drying them.
  await openApp(page, `/inventory?q=${encodeURIComponent(PRODUCT.colorName)}`);
  await page.getByRole("checkbox", { name: `Select ${a.code} ${PRODUCT.colorName}` }).check();
  await page.getByRole("checkbox", { name: `Select ${b.code} ${PRODUCT.colorName}` }).check();
  await page.getByRole("button", { name: "Dry…" }).click();
  const sheet = page.getByRole("dialog", { name: "Dry 2 spools" });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText("#1F8A8A").first()).toBeVisible();
  await sheet.getByLabel("Dryer or method").fill("Sunlu S4");
  await sheet.getByLabel("Temperature").fill("65");
  await sheet.getByLabel("Planned time").fill("8");
  await sheet.getByRole("button", { name: "Start drying" }).click();
  await expect(page.getByText(`Drying ${a.code} and ${b.code}`)).toBeVisible();
  // The cards and rows say so.
  await expect(page.getByTestId("drying-progress").first()).toHaveText(/^Drying · \d+ m of 8 h$/);

  // Home: the small "Drying now" card with both spools.
  await openApp(page, "/");
  const home = page.getByTestId("home-drying");
  await expect(home).toContainText("Drying now");
  await expect(home).toContainText(a.code);
  await expect(home).toContainText(b.code);
  await expect(home.getByTestId("drying-progress")).toHaveText(/of 8 h/);

  await shots(page, `/inventory/${a.code}`, "spool-running");

  // Spool page: the running session, with the other spool, then "Done drying".
  await openApp(page, `/inventory/${a.code}`);
  const card = page.getByTestId("spool-drying");
  const running = card.getByTestId("running-session");
  await expect(running).toContainText("65 °C");
  await expect(running).toContainText("Sunlu S4");
  await expect(running).toContainText(b.code);
  await running.getByRole("button", { name: "Done drying" }).click();
  await expect(page.getByText(`Done drying: ${a.code} and ${b.code} marked dried`)).toBeVisible();
  await expect(card.getByTestId("running-session")).toHaveCount(0);
  await expect(card.getByTestId("drying-history-item").first()).toContainText(/Dried \d+ m/);
  await expect(card.getByTestId("drying-history-item").first()).toContainText(b.code);

  const info = dryingInfo([a.code, b.code]);
  expect(info).toHaveLength(2);
  for (const s of info) {
    expect(s.driedAt).not.toBeNull();
    expect(s.sessions).toEqual([expect.objectContaining({ temperatureC: 65, method: "Sunlu S4", quick: false, endedAt: s.driedAt })]);
  }

  // The old open spool is flagged on its page and listed under Needs drying.
  await openApp(page, `/inventory/${old.code}`);
  await expect(page.getByTestId("open-too-long").first()).toHaveText("Open 45 days, not dried");
  await openApp(page, "/drying");
  const needs = page.getByTestId("needs-drying");
  await expect(needs).toContainText(old.code);
  await expect(needs).toContainText("#6B2D5C");
  await expect(needs).not.toContainText(a.code);
  await expect(page.getByTestId("drying-history")).toContainText(a.code);

  // Start one on the old spool too, so the screenshots of /drying show a running session.
  await page.getByRole("button", { name: /^Dry (it|these)/ }).click();
  const one = page.getByRole("dialog", { name: /^Dry / });
  await one.getByRole("button", { name: "Start drying" }).click();
  await expect(page.getByText(new RegExp(`Drying .*${old.code}`))).toBeVisible();
  await expect(page.getByTestId("running-session")).toContainText(old.code);
  await shots(page, "/drying", "drying");
});
