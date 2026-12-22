import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { ROOT_DIR } from "./env.mjs";
import { openApp, waitForHydrated } from "./support/app";
import { projectHistory } from "./support/seed";

// Projects: prints grouped under a name. Prints seeded through the app's own booking (projectHistory
// op) on a serial-only printer. Makes a project from /projects, adds a print from its page, makes a
// second project inline on another print's page, ticks several prints on /prints into the first one,
// then checks the totals (prints, success rate, grams, cost per currency, the unpriced count, colors,
// time), the Prints filter, the list, Mark done and Delete (prints stay).
// E2E_DESIGN_SHOTS=1 also writes phone screenshots (light and dark) to e2e/.design-review/projects/.

const SHOTS = process.env.E2E_DESIGN_SHOTS === "1" ? path.join(ROOT_DIR, "e2e", ".design-review", "projects") : null;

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

test("projects: make one, add prints, totals, filter, done and delete", async ({ page }) => {
  test.setTimeout(120_000);
  const h = projectHistory();
  // Unique per run, so a retry on the same database doesn't trip "already a project".
  const tag = Date.now().toString(36).slice(-5);
  const shelves = `Garage shelves ${tag}`;
  const desk = `Desk ${tag}`;

  // More lists Projects next to Prints.
  await openApp(page, "/more");
  await page.getByRole("navigation", { name: "More" }).getByRole("link", { name: "Projects", exact: true }).click();
  await expect(page).toHaveURL(/\/projects$/);
  await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible();

  // Make a project (the form sits in "New project" once any project exists).
  const newForm = page.getByTestId("project-new-form");
  const newButton = page.getByRole("button", { name: "New project", exact: true });
  // The list loads after the heading: wait for whichever of the two this household gets.
  await expect(newForm.or(newButton)).toBeVisible();
  if (await newButton.isVisible()) await newButton.click();
  await waitForHydrated(newForm.getByRole("button", { name: "Make project" }));
  await newForm.getByLabel("Name").fill(shelves);
  await newForm.getByLabel("Note").fill("Left wall, four brackets per shelf");
  await newForm.getByRole("button", { name: "Make project" }).click();
  await expect(page).toHaveURL(/\/projects\/\d+$/);
  const projectUrl = page.url();
  const projectId = Number(projectUrl.split("/").pop());
  await expect(page.getByRole("heading", { name: shelves, level: 1 })).toBeVisible();
  await expect(page.getByRole("paragraph").filter({ hasText: "Left wall, four brackets per shelf" })).toBeVisible();
  await expect(page.getByTestId("project-total-prints")).toHaveText("0");

  // A print's page: put it in the project.
  await openApp(page, `/prints/${h.jobs.bracket}`);
  const printForm = page.getByTestId("print-project-form");
  const picker = printForm.getByLabel("Project", { exact: true });
  await waitForHydrated(picker);
  await picker.selectOption({ label: shelves });
  await printForm.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("print-project-link")).toHaveText(shelves);

  // Another print: a new project made right there.
  await openApp(page, `/prints/${h.jobs.cap}`);
  const capForm = page.getByTestId("print-project-form");
  await waitForHydrated(capForm.getByLabel("Project", { exact: true }));
  await capForm.getByLabel("Project", { exact: true }).selectOption("new");
  await capForm.getByLabel("New project name").fill(desk);
  await capForm.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("print-project-link")).toHaveText(desk);

  // The project page's "Add prints" opens Prints in select mode with the project picked; tick three
  // (the end cap moves over from the desk project) and add them.
  await page.goto(projectUrl);
  await page.getByTestId("project-add-prints").click();
  await expect(page).toHaveURL(new RegExp(`select=1&into=${projectId}`));
  const bulk = page.getByTestId("prints-bulk-form");
  await waitForHydrated(bulk.getByRole("button", { name: "Add to project" }));
  await expect(bulk.getByLabel("Add the ticked prints to")).toHaveValue(String(projectId));
  const rows = page.getByTestId("print-row");
  for (const id of [h.jobs.failed, h.jobs.cap, h.jobs.running]) {
    await rows.locator(`input[name="printIds"][value="${id}"]`).check();
  }
  await shots(page, "prints-select");
  await bulk.getByRole("button", { name: "Add to project" }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${projectId}\\?added=3$`));
  await expect(page.getByTestId("project-added")).toContainText("Added 3 prints");

  // Totals: 4 prints, 2 finished of 3 ended (the running one left out), 175 g, $3.00 (100 g + 20 g
  // Oak at 2 c/g, 40 g Slate at 1.5 c/g), the failed Fog print has no price, 4 h printed.
  await expect(page.getByTestId("project-total-prints")).toHaveText("4");
  await expect(page.getByTestId("project-total-success")).toHaveText("67%");
  await expect(page.getByTestId("project-total-grams")).toHaveText("175 g");
  await expect(page.getByTestId("project-total-cost")).toHaveText("$3.00");
  await expect(page.getByTestId("project-total-unpriced")).toHaveText("1 print without a price");
  await expect(page.getByTestId("project-total-time")).toHaveText("4 h 00 min");
  const colors = page.getByTestId("project-color");
  await expect(colors).toHaveCount(3);
  await expect(colors.nth(0)).toContainText("Project Oak");
  await expect(colors.nth(0)).toContainText("#8B5A2B");
  await expect(colors.nth(0)).toContainText("120 g");
  await expect(colors.nth(1)).toContainText("Project Slate");
  await expect(colors.nth(2)).toContainText("Project Fog");
  // Prints newest first, with result, grams and cost.
  const prints = page.getByTestId("project-print");
  await expect(prints).toHaveCount(4);
  await expect(prints.nth(0).getByTestId("project-print-name")).toHaveText("Shelf peg");
  await expect(prints.nth(0)).toContainText("Printing");
  await expect(prints.nth(1).getByTestId("project-print-name")).toHaveText("Shelf end cap");
  await expect(prints.nth(1).getByTestId("project-print-cost")).toHaveText("$0.40");
  await expect(prints.nth(2)).toContainText("Failed or cancelled");
  await expect(prints.nth(2).getByTestId("project-print-cost")).toHaveText("No price");
  await expect(prints.nth(3).getByTestId("project-print-grams")).toHaveText("140 g");
  await shots(page, "project");

  // The Prints list filtered by the project.
  await page.getByRole("link", { name: "Open these in Prints" }).click();
  await expect(page).toHaveURL(new RegExp(`/prints\\?project=${projectId}$`));
  await expect(page.getByTestId("print-row")).toHaveCount(4);
  await expect(page.getByRole("group", { name: "Project" }).getByRole("link", { name: shelves })).toHaveAttribute("aria-current", "true");

  // The list: the project with its summary; the desk project is empty now.
  await page.goto("/projects");
  const card = page.getByTestId("project-card").filter({ has: page.getByTestId("project-name").getByText(shelves, { exact: true }) });
  await expect(card.getByTestId("project-summary")).toContainText("4 prints");
  await expect(card.getByTestId("project-summary")).toContainText("67% success");
  await expect(card.getByTestId("project-summary")).toContainText("$3.00");
  await expect(card.getByTestId("project-unpriced")).toHaveText("1 print without a price");
  await expect(card).toContainText("Project Oak");
  const deskCard = page.getByTestId("project-card").filter({ has: page.getByTestId("project-name").getByText(desk, { exact: true }) });
  await expect(deskCard).toContainText("No prints yet");
  await shots(page, "projects");

  // Mark done: it moves under Done.
  await openApp(page, projectUrl);
  await waitForHydrated(page.getByRole("button", { name: "Mark done" }));
  await page.getByRole("button", { name: "Mark done" }).click();
  await expect(page.getByRole("button", { name: "Reopen" })).toBeVisible();
  await page.goto("/projects");
  await expect(page.getByRole("region", { name: "Done" }).getByTestId("project-card").filter({ hasText: shelves })).toHaveCount(1);

  // Delete the desk project: two taps; the prints stay.
  await deskCard.getByRole("link").click();
  await expect(page.getByRole("heading", { name: desk, level: 1 })).toBeVisible();
  const del = page.getByRole("button", { name: "Delete project" });
  await waitForHydrated(del);
  await del.click();
  await page.getByRole("button", { name: "Tap again to delete" }).click();
  await expect(page).toHaveURL(/\/projects\?deleted=1$/);
  await expect(page.getByTestId("project-deleted")).toBeVisible();
  await expect(page.getByTestId("project-card").filter({ hasText: desk })).toHaveCount(0);
  await page.goto(`/prints/${h.jobs.cap}`);
  await expect(page.getByRole("heading", { name: "Shelf end cap", level: 1 })).toBeVisible();
  await expect(page.getByTestId("print-project-link")).toHaveText(shelves);
});
