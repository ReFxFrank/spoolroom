import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { ROOT_DIR } from "./env.mjs";
import { openApp } from "./support/app";
import { ensureLocation, ensurePrinter, upkeepInfo } from "./support/seed";

// Hotends, build plates and maintenance: add a spare hotend, install it on a printer (added by hand,
// no printer sync needed), add SPOOLROOM's suggested jobs and mark one done with a note.

const PRINTER = "Upkeep P1S";
const SHELF = "Upkeep Shelf";
const WIPER = "Clean the nozzle wiper and purge chute";

test("add a hotend, install it, mark a maintenance job done", async ({ page }) => {
  test.setTimeout(60_000);
  const printerId = ensurePrinter(PRINTER, "P1S");
  ensureLocation(SHELF);
  const name = `Spare ${Date.now().toString(36)}`;

  // 1. Add a 0.6 mm hardened steel hotend, stored on the shelf.
  await openApp(page, "/accessories/new?kind=hotend");
  await expect(page.getByRole("heading", { name: "Add hotend or plate" })).toBeVisible();
  // Segmented control: the radio is visually hidden, its label takes the tap.
  await page.getByText("0.6 mm", { exact: true }).click();
  await expect(page.getByRole("radio", { name: "0.6 mm" })).toBeChecked();
  await page.locator('select[name="nozzleMaterial"]').selectOption("hardened_steel");
  await page.locator('select[name="locationId"]').selectOption({ label: SHELF });
  await page.locator('input[name="label"]').fill(name);
  await page.getByRole("button", { name: "Add", exact: true }).click();

  await expect(page).toHaveURL(/\/accessories$/);
  const stock = page.getByTestId("stock-hotend:0.6:hardened_steel");
  await expect(stock).toContainText(name);
  await expect(stock).toContainText(SHELF);

  // 2. Install it on the printer from the printer's card.
  const card = page.getByTestId(`installed-${printerId}`);
  await card.getByRole("link", { name: "Change the hotend on this printer" }).click();
  await expect(page).toHaveURL(/\/accessories\/install\?/);
  await page.getByRole("radio", { name: new RegExp(name) }).check();
  await page.getByRole("button", { name: `Install on ${PRINTER}` }).click();

  await expect(page).toHaveURL(/\/accessories$/);
  await expect(page.getByTestId(`installed-${printerId}`)).toContainText("0.6 mm hardened steel hotend");
  await expect(page.getByTestId(`installed-${printerId}`)).toContainText(name);
  const installed = upkeepInfo().accessories.filter((a) => a.installedPrinterId === printerId);
  expect(installed.map((a) => a.kind)).toEqual(["hotend"]);

  // 3. Maintenance: add the suggested jobs, then mark the wiper job done with a note.
  await openApp(page, "/maintenance");
  const printerCard = page.getByTestId(`maintenance-printer-${printerId}`);
  await expect(printerCard).toBeVisible();
  const suggest = printerCard.getByRole("button", { name: /Add SPOOLROOM.s suggested jobs/ });
  if (await suggest.isVisible()) {
    await suggest.click();
    await expect(suggest).toHaveCount(0);
  }
  // Jobs that aren't due yet are folded.
  await printerCard.getByRole("button", { name: /^All jobs/ }).click();
  await expect(printerCard.getByText(WIPER)).toBeVisible();
  await expect(printerCard.getByText("SPOOLROOM suggestion, not Bambu Lab's official schedule", { exact: false })).toHaveCount(0);

  const job = printerCard.locator("li").filter({ hasText: WIPER });
  await job.getByRole("button", { name: "Add a note" }).click();
  const note = `Brushed it ${Date.now().toString(36)}`;
  await job.getByRole("textbox", { name: `Note for ${WIPER}` }).fill(note);
  // A job that isn't due yet says "Done early"; a due one "Mark done" (same action).
  const markDone = new RegExp(`^(Mark done|Done early): ${WIPER}$`);
  await job.getByRole("button", { name: markDone }).click();

  const history = page.getByTestId("maintenance-history");
  await expect(history).toContainText(WIPER);
  await expect(history).toContainText(note);
  expect(upkeepInfo().log.some((l) => l.title === WIPER && l.note === note && l.printerId === printerId)).toBe(true);

  // The job stays (it recurs) but shows "Done just now" with Undo instead of another Mark done.
  await expect(job.getByText("Done just now")).toBeVisible();
  await expect(job.getByRole("button", { name: markDone })).toHaveCount(0);
  const before = upkeepInfo().log.filter((l) => l.title === WIPER && l.printerId === printerId).length;
  await job.getByRole("button", { name: `Undo mark done: ${WIPER}` }).click();
  await expect(job.getByRole("button", { name: markDone })).toBeVisible();
  expect(upkeepInfo().log.filter((l) => l.title === WIPER && l.printerId === printerId)).toHaveLength(before - 1);
});

