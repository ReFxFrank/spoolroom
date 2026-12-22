import path from "node:path";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { ROOT_DIR } from "./env.mjs";
import { openApp } from "./support/app";
import { closeLabelSheet, labelReview, labelSheet, PHOTOS, setLabelAnswer, takeLabelPhoto } from "./support/label-photo";
import { resetLabelPhotos, seedLabelSpend } from "./support/seed";

// Phone-viewport (390 x 844) checks of the Phase 4 label photo screens: the review sheet (fields
// with confidence badges), the candidate list, a failed read, Settings > Label photos and the
// over-cap disabled button. Each test asserts the screen works at phone size (44 px targets,
// 16 px inputs, nothing wider than the screen) and takes a screenshot. With E2E_SCREENSHOTS=1 they
// are written to docs/screenshots/phase4-*.png. All label data is fictional (fake reader).

test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true });

const WRITE_DOCS = process.env.E2E_SCREENSHOTS === "1";

async function snap(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const file = WRITE_DOCS ? path.join(ROOT_DIR, "docs", "screenshots", `phase4-${name}.png`) : testInfo.outputPath(`phase4-${name}.png`);
  await page.waitForTimeout(400);
  await page.screenshot({ path: file, animations: "disabled" });
  await testInfo.attach(`phase4-${name}`, { path: file, contentType: "image/png" });
}

async function dismissToasts(page: Page): Promise<void> {
  const close = page.locator(".toast-region .toast:not([data-leaving]) .toast-close");
  // One may leave by itself just then.
  while ((await close.count()) > 0) await close.first().click({ timeout: 1000 }).catch(() => {});
}

/** Every visible button in `scope` is at least 44 px tall (phone tap targets). */
async function expectTapTargets(scope: Locator): Promise<void> {
  const heights = await scope
    .getByRole("button")
    .filter({ visible: true })
    .evaluateAll((els) => els.map((el) => ({ name: el.getAttribute("aria-label") ?? el.textContent?.trim() ?? "", h: el.getBoundingClientRect().height })));
  const small = heights.filter((b) => b.h < 43.5 && b.h > 0);
  expect(small, "buttons under 44 px").toEqual([]);
}

/** Text inputs in `scope` use 16 px text (no iOS zoom on focus). */
async function expectInputFontSize(scope: Locator): Promise<void> {
  const sizes = await scope
    .locator("input:not([type=checkbox]):not([type=radio]):not([type=file]):not(.sr-only)")
    .filter({ visible: true })
    .evaluateAll((els) => els.map((el) => Number.parseFloat(getComputedStyle(el).fontSize)));
  expect(sizes.length).toBeGreaterThan(0);
  for (const s of sizes) expect(s).toBeGreaterThanOrEqual(16);
}

async function expectNoSidewaysScroll(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
}

/** Scrolls the sheet's scroll container so `target` is near its top. */
async function scrollSheetTo(target: Locator): Promise<void> {
  await target.evaluate((el) => {
    let box: HTMLElement | null = el.parentElement;
    while (box && !(box.scrollHeight > box.clientHeight && /(auto|scroll)/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
    if (box) box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - 12;
  });
}

test.beforeEach(() => {
  resetLabelPhotos();
  setLabelAnswer("bambu-ember");
});

test.afterAll(() => {
  resetLabelPhotos();
  setLabelAnswer("bambu-ember");
});

test("phone: the label review sheet and its candidate list", async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  await openApp(page, "/inventory/new");
  await dismissToasts(page);
  await takeLabelPhoto(page, page.getByRole("region", { name: "Product and quantity" }), PHOTOS.bambu);
  const sheetEl = labelSheet(page);
  const review = labelReview(page);
  await expect(review).toBeVisible();
  await expectTapTargets(sheetEl);
  await expectInputFontSize(review);
  await expectNoSidewaysScroll(page);
  // The best match's "Use this" is in reach without scrolling.
  await expect(review.getByTestId("label-candidate-use").first()).toBeInViewport();
  await snap(page, testInfo, "phone-label-review");

  // The fields further down, with their confidence badges.
  await scrollSheetTo(review.getByRole("heading", { name: "What the label says" }));
  await snap(page, testInfo, "phone-label-review-fields");
  await closeLabelSheet(page);
});

test("phone: candidates for a read that matches several colors", async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  // A label with only brand, line and material legible: every color of that line is a candidate.
  setLabelAnswer("bambu-line-only");
  await openApp(page, "/inventory/new");
  await dismissToasts(page);
  await takeLabelPhoto(page, page.getByRole("region", { name: "Product and quantity" }), PHOTOS.bambu);
  const list = labelReview(page).getByTestId("label-candidates");
  await expect(list).toBeVisible();
  const rows = list.getByTestId("label-candidate");
  expect(await rows.count()).toBeGreaterThanOrEqual(2);
  for (const use of await list.getByTestId("label-candidate-use").all()) {
    expect((await use.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  }
  await scrollSheetTo(labelReview(page).getByRole("heading", { name: /^(Is it one of these\?|No match found)$/ }));
  await snap(page, testInfo, "phone-label-candidates");
  await closeLabelSheet(page);
});

test("phone: a label that couldn't be read", async ({ page }, testInfo) => {
  setLabelAnswer("refusal");
  await openApp(page, "/inventory/new");
  await dismissToasts(page);
  await takeLabelPhoto(page, page.getByRole("region", { name: "Product and quantity" }), PHOTOS.blurry);
  const sheetEl = labelSheet(page);
  await expect(sheetEl).toHaveAccessibleName("Couldn't read this label");
  await expectTapTargets(sheetEl);
  await expect(page.getByTestId("label-photo-retake")).toBeInViewport();
  await snap(page, testInfo, "phone-label-error");
  await closeLabelSheet(page);
});

test("phone: Settings > Label photos", async ({ page }, testInfo) => {
  seedLabelSpend(1240);
  await openApp(page, "/settings");
  await dismissToasts(page);
  const region = page.getByRole("region", { name: "Label photos", exact: true });
  await expect(region.getByTestId("label-photo-spend")).toHaveText("$12.40 of $50.00 this month");
  await expectTapTargets(region);
  await expectInputFontSize(region);
  await expectNoSidewaysScroll(page);
  await region.evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().top - 72));
  await snap(page, testInfo, "phone-settings-label-photos");
});

test("phone: Add spools with the monthly limit reached (button disabled with the reason)", async ({ page }, testInfo) => {
  seedLabelSpend(4990);
  await openApp(page, "/inventory/new");
  await dismissToasts(page);
  const form = page.getByRole("region", { name: "Product and quantity" });
  await expect(form.getByTestId("label-photo-button")).toBeDisabled();
  const reason = form.getByTestId("label-photo-reason");
  await expect(reason).toContainText("Monthly limit reached. Back on");
  await expect(reason.getByRole("link", { name: "Settings" })).toBeVisible();
  expect((await reason.getByRole("link", { name: "Settings" }).boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  await expectNoSidewaysScroll(page);
  await snap(page, testInfo, "phone-label-over-cap");
});
