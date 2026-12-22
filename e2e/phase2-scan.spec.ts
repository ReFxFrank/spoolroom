import { expect, test } from "@playwright/test";
import { camTag } from "./clips.mjs";
import {
  confirmSheet,
  learnSheet,
  openApp,
  recordTiming,
  savedNotice,
  scanEntry,
  scannerOverlay,
  sheet,
  UserActions,
  watchRequests,
  wedgeScan,
} from "./support/app";
import {
  barcodeInfo,
  CODES,
  ensureProduct,
  ensureSpool,
  forgetCode,
  PRODUCTS,
  seedKnownBambuBox,
  spoolInfo,
} from "./support/seed";

// Phase 2 gate, scan side: a known box is a saved spool in at most 2 taps and under 10 s, an
// unknown (third-party) code is learned once and instant after, a spool label opens its page,
// and the keyboard wedge and typed codes run through the same flow. The camera tests use
// Chromium's fake camera playing a clip from e2e/clips.mjs (tag "@cam-<clip>").

/** The spool code in a saved notice ("Added S-0007", "Added 2 spools (S-0007 to S-0008)"). */
function codesIn(text: string): string[] {
  return [...text.matchAll(/S-\d{4,}/g)].map((m) => m[0]);
}

test.describe("known box, camera", () => {
  test(
    "a known Bambu EAN-13 becomes a saved spool in 2 taps: Scan, Add",
    { tag: camTag("known-ean13") },
    async ({ page }, testInfo) => {
      const productId = seedKnownBambuBox();
      await openApp(page, "/");

      // Everything from here is the owner's: count the taps and time the gate.
      const user = new UserActions();
      const t0 = Date.now();
      await user.tap(scanEntry(page), "Scan");
      await expect(scannerOverlay(page)).toBeVisible();

      const confirm = confirmSheet(page);
      await expect(confirm).toBeVisible({ timeout: 10_000 });
      const toSheet = Date.now() - t0;
      recordTiming(testInfo, "Scan tap -> confirm sheet", toSheet);

      // Prefilled: product with swatch (color name + hex), quantity 1, default price, Add spool.
      await expect(confirm).toHaveAccessibleName("Add to inventory");
      await expect(confirm).toContainText("Barcode");
      await expect(confirm).toContainText("Bambu Lab PLA Basic");
      await expect(confirm.getByRole("img", { name: "Test White, #F5F5F5" })).toBeVisible();
      // The picture sits with the product (the drawing here); the swatch, name and hex stay.
      await expect(confirm.getByTestId("scan-confirm-product").locator("[data-picture]")).toBeVisible();
      await expect(confirm.getByRole("spinbutton")).toHaveValue("1");
      const primary = page.getByTestId("scan-confirm-primary");
      await expect(primary).toHaveText("Add spool");

      await user.tap(primary, "Add spool");
      const notice = savedNotice(page);
      await expect(notice).toContainText(/Added S-\d{4}/);
      const toSaved = Date.now() - t0;
      recordTiming(testInfo, "Scan tap -> spool saved", toSaved);

      expect(user.log).toEqual(["Scan", "Add spool"]);
      expect(user.count).toBeLessThanOrEqual(2);
      expect(toSaved, "known barcode -> saved spool under 10 s").toBeLessThan(10_000);

      // Single-scan opening: the overlay closes after the save; the notice offers View and Print.
      await expect(scannerOverlay(page)).toBeHidden();
      await expect(notice.getByRole("link", { name: "View" })).toBeVisible();
      await expect(notice.getByRole("link", { name: "Print label" })).toHaveAttribute("href", /^\/labels\?ids=\d+$/);

      const [code] = codesIn((await notice.textContent()) ?? "");
      const [saved] = spoolInfo([code]);
      expect(saved).toMatchObject({ code, status: "sealed", productId });
    },
  );
});

