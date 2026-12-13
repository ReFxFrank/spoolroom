import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { ROOT_DIR } from "./env.mjs";
import { openApp } from "./support/app";
import { printHistory } from "./support/seed";

// Print history: prints seeded through the app's own booking (printHistory op) on two printers
// known only by serial, so the Phase 5 specs and their fake Bambu account are untouched. Checks the
// list (names incl. CJK, swatches, grams, cost, running, filters, search), a print's page (per spool
// lines with the booking's own reasons and cost), the per-model view, the spool page and Stats.
// E2E_DESIGN_SHOTS=1 also writes phone screenshots (light and dark) to e2e/.design-review/prints/.

const SHOTS = process.env.E2E_DESIGN_SHOTS === "1" ? path.join(ROOT_DIR, "e2e", ".design-review", "prints") : null;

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

test("print history: list, a print, models, the spool page and Stats", async ({ page }) => {
  test.setTimeout(90_000);
  const h = printHistory();
  const onP1s = `/prints?printer=${h.serials.p1s}`;

  // More lists Prints.
  await openApp(page, "/more");
  await page.getByRole("navigation", { name: "More" }).getByRole("link", { name: "Prints", exact: true }).click();
  await expect(page).toHaveURL(/\/prints$/);
  await expect(page.getByRole("heading", { name: "Prints", level: 1 })).toBeVisible();

  // The list: newest first, CJK name, swatches with name and hex, grams and cost.
  const rows = page.getByTestId("print-row");
  const pod = rows.filter({ has: page.locator(`a[href="/prints/${h.jobs.pod1}"]`) });
  await expect(pod.getByTestId("print-name")).toHaveText("Dry Pod Holder");
  await expect(pod).toContainText("Finished");
  await expect(pod).toContainText("History White");
  await expect(pod).toContainText("#F4F4F0");
  await expect(pod).toContainText("History Teal");
  await expect(pod.getByTestId("print-grams")).toHaveText("140 g");
  await expect(pod.getByTestId("print-cost")).toHaveText("$3.60");

  const cjk = rows.filter({ has: page.locator(`a[href="/prints/${h.jobs.cjk}"]`) });
  await expect(cjk.getByTestId("print-name")).toHaveText("龙猫 摆件");
  await expect(cjk).toContainText("Failed or cancelled");
  await expect(cjk.getByTestId("print-grams")).toHaveText("15 g");
  await expect(cjk.getByTestId("print-cost")).toHaveText("No price");

  const running = rows.filter({ has: page.locator(`a[href="/prints/${h.jobs.running}"]`) });
  await expect(running).toContainText("Printing 35%");
  await expect(running.getByTestId("print-cost")).toHaveText("printing");
  await expect(running).toContainText("History Teal");
  await shots(page, "prints");

  // Filters live in the URL: result, printer, and a search on the name (CJK too).
  await page.goto(`${onP1s}&result=failed`);
  await expect(rows).toHaveCount(0);
  await page.goto(`/prints?printer=${h.serials.p2s}&result=failed`);
  await expect(rows).toHaveCount(1);
  await expect(rows.first().getByTestId("print-name")).toHaveText("龙猫 摆件");
  await page.goto("/prints");
  await page.getByLabel("Search prints by name").fill("龙猫");
  await page.getByLabel("Search prints by name").press("Enter");
  await expect(page).toHaveURL(/q=/);
  await expect(rows).toHaveCount(1);
  await page.goto(onP1s);
  await expect(page.getByRole("group", { name: "Printer" }).getByRole("link", { name: h.serials.p1s })).toHaveAttribute("aria-current", "true");
  await expect(rows).toHaveCount(2);

  // A print's page: one line per spool, the spool code links to the spool, cost per line.
  await page.goto(`/prints/${h.jobs.pod1}`);
  await expect(page.getByRole("heading", { name: "Dry Pod Holder", level: 1 })).toBeVisible();
  await expect(page.getByTestId("print-total")).toHaveText("140 g · $3.60");
  const lines = page.getByTestId("print-line");
  await expect(lines).toHaveCount(2);
  const whiteLine = lines.filter({ hasText: "History White" });
  await expect(whiteLine.getByTestId("print-line-grams")).toHaveText("100 g");
  await expect(whiteLine.getByTestId("print-line-cost")).toHaveText("$3.00");
  await expect(whiteLine).toContainText("Booked");
  await expect(whiteLine).toContainText("Bambu Lab PLA Basic");
  const tealLine = lines.filter({ hasText: "History Teal" });
  await expect(tealLine.getByTestId("print-line-cost")).toHaveText("$0.60");
  await expect(tealLine).toContainText("Overture PETG");
  await shots(page, "print-detail");
  await whiteLine.getByRole("link", { name: h.spools.white.code }).click();
  await expect(page).toHaveURL(new RegExp(`/inventory/${h.spools.white.code}$`));

  // The spool page lists the prints that used it.
  const spoolPrints = page.getByTestId("spool-prints");
  await expect(spoolPrints.getByTestId("spool-print")).toHaveCount(2);
  await expect(spoolPrints.getByTestId("spool-print").first()).toContainText("100 g");
  await expect(spoolPrints.getByTestId("spool-print").first()).toContainText("$3.00");

  // A failed print: scaled by progress, the booking's own note, no price.
  await page.goto(`/prints/${h.jobs.cjk}`);
  const failedLine = page.getByTestId("print-line");
  await expect(failedLine.getByTestId("print-line-grams")).toHaveText("15 g");
  await expect(failedLine.getByTestId("print-line-reason")).toContainText("50% of 30 g, print failed");
  await expect(failedLine.getByTestId("print-line-cost")).toHaveText("No price");
  await expect(page.getByTestId("print-unpriced")).toBeVisible();

  // Running: no grams or cost yet.
  await page.goto(`/prints/${h.jobs.running}`);
  await expect(page.getByTestId("print-notice")).toContainText("Printing now");
  await expect(page.getByTestId("print-total")).toHaveCount(0);

  // By model: the two Dry Pod Holder prints group (trailing space ignored).
  await page.goto("/prints");
  await page.getByRole("link", { name: "By model" }).click();
  await expect(page).toHaveURL(/\/prints\/models$/);
  const model = page.getByTestId("model-card").filter({ has: page.getByRole("heading", { name: "Dry Pod Holder" }) });
  await expect(model.getByTestId("model-count")).toHaveText("2 prints");
  await expect(model.getByTestId("model-grams")).toHaveText("160 g");
  await expect(model.getByTestId("model-cost")).toHaveText("$4.20");
  await expect(model).toContainText("100%");
  await expect(model).toContainText("$2.10 per print");
  await page.getByRole("link", { name: "Most filament" }).click();
  await expect(page).toHaveURL(/sort=grams/);
  await shots(page, "prints-models");

  // Stats: a small Prints card for the range.
  await page.goto("/stats");
  await expect(page.getByTestId("stats-prints")).toBeVisible();
  expect(Number(await page.getByTestId("stats-prints-count").textContent())).toBeGreaterThanOrEqual(4);
});
