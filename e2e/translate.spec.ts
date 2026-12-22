import path from "node:path";
import { expect, test } from "@playwright/test";
import { ROOT_DIR } from "./env.mjs";
import { openApp } from "./support/app";
import { printHistory } from "./support/seed";

// Name translation: the print history seed has "龙猫 摆件" (a CJK print name). The e2e server runs
// the translation worker fast against the fake translator (SPOOLROOM_TRANSLATE_FAKE, canned title
// "Totoro Figurine"), so the English title shows up next to the original without any API call. English
// names get none. Search matches both names, models stay grouped by the original, Settings shows the
// owner switch. A phone screenshot of /prints goes to e2e/.design-review/translate/ every run.

const SHOTS = path.join(ROOT_DIR, "e2e", ".design-review", "translate");

test("a CJK print name shows its English title on Prints, models and the print page", async ({ page }) => {
  test.setTimeout(90_000);
  const h = printHistory();
  await openApp(page, "/prints");

  const rows = page.getByTestId("print-row");
  const cjk = rows.filter({ has: page.locator(`a[href="/prints/${h.jobs.cjk}"]`) });
  // The worker picks the name up within a second or two; reload until the title is there.
  await expect(async () => {
    await page.reload();
    await expect(cjk.getByTestId("print-name-english")).toContainText("Totoro Figurine", { timeout: 1500 });
  }).toPass({ timeout: 30_000 });
  await expect(cjk.getByTestId("print-name")).toHaveText("龙猫 摆件"); // the original stays
  const pod = rows.filter({ has: page.locator(`a[href="/prints/${h.jobs.pod1}"]`) });
  await expect(pod.getByTestId("print-name")).toHaveText("Dry Pod Holder");
  await expect(pod.getByTestId("print-name-english")).toHaveCount(0); // English names stay as they are

  // Phone screenshot (light), the translated name in the list.
  const size = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.waitForLoadState("networkidle");
  await page.screenshot({ path: path.join(SHOTS, "prints-phone-light.png"), fullPage: true, animations: "disabled" });
  if (size) await page.setViewportSize(size);

  // The search matches the English title as well as the original.
  await page.getByLabel("Search prints by name").fill("totoro");
  await page.getByLabel("Search prints by name").press("Enter");
  await expect(page).toHaveURL(/q=totoro/);
  await expect(rows).toHaveCount(1);
  await expect(rows.first().getByTestId("print-name")).toHaveText("龙猫 摆件");

  // The print's page: the original in the heading, the title after it.
  await page.goto(`/prints/${h.jobs.cjk}`);
  const heading = page.getByRole("heading", { level: 1 });
  await expect(heading).toContainText("龙猫 摆件");
  await expect(heading.getByTestId("print-name-english")).toContainText("Totoro Figurine");

  // By model: grouped by the original name, with its title.
  await page.goto("/prints/models");
  const card = page.getByTestId("model-card").filter({ hasText: "龙猫 摆件" });
  await expect(card).toHaveCount(1);
  await expect(card.getByTestId("print-name-english")).toContainText("Totoro Figurine");
});

test("Settings: the owner sees the translation line and its switch", async ({ page }) => {
  await openApp(page, "/settings");
  const box = page.getByTestId("translate-settings");
  await expect(box).toBeVisible();
  await expect(box).toContainText("same key and monthly limit as label photos");
  await expect(page.getByTestId("translate-enabled")).toBeChecked();
});