test.describe("unknown third-party code, camera", () => {
  test(
    "a third-party UPC-A is learned once with a new non-Bambu product, then the next scan is instant",
    { tag: camTag("upca") },
    async ({ page }, testInfo) => {
      test.setTimeout(60_000);
      forgetCode(CODES.upcA, "UPCA");
      await openApp(page, "/");

      await scanEntry(page).click();
      const learn = learnSheet(page);
      await expect(learn).toBeVisible({ timeout: 10_000 });
      await expect(learn).toHaveAccessibleName("New barcode");
      // The decoder reports UPC-A as its 13-digit EAN-13 form; the sheet shows the code.
      await expect(learn).toContainText(/212345678909/);

      // New product: any brand works, no Bambu fields, hex optional.
      await learn.getByRole("button", { name: "New product" }).click();
      await learn.getByLabel("Brand").fill("Polymaker");
      await learn.getByLabel("Material").fill("PLA");
      await learn.getByLabel("Net weight").fill("1000");
      await learn.getByLabel("Color name").fill("Test Teal");
      const learnPrimary = page.getByTestId("scan-learn-primary");
      await expect(learnPrimary).toHaveText("Add product and save barcode");
      await learnPrimary.click();

      // Learned: straight on to the confirm sheet for the new product.
      const confirm = confirmSheet(page);
      await expect(confirm).toBeVisible();
      await expect(confirm).toContainText("Polymaker PLA");
      await expect(confirm.getByRole("img", { name: /^Test Teal, / })).toBeVisible();
      await page.getByTestId("scan-confirm-primary").click();
      await expect(savedNotice(page)).toContainText(/Added S-\d{4}/);
      await expect(scannerOverlay(page)).toBeHidden();

      // Saved once, canonical 13-digit form, as a camera-learned mapping.
      const rows = barcodeInfo(CODES.upcAAsEan13);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ code: CODES.upcAAsEan13, source: "learned" });

      // The same box again: confirm sheet directly, no learn step.
      await savedNotice(page).getByRole("button", { name: "Dismiss" }).click();
      const t0 = Date.now();
      await scanEntry(page).click();
      await expect(confirm).toBeVisible({ timeout: 10_000 });
      recordTiming(testInfo, "second scan of learned UPC-A -> confirm sheet", Date.now() - t0);
      await expect(learnSheet(page)).toHaveCount(0);
      await expect(confirm).toContainText("Polymaker PLA");
      await page.getByTestId("scan-confirm-primary").click();
      await expect(savedNotice(page)).toContainText(/Added S-\d{4}/);
    },
  );
});

test.describe("spool label QR, camera", () => {
  test(
    "scanning a spool's QR label opens its page with the label quick actions",
    { tag: camTag("label-qr") },
    async ({ page }) => {
      const productId = ensureProduct(PRODUCTS.esunGrey);
      ensureSpool("S-0001", productId);
      await openApp(page, "/");
      const flagged = watchRequests(page, "/inventory/S-0001?from=label");

      await scanEntry(page).click();
      await expect(page).toHaveURL((url) => url.pathname === "/inventory/S-0001", { timeout: 10_000 });
      expect(flagged.length, "navigated with ?from=label").toBeGreaterThan(0);
      await expect(scannerOverlay(page)).toBeHidden();

      const quick = page.getByTestId("label-quick-actions");
      await expect(quick).toBeVisible();
      await expect(quick.getByRole("heading", { name: "Scanned S-0001" })).toBeVisible();
      await expect(quick.getByRole("button", { name: "Weigh in" })).toBeVisible();
      await expect(quick.getByRole("button", { name: "Move" })).toBeVisible();

      // The flag is dropped from the address bar, so a reload doesn't bring the panel back.
      await expect.poll(() => page.evaluate(() => window.location.search)).not.toContain("from=label");
      await page.reload();
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.getByTestId("label-quick-actions")).toHaveCount(0);
    },
  );
});

test.describe("keyboard wedge", () => {
  test("a wedge scan on Home opens the same confirm sheet; scanning again adds one", async ({ page }) => {
    const productId = seedKnownBambuBox();
    await openApp(page, "/");
    await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();

    await wedgeScan(page, CODES.knownEan13);
    const confirm = confirmSheet(page);
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText("Bambu Lab PLA Basic");
    await expect(confirm.getByRole("img", { name: "Test White, #F5F5F5" })).toBeVisible();
    await expect(confirm.getByRole("spinbutton")).toHaveValue("1");
    // No camera overlay for a wedge read.
    await expect(scannerOverlay(page)).toBeHidden();

    // The same box again while the sheet is open: quantity 2.
    await wedgeScan(page, CODES.knownEan13);
    await expect(confirm.getByRole("spinbutton")).toHaveValue("2");
    const primary = page.getByTestId("scan-confirm-primary");
    await expect(primary).toHaveText("Add 2 spools");
    await primary.click();

    const notice = savedNotice(page);
    await expect(notice).toContainText(/Added 2 spools \(S-\d{4} to S-\d{4}\)/);
    await expect(notice.getByRole("link", { name: "Print labels" })).toHaveAttribute("href", /^\/labels\?ids=\d+,\d+$/);
    const codes = codesIn((await notice.textContent()) ?? "");
    expect(spoolInfo(codes).map((s) => s.productId)).toEqual([productId, productId]);
  });

  test("a wedge scan of a spool label code opens the spool", async ({ page }) => {
    const productId = ensureProduct(PRODUCTS.esunGrey);
    ensureSpool("S-0001", productId);
    await openApp(page, "/inventory");
    // A label's QR text as a 2D wedge scanner types it (APP_URL origin of the test server).
    const origin = new URL(page.url()).origin;
    await wedgeScan(page, `${origin}/s/S-0001`, 5);
    await expect(page).toHaveURL((url) => url.pathname === "/inventory/S-0001");
    await expect(page.getByTestId("label-quick-actions")).toBeVisible();
  });
});