test("BIQU CryoGrip plates in every color are in the plate picker", async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page, "/accessories/new?kind=build_plate");
  await page.getByLabel("Catalog brand").selectOption("BIQU");
  const product = page.getByLabel("Catalog product");
  for (const line of ["Panda BuildPlate CryoGrip Pro", "Panda CryoGrip Pro Build Plate for Bambu Lab", "CryoGrip Omni Universal Cold Print Plate"]) {
    await expect(product.locator("option", { hasText: line })).toHaveCount(1);
  }

  await product.selectOption("Panda CryoGrip Pro Build Plate for Bambu Lab");
  const variant = page.getByLabel("Catalog variant");
  for (const color of ["Glacier-Original", "Glacier-Purple", "Glacier-Green", "Glacier-Pink", "Glacier-Yellow"]) {
    await expect(variant.locator("option", { hasText: color })).toHaveCount(1);
  }
  await expect(page.getByText("Color, size / printer")).toBeVisible();

  if (process.env.E2E_DESIGN_SHOTS === "1") {
    // A native select's list doesn't show in a screenshot: open it as a list box for the shot only.
    await variant.evaluate((el) => ((el as HTMLSelectElement).size = 6));
    await page.screenshot({ path: path.join(ROOT_DIR, "e2e", ".design-review", "biqu", "plate-picker-colors-phone.png"), fullPage: true });
    await variant.evaluate((el) => ((el as HTMLSelectElement).size = 0));
  }

  const pink = variant.locator("option", { hasText: "Glacier-Pink" });
  await variant.selectOption((await pink.getAttribute("value"))!);
  const picked = page.getByTestId("catalog-picked");
  await expect(picked).toContainText("BIQU Panda CryoGrip Pro Build Plate for Bambu Lab · Glacier-Pink");
  await expect(picked).toContainText("Fits X1C, X1E, P1P, P1S, P2S, A1");
  await expect(picked.getByRole("link", { name: "Maker's page" })).toHaveAttribute(
    "href",
    "https://biqu.equipment/products/biqu-panda-buildplate-cryogrip-pro-for-bambu?variant=42456105123938",
  );
  await expect(page.locator('select[name="plateType"]')).toHaveValue("cool_plate");
  await expect(page.locator('input[name="fitsModels"][value="P1S"]')).toBeChecked();

  // The orange Frostbite on the main CryoGrip Pro page, for the P1S and P2S.
  await picked.getByRole("button", { name: "Change" }).click();
  await page.getByLabel("Catalog brand").selectOption("BIQU");
  await page.getByLabel("Catalog product").selectOption("Panda BuildPlate CryoGrip Pro");
  const orange = page.getByLabel("Catalog variant").locator("option", { hasText: "Matte Orange / Frostbite (Coarse Textures) / 256mm*256mm" });
  await page.getByLabel("Catalog variant").selectOption((await orange.getAttribute("value"))!);
  await expect(page.getByTestId("catalog-picked")).toContainText("Fits X2D, P1P, P1S, P2S, X1, X1C, X1E, A1");
  if (process.env.E2E_DESIGN_SHOTS === "1") {
    await page.screenshot({ path: path.join(ROOT_DIR, "e2e", ".design-review", "biqu", "plate-picked-orange-phone.png"), fullPage: true });
  }
});

