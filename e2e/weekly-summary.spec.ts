import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { openApp } from "./support/app";

// Weekly summary (the owner, 2026-12-13): "One push or Discord post every Sunday". The owner sees it in
// Settings › Alerts: the schedule in words (server time), its row in What goes where, the day and
// hour pickers, and "Send a test summary now", which shows the text on the page (push isn't
// configured in e2e). The schedule is put back afterwards. Phone-sized, axe-checked with the
// preview open (the panel; the whole page is in e2e/a11y.spec.ts).

async function noSeriousAxe(page: Page) {
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    await page.waitForTimeout(400); // let the theme switch settle (no reload: it would close the preview)
    // This panel only: the whole Settings page is covered by e2e/a11y.spec.ts.
    const axe = await new AxeBuilder({ page }).include('[data-testid="alerts-weekly"]').withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(
      axe.violations
        .filter((v) => v.impact === "serious" || v.impact === "critical")
        .map((v) => `${v.id}: ${v.nodes.map((n) => `${n.target.join(" ")} ${n.failureSummary ?? ""}`).join(" | ")}`),
    ).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: "light" });
}

test("the owner sets the weekly summary's day and hour and sends a test", async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page, "/settings#settings-alerts");
  const panel = page.getByTestId("alerts-weekly");
  await expect(panel.getByRole("heading", { name: "Weekly summary" })).toBeVisible();
  await expect(page.getByTestId("weekly-schedule")).toContainText("Sundays at 6 pm, server time. Next: Sunday");
  await expect(page.getByRole("checkbox", { name: "Push: Weekly summary" })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Discord: Weekly summary" })).not.toBeChecked();

  // Move it to Saturday 9 am, then back.
  await panel.getByLabel("Day").selectOption({ label: "Saturday" });
  await panel.getByLabel("Hour").selectOption({ label: "9 am" });
  await panel.getByRole("button", { name: "Save day and hour" }).click();
  await expect(page.getByTestId("weekly-schedule")).toContainText("Saturdays at 9 am, server time. Next: Saturday");
  await panel.getByLabel("Day").selectOption({ label: "Sunday" });
  await panel.getByLabel("Hour").selectOption({ label: "6 pm" });
  await panel.getByRole("button", { name: "Save day and hour" }).click();
  await expect(page.getByTestId("weekly-schedule")).toContainText("Sundays at 6 pm, server time.");

  // The test: push isn't set up in e2e, so the page shows the text.
  await panel.getByRole("button", { name: "Send a test summary now" }).click();
  const preview = page.getByTestId("weekly-preview");
  await expect(preview).toContainText("Your week");
  await expect(page.getByRole("region", { name: "Notifications", exact: true })).toContainText("here is the text only");
  await noSeriousAxe(page);
});