test.describe("typed codes", () => {
  test("/scan \"Type a code\": a known code reaches the confirm sheet and saves", async ({ page }) => {
    seedKnownBambuBox();
    await openApp(page, "/scan");
    await expect(page.getByRole("heading", { name: "Scan", level: 1 })).toBeVisible();

    const form = page.getByRole("form", { name: "Type a code" });
    await form.getByRole("textbox", { name: "Code" }).fill(CODES.knownEan13);
    await form.getByRole("button", { name: "Look up code" }).click();

    const confirm = confirmSheet(page);
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText("Bambu Lab PLA Basic");
    await page.getByTestId("scan-confirm-primary").click();
    await expect(savedNotice(page)).toContainText(/Added S-\d{4}/);
  });

  test("/scan \"Type a code\": a third-party Code 128 is learned from the typeahead, then instant", async ({ page }) => {
    const productId = ensureProduct(PRODUCTS.esunGrey);
    forgetCode(CODES.code128, "Unknown");
    await openApp(page, "/scan");

    const form = page.getByRole("form", { name: "Type a code" });
    const field = form.getByRole("textbox", { name: "Code" });
    await form.getByRole("button", { name: "Switch to letters keyboard" }).click();
    await field.fill(CODES.code128);
    await form.getByRole("button", { name: "Look up code" }).click();

    const learn = learnSheet(page);
    await expect(learn).toBeVisible();
    await expect(learn).toContainText(CODES.code128);
    // Phase 3: the learn sheet's picker is the cascade CatalogPicker. Searching finds the owner's own
    // product ("in your catalog"); tapping it saves the code at once (no primary button).
    const picker = learn.getByTestId("scan-learn-picker");
    await picker.getByRole("searchbox", { name: "Search the catalog" }).fill("esun test grey");
    await picker.getByRole("button", { name: /^eSUN .*Test Grey, #8A8D8F, in your catalog$/ }).first().click();

    const confirm = confirmSheet(page);
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText("eSUN");
    await expect(confirm.getByRole("img", { name: "Test Grey, #8A8D8F" })).toBeVisible();
    await confirm.getByRole("button", { name: "Close" }).click();
    await expect(confirm).toBeHidden();

    // Typed codes are saved as "manual" for the picked product.
    expect(barcodeInfo(CODES.code128, "Unknown")).toEqual([
      expect.objectContaining({ code: CODES.code128, productId, source: "manual" }),
    ]);

    // Next time: straight to the confirm sheet.
    await field.fill(CODES.code128);
    await form.getByRole("button", { name: "Look up code" }).click();
    await expect(confirm).toBeVisible();
    await expect(learnSheet(page)).toHaveCount(0);
  });

  test("/scan \"Type a code\": a spool ID opens the spool page", async ({ page }) => {
    const productId = ensureProduct(PRODUCTS.esunGrey);
    ensureSpool("S-0001", productId);
    await openApp(page, "/scan");
    const form = page.getByRole("form", { name: "Type a code" });
    await form.getByRole("button", { name: "Switch to letters keyboard" }).click();
    await form.getByRole("textbox", { name: "Code" }).fill("S-0001");
    await form.getByRole("button", { name: "Look up code" }).click();
    await expect(page).toHaveURL((url) => url.pathname === "/inventory/S-0001");
    await expect(page.getByTestId("label-quick-actions")).toBeVisible();
  });

  test("/scan \"Type a code\": a web address is shown, never opened", async ({ page }) => {
    await openApp(page, "/scan");
    const form = page.getByRole("form", { name: "Type a code" });
    await form.getByRole("button", { name: "Switch to letters keyboard" }).click();
    await form.getByRole("textbox", { name: "Code" }).fill("https://example.com/product/123");
    await form.getByRole("button", { name: "Look up code" }).click();
    const message = sheet(page, "That's a web address");
    await expect(message).toBeVisible();
    await expect(message).toContainText("https://example.com/product/123");
    await expect(message.getByRole("link")).toHaveCount(0);
    await message.getByRole("button", { name: "OK" }).click();
    await expect(message).toBeHidden();
    await expect(page).toHaveURL((url) => url.pathname === "/scan");
  });

  test(
    "the overlay's \"Type the code\" runs a typed code through the same flow",
    { tag: camTag("blank") },
    async ({ page }) => {
      seedKnownBambuBox();
      await openApp(page, "/");
      await scanEntry(page).click();
      const overlay = scannerOverlay(page);
      await expect(overlay).toBeVisible();
      await overlay.getByRole("button", { name: "Type the code" }).click();
      await overlay.getByRole("textbox", { name: "Type the code" }).fill(CODES.knownEan13);
      await overlay.getByRole("button", { name: "Use this code" }).click();

      const confirm = confirmSheet(page);
      await expect(confirm).toBeVisible();
      await expect(confirm).toContainText("Bambu Lab PLA Basic");
      await page.getByTestId("scan-confirm-primary").click();
      await expect(savedNotice(page)).toContainText(/Added S-\d{4}/);
      await expect(overlay).toBeHidden();
    },
  );
});

test.describe("entry points", () => {
  test("the 's' shortcut opens the scanner in place, and Esc closes it", { tag: camTag("blank") }, async ({ page }) => {
    await openApp(page, "/inventory");
    await page.keyboard.press("s");
    await expect(scannerOverlay(page)).toBeVisible();
    await expect(page).toHaveURL((url) => url.pathname === "/inventory");
    await page.keyboard.press("Escape");
    await expect(scannerOverlay(page)).toBeHidden();
  });

  test("/scan is a fallback page: Open the camera, Type a code and other ways to add", async ({ page }) => {
    await openApp(page, "/scan");
    await expect(page.getByRole("button", { name: "Open the camera" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Other ways to add spools" }).getByRole("link", { name: /Receive a delivery/ })).toHaveAttribute(
      "href",
      "/receive",
    );
  });
});

// Regressions: bugs found by the first e2e run, fixed in the scanner, shortcuts and classifier.
test.describe("scan regressions", () => {
  test(
    "closing the confirm sheet with the box still in view does not reopen it",
    { tag: camTag("known-ean13") },
    async ({ page }) => {
      seedKnownBambuBox();
      await openApp(page, "/");
      await scanEntry(page).click();
      const confirm = confirmSheet(page);
      await expect(confirm).toBeVisible({ timeout: 10_000 });
      // The owner looks at the sheet for a moment, then cancels with the box still under the camera.
      await page.waitForTimeout(2_000);
      await confirm.getByRole("button", { name: "Close" }).click();
      await expect(confirm).toBeHidden();
      await page.waitForTimeout(1_500);
      await expect(confirm, "the sheet stays closed until a new box is scanned").toBeHidden();
    },
  );

  test("a wedge scan of a code starting with a lowercase 's' does not open the camera", async ({ page }) => {
    forgetCode("sunlu-pla-0042", "Unknown");
    await openApp(page, "/");
    await wedgeScan(page, "sunlu-pla-0042");
    await expect(learnSheet(page)).toBeVisible();
    await page.waitForTimeout(500);
    await expect(scannerOverlay(page)).toBeHidden();
  });

  test("a wedge-scanned vendor code shaped like a spool code (S12345) is learnable, not a spool", async ({ page }) => {
    forgetCode("S12345", "Unknown");
    await openApp(page, "/");
    await wedgeScan(page, "S12345");
    const learn = learnSheet(page);
    await expect(learn).toBeVisible();
    await expect(learn).toContainText("S12345");
    await expect(page).toHaveURL((url) => url.pathname === "/");
  });

  test("a typed spool code with no such spool says so instead of a 404", async ({ page }) => {
    await openApp(page, "/scan");
    const form = page.getByRole("form", { name: "Type a code" });
    await form.getByRole("button", { name: "Switch to letters keyboard" }).click();
    await form.getByRole("textbox", { name: "Code" }).fill("S-987654");
    await form.getByRole("button", { name: "Look up code" }).click();
    const message = sheet(page, "No spool S-987654");
    await expect(message).toBeVisible();
    await message.getByRole("button", { name: "OK" }).click();
    await expect(page).toHaveURL((url) => url.pathname === "/scan");
  });

  test("a link in the confirm sheet closes the sheet before leaving", async ({ page }) => {
    seedKnownBambuBox();
    await openApp(page, "/");
    await wedgeScan(page, CODES.knownEan13);
    const confirm = confirmSheet(page);
    await expect(confirm).toBeVisible();
    await confirm.getByText("More", { exact: true }).click();
    await confirm.getByRole("link", { name: "Receive a delivery" }).click();
    await expect(page).toHaveURL((url) => url.pathname === "/receive");
    await expect(confirm).toBeHidden();
    await expect(page.getByRole("heading", { name: "Receive a delivery", level: 1 })).toBeVisible();
  });
});
