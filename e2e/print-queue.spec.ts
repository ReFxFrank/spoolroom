import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { ROOT_DIR } from "./env.mjs";
import { openApp, waitForApp, waitForHydrated } from "./support/app";
import { printQueueFinish, printQueueSeed } from "./support/seed";

// Print queue: "Queue Bracket" (last finished with 100 g Bambu Queue Grey + 50 g Overture Queue
// Orange) is added from Prints by model and again from Will it fit? (2 to print), "Queue Hook"
// (never finished) from the queue's own form. Totals: grey 200 g + margin against the 120 g loaded
// = short 90 g, one spool to buy; orange 105 g against a sealed 1,000 g spool = enough. Then Add
// missing to Shopping list (once, never twice), move up, a finished synced print counting by itself,
// Printed, Print again and Home's Up next. E2E_DESIGN_SHOTS=1 also writes phone screenshots (light
// and dark) to e2e/.design-review/print-queue/.

const SHOTS = process.env.E2E_DESIGN_SHOTS === "1" ? path.join(ROOT_DIR, "e2e", ".design-review", "print-queue") : null;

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

test("print queue: add, totals, shopping list, counted prints and order", async ({ page }) => {
  test.setTimeout(120_000);
  const seed = printQueueSeed();

  // From Prints by model.
  await openApp(page, "/prints/models");
  const card = page.getByTestId("model-card").filter({ has: page.getByRole("heading", { name: "Queue Bracket", exact: true }) });
  const fromCard = card.getByTestId("add-to-queue");
  await waitForHydrated(fromCard);
  await fromCard.click();
  await expect(page.getByText("Added to the queue: Queue Bracket")).toBeVisible();

  // From Will it fit?: the same model again raises its count.
  await openApp(page, "/prints/fit?model=queue+bracket");
  const fromFit = page.getByTestId("add-to-queue");
  await waitForHydrated(fromFit);
  await fromFit.click();
  await expect(page.getByText("Already in the queue: Queue Bracket, now 2 to print")).toBeVisible();

  // A print's page offers it too.
  await openApp(page, `/prints/${seed.jobs.hook}`);
  await expect(page.getByTestId("add-to-queue")).toBeVisible();

  await openApp(page, "/queue");
  await expect(page.getByRole("heading", { name: "Print queue", level: 1 })).toBeVisible();
  const items = page.getByTestId("queue-item");
  await expect(items).toHaveCount(1);
  const bracket = items.filter({ hasText: "Queue Bracket" });
  await expect(bracket.getByTestId("queue-item-left")).toHaveText("2 to print");
  await expect(bracket.getByTestId("queue-item-grams")).toContainText("150 g per print");

  const needs = page.getByTestId("queue-need");
  await expect(needs).toHaveCount(2);
  const grey = needs.filter({ hasText: "Queue Grey" });
  await expect(grey).toContainText("#8A8D8F");
  await expect(grey.getByTestId("queue-need-verdict")).toHaveText("Short by 90 g");
  await expect(grey.getByTestId("queue-need-grams")).toHaveText("Needs 210 g (200 g + margin)");
  await expect(grey.getByTestId("queue-need-stock")).toContainText("In stock 120 g in 1 spool");
  await expect(grey.getByTestId("queue-need-stock")).toContainText("120 g loaded in printers");
  await expect(grey.getByTestId("queue-need-buy")).toHaveText("1 spool to buy");
  const orange = needs.filter({ hasText: "Queue Orange" });
  await expect(orange.getByTestId("queue-need-verdict")).toHaveText("Enough");
  await expect(orange.getByTestId("queue-need-grams")).toHaveText("Needs 105 g (100 g + margin)");
  await shots(page, "queue");

  // Add missing to Shopping list: the grey once; a second tap adds nothing.
  const addMissing = page.getByTestId("queue-add-missing");
  await waitForHydrated(addMissing);
  await addMissing.click();
  const result = page.getByTestId("queue-add-missing-result");
  await expect(result).toContainText("Added to the Shopping list: Bambu Lab PLA Basic Queue Grey × 1.");
  await addMissing.click();
  await expect(result).toContainText("Already on the list: Bambu Lab PLA Basic Queue Grey.");

  // A model never printed to the end, from the queue's own form: listed, grams not known.
  const form = page.getByTestId("queue-add-form");
  await form.getByLabel("Model").selectOption({ label: "Queue Hook" });
  await form.getByRole("button", { name: "Add to queue" }).click();
  await expect(items).toHaveCount(2);
  const hook = items.filter({ hasText: "Queue Hook" });
  await expect(hook.getByTestId("queue-item-unknown")).toHaveText("Grams not known: not printed to the end yet.");
  await expect(page.getByTestId("queue-grams-unknown")).toContainText("Queue Hook");

  // Move it up.
  await hook.getByTestId("queue-up").click();
  await expect(page.getByTestId("queue-item-name")).toHaveText(["Queue Hook", "Queue Bracket"]);

  // A finished print of the model on a synced printer counts by itself.
  printQueueFinish("Queue Bracket");
  await page.reload();
  await waitForApp(page);
  await expect(bracket.getByTestId("queue-item-left")).toHaveText("1 to print");
  await expect(bracket.getByTestId("queue-item-counted")).toContainText("1 counted from a finished print");

  // Printed by hand: off the list, under Printed; Print again brings it back.
  const printed = bracket.getByTestId("queue-printed");
  await waitForHydrated(printed);
  await printed.click();
  const done = page.getByTestId("queue-done-item").filter({ hasText: "Queue Bracket" });
  await expect(done).toBeVisible();
  await expect(items).toHaveCount(1);
  await done.getByTestId("queue-again").click();
  await expect(items).toHaveCount(2);
  await expect(bracket.getByTestId("queue-item-left")).toHaveText("1 to print");

  // Home's Up next card.
  await openApp(page, "/");
  const upNext = page.getByTestId("home-up-next");
  await expect(upNext).toContainText("Queue Hook");
  await expect(upNext).toContainText("Queue Bracket");

  // The Shopping list has the grey, once.
  await openApp(page, "/shopping");
  await expect(page.getByTestId("shopping-items").getByText("Bambu Lab PLA Basic Queue Grey", { exact: true })).toHaveCount(1);
});
