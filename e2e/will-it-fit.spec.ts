import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { ROOT_DIR } from "./env.mjs";
import { openApp } from "./support/app";
import { willItFit } from "./support/seed";

// "Will it fit?": the "Fit Bracket" prints (seeded through the app's own booking on a serial-only
// printer) checked against a hand-made printer's loaded spools. The reference is the newest
// finished print (100 g Bambu Fit White + 40 g Overture Fit Teal), not the newer failed one; the
// third-party Sunlu Fit White stands in for the white (same type and color name), the teal is short
// and a shelf spool is suggested. E2E_DESIGN_SHOTS=1 also writes phone screenshots (light and dark)
// to e2e/.design-review/will-it-fit/.

const SHOTS = process.env.E2E_DESIGN_SHOTS === "1" ? path.join(ROOT_DIR, "e2e", ".design-review", "will-it-fit") : null;

async function shots(page: Page, name: string) {
  if (!SHOTS) return;
  const size = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    await page.waitForLoadState("networkidle");
    await page.screenshot({ path: path.join(SHOTS, `${name}-phone-${scheme}.png`), fullPage: true, animations: "disabled" });
  }
  await page.emulateMedia({ colorScheme: "light" });
  if (size) await page.setViewportSize(size);
}

test("will it fit: from a model, a print and the picker", async ({ page }) => {
  test.setTimeout(90_000);
  const fit = willItFit();

  // From Prints by model.
  await openApp(page, "/prints/models");
  const model = page.getByTestId("model-card").filter({ has: page.getByRole("heading", { name: "Fit Bracket", exact: true }) });
  await model.getByTestId("model-fit").click();
  await expect(page).toHaveURL(/\/prints\/fit\?model=fit(\+|%20)bracket$/);
  await expect(page.getByRole("heading", { name: "Will it fit?", level: 1 })).toBeVisible();
  await expect(page.getByTestId("fit-model-name")).toHaveText("Fit Bracket");

  // The newest finished print, not the newer failed one; the margin is said on screen.
  const reference = page.getByTestId("fit-reference");
  await expect(reference).toContainText("140 g");
  await expect(page.getByTestId("fit-reference-link")).toHaveAttribute("href", `/prints/${fit.jobs.reference}`);
  await expect(page.getByTestId("fit-margin")).toContainText("+5 % margin");
  await expect(reference).toContainText("SPOOLROOM’s estimate");

  const bench = page.getByTestId("fit-printer").filter({ has: page.getByRole("heading", { name: fit.printerName }) });
  await expect(bench.getByTestId("fit-printer-verdict")).toHaveText("Doesn’t fit as loaded");
  const needs = bench.getByTestId("fit-need");
  await expect(needs).toHaveCount(2);

  // White: the third-party Sunlu spool with the same type and color name covers it.
  const white = needs.filter({ hasText: "Fit White" });
  await expect(white).toContainText("#FAFAFA");
  await expect(white.getByTestId("fit-need-verdict")).toHaveText("Fits");
  await expect(white.getByTestId("fit-need-grams")).toHaveText("Needs 105 g (100 g + margin)");
  await expect(white.getByTestId("fit-need-spool")).toContainText(fit.spools.loadedWhite.code);
  await expect(white.getByTestId("fit-need-spool")).toContainText("300 g left");
  await expect(white.getByTestId("fit-need-spool")).toContainText("same type and color, Sunlu");

  // Teal: 20 g loaded for 42 g needed; the shelf spool is suggested with its grams and place.
  const teal = needs.filter({ hasText: "Fit Teal" });
  await expect(teal).toContainText("#119988");
  await expect(teal.getByTestId("fit-need-verdict")).toHaveText("Short by 22 g");
  await expect(teal.getByTestId("fit-need-spool")).toContainText(fit.spools.loadedTeal.code);
  await expect(teal.getByTestId("fit-suggestion").filter({ hasText: fit.spools.shelfTeal.code })).toHaveText(`Load ${fit.spools.shelfTeal.code} (1,000 g, Fit Shelf)`);
  await shots(page, "will-it-fit");

  // Without the margin: the exact grams.
  await page.getByRole("link", { name: "Check without the margin" }).click();
  await expect(page).toHaveURL(/margin=off/);
  await expect(teal.getByTestId("fit-need-verdict")).toHaveText("Short by 20 g");
  await expect(white.getByTestId("fit-need-grams")).toHaveText("Needs 100 g");

  // A suggestion opens the spool.
  await teal.getByTestId("fit-suggestion").filter({ hasText: fit.spools.shelfTeal.code }).click();
  await expect(page).toHaveURL(new RegExp(`/inventory/${fit.spools.shelfTeal.code}$`));

  // From a print's page (the failed one leads to the same model).
  await page.goto(`/prints/${fit.jobs.failed}`);
  await page.getByTestId("print-fit").click();
  await expect(page).toHaveURL(/\/prints\/fit\?model=fit(\+|%20)bracket$/);
  await expect(page.getByTestId("fit-reference-link")).toHaveAttribute("href", `/prints/${fit.jobs.reference}`);

  // The picker: search, then a model never printed to the end shows nothing guessed.
  await page.getByRole("link", { name: "Pick another model" }).click();
  await expect(page).toHaveURL(/\/prints\/fit$/);
  await page.getByLabel("Search models by name").fill("never done");
  await page.getByLabel("Search models by name").press("Enter");
  await expect(page).toHaveURL(/q=never/);
  const choice = page.getByTestId("fit-model").filter({ hasText: "Fit Never Done" });
  await expect(choice).toContainText("not printed to the end yet");
  await shots(page, "will-it-fit-picker");
  await choice.click();
  await expect(page.getByTestId("fit-unknown")).toContainText("Not printed to the end yet, so the grams aren’t known");
  await expect(page.getByTestId("fit-printer")).toHaveCount(0);
});