test("suggested upkeep for an installed plate: add with other hours, dismiss, never offered twice", async ({ page }) => {
  test.setTimeout(60_000);
  const printerName = "Upkeep Plate P1S";
  const printerId = ensurePrinter(printerName, "P1S");
  ensureLocation(SHELF);
  const name = `Plate ${Date.now().toString(36)}`;

  await openApp(page, "/accessories/new?kind=build_plate");
  await page.locator('select[name="plateType"]').selectOption("smooth_pei");
  await page.locator('select[name="locationId"]').selectOption({ label: SHELF });
  await page.locator('input[name="label"]').fill(name);
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page).toHaveURL(/\/accessories$/);

  await openApp(page, `/accessories/install?printer=${printerId}&kind=build_plate`);
  await page.getByRole("radio", { name: new RegExp(name) }).check();
  await page.getByRole("button", { name: `Install on ${printerName}` }).click();
  await expect(page).toHaveURL(/\/accessories$/);
  const plateId = upkeepInfo().accessories.find((a) => a.installedPrinterId === printerId && a.kind === "build_plate")!.id;

  // Maintenance: the plate is offered its own suggestions, labelled as SPOOLROOM's, with the maker's page where one describes the step.
  await openApp(page, "/maintenance");
  const group = page.getByTestId(`maintenance-accessory-${plateId}`);
  await expect(group).toContainText("SPOOLROOM suggests for");
  await expect(group).toContainText("SPOOLROOM suggests these hours, not Bambu Lab");
  const glue = group.getByTestId("suggestion-acc:reapply_glue");
  await expect(glue.getByRole("link", { name: /Bambu Lab wiki/ })).toHaveAttribute("href", /^https:\/\/wiki\.bambulab\.com\//);
  await glue.getByRole("spinbutton").or(glue.locator('input[name="intervalHours"]')).first().fill("15");
  await glue.getByRole("button", { name: "Add", exact: true }).click();
  await group.getByRole("button", { name: /^All jobs/ }).click();
  await expect(group.getByText("Re-apply glue stick")).toBeVisible();
  await expect(group.getByTestId("suggestion-acc:reapply_glue")).toHaveCount(0);
  await expect(group.getByText("SPOOLROOM suggestion", { exact: true })).toHaveCount(0);

  await group.getByTestId("suggestion-acc:wash_plate").getByRole("button", { name: "Dismiss" }).click();
  await expect(group.getByTestId("suggestion-acc:wash_plate")).toHaveCount(0);

  // The item's own page lists the job and does not offer the added or dismissed ones again.
  await openApp(page, `/accessories/${plateId}`);
  const upkeep = page.getByTestId("accessory-upkeep");
  await expect(upkeep).toContainText("Re-apply glue stick");
  await expect(upkeep).toContainText("15 h");
  await expect(upkeep.getByTestId("suggestion-acc:reapply_glue")).toHaveCount(0);
  await expect(upkeep.getByTestId("suggestion-acc:wash_plate")).toHaveCount(0);
  await expect(upkeep.getByTestId("suggestion-acc:check_plate_wear_smooth")).toBeVisible();

  // Phone, light and dark: axe finds nothing serious; E2E_DESIGN_SHOTS=1 keeps screenshots.
  await page.setViewportSize({ width: 390, height: 844 });
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    for (const [label, route, ready] of [
      ["maintenance", "/maintenance", `maintenance-accessory-${plateId}`],
      ["accessory", `/accessories/${plateId}`, "accessory-upkeep"],
    ] as const) {
      await openApp(page, route);
      await expect(page.getByTestId(ready)).toBeVisible();
      await page.waitForLoadState("networkidle");
      if (process.env.E2E_DESIGN_SHOTS === "1") {
        await page.screenshot({ path: path.join(ROOT_DIR, "e2e", ".design-review", "upkeep", `${label}-phone-${scheme}.png`), fullPage: true, animations: "disabled" });
      }
      const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
      expect(results.violations.filter((v) => v.impact === "serious" || v.impact === "critical"), `${label} ${scheme}`).toEqual([]);
    }
  }
});
