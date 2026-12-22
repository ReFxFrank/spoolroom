import path from "node:path";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { ROOT_DIR } from "./env.mjs";
import { openApp } from "./support/app";
import { createInvite, guestContext, joinWithPassword, newPassword, openJoin, peopleSection, runSuffix } from "./support/household";

// Phone-viewport (390 x 844) checks of the household screens: Settings > People (owner), the
// invite link box, /join/<token>, and a member's Settings with the "Ask <owner>" texts. Each test
// asserts the screen works at phone size (44 px targets, 16 px inputs, nothing wider than the
// screen) and takes a screenshot. With E2E_SCREENSHOTS=1 they are written to
// docs/screenshots/household-*.png. Names are fictional.

const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true } as const;
test.use(PHONE);

const WRITE_DOCS = process.env.E2E_SCREENSHOTS === "1";

async function snap(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const file = WRITE_DOCS ? path.join(ROOT_DIR, "docs", "screenshots", `household-${name}.png`) : testInfo.outputPath(`household-${name}.png`);
  await page.waitForTimeout(400);
  await page.screenshot({ path: file, animations: "disabled" });
  await testInfo.attach(`household-${name}`, { path: file, contentType: "image/png" });
}

async function dismissToasts(page: Page): Promise<void> {
  const close = page.locator(".toast-region .toast:not([data-leaving]) .toast-close");
  // One may leave by itself just then.
  while ((await close.count()) > 0) await close.first().click({ timeout: 1000 }).catch(() => {});
}

/** Every visible button in `scope` is at least 44 px tall (phone tap targets). */
async function expectTapTargets(scope: Locator): Promise<void> {
  const heights = await scope
    .locator("button, a.btn, [role=button]")
    .filter({ visible: true })
    .evaluateAll((els) => els.map((el) => ({ name: el.getAttribute("aria-label") ?? el.textContent?.trim() ?? "", h: el.getBoundingClientRect().height })));
  const small = heights.filter((b) => b.h < 43.5 && b.h > 0);
  expect(small, "buttons under 44 px").toEqual([]);
}

/** Text inputs in `scope` use 16 px text (no iOS zoom on focus). */
async function expectInputFontSize(scope: Locator): Promise<void> {
  const sizes = await scope
    .locator("input:not([type=checkbox]):not([type=radio]):not([type=file]):not([type=hidden]):not(.sr-only), textarea")
    .filter({ visible: true })
    .evaluateAll((els) => els.map((el) => Number.parseFloat(getComputedStyle(el).fontSize)));
  expect(sizes.length).toBeGreaterThan(0);
  for (const s of sizes) expect(s).toBeGreaterThanOrEqual(16);
}

async function expectNoSidewaysScroll(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
}

/** Scrolls the page so `target`'s top sits just under the top bar. */
async function scrollToTop(page: Page, target: Locator): Promise<void> {
  await target.evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().top - 72));
}

test("phone: Settings > People, the invite link, /join and a member's Settings", async ({ page, browser }, testInfo) => {
  test.setTimeout(150_000);
  const suffix = runSuffix();
  const memberName = `Alex ${suffix}`;
  const memberLogin = `alex${suffix}`;
  const waitingName = `Sam ${suffix}`;
  const linkName = `Jo ${suffix}`;

  // The owner's name (shown on the invite page and in "Ask <name>"), a member who has joined, and
  // an invite still waiting.
  await openApp(page, "/settings");
  const nameField = peopleSection(page).getByLabel("Your name");
  if ((await nameField.inputValue()) !== "Robin") {
    await nameField.fill("Robin");
    await peopleSection(page).getByRole("button", { name: "Save", exact: true }).click();
    await expect(peopleSection(page).getByText("Name saved")).toBeVisible();
  }
  const first = await createInvite(page, memberName);
  const memberContext = await guestContext(browser, PHONE);
  const member = await memberContext.newPage();
  await joinWithPassword(member, first.url, memberLogin, newPassword(), memberName);
  const waiting = await createInvite(page, waitingName);

  // 1. Settings > People (owner).
  await openApp(page, "/settings");
  await dismissToasts(page);
  const people = peopleSection(page);
  await expect(people.getByTestId(`member-${memberLogin}`)).toBeVisible();
  await expect(people.getByTestId("pending-invite").filter({ hasText: waitingName })).toBeVisible();
  await expectTapTargets(people);
  await expectInputFontSize(people);
  await expectNoSidewaysScroll(page);
  await scrollToTop(page, people);
  await snap(page, testInfo, "phone-settings-people");
  await scrollToTop(page, people.getByRole("heading", { name: "Members" }));
  await snap(page, testInfo, "phone-settings-people-lists");

  // 2. The invite link box: shown once, with Copy (and Share where the browser has it).
  await createInvite(page, linkName);
  await dismissToasts(page);
  const box = people.getByTestId("invite-link");
  await expect(box.getByRole("button", { name: /Copy link|Copied/ })).toBeVisible();
  await expectTapTargets(box);
  await expectInputFontSize(box);
  await expectNoSidewaysScroll(page);
  await scrollToTop(page, people.getByRole("heading", { name: "Invite someone" }));
  await snap(page, testInfo, "phone-invite-link");

  // 3. /join/<token> in a fresh phone browser.
  const guest = await guestContext(browser, PHONE);
  const visitor = await guest.newPage();
  const form = await openJoin(visitor, waiting.url);
  await expect(form.getByTestId("join-invited")).toHaveText(`Robin invited you to SPOOLROOM as ${waitingName}.`);
  await expectTapTargets(form);
  await expectInputFontSize(form);
  await expectNoSidewaysScroll(visitor);
  await snap(visitor, testInfo, "phone-join");
  await guest.close();

  // 4. The member's Settings: their account, and "Ask <owner>" instead of admin settings.
  await openApp(member, "/settings");
  await dismissToasts(member);
  const account = member.getByTestId("member-account");
  await expect(account).toContainText(`Signed in as ${memberName}`);
  await expectNoSidewaysScroll(member);
  await snap(member, testInfo, "phone-member-settings");
  const labelPhotos = member.getByRole("region", { name: "Label photos" });
  await expect(labelPhotos.getByTestId("label-photo-owner-only")).toHaveText("Ask Robin to change label-photo settings.");
  await expectTapTargets(member.getByRole("region", { name: "Your data" }));
  await scrollToTop(member, labelPhotos);
  await snap(member, testInfo, "phone-member-settings-admin");

  // Clean up: remove the member and revoke the two open invites.
  await openApp(page, "/settings");
  const row = people.getByTestId(`member-${memberLogin}`);
  await row.getByRole("button", { name: `Remove ${memberName}` }).click();
  await row.getByRole("button", { name: `Tap again to remove ${memberName}` }).click();
  await expect(people.getByTestId(`member-${memberLogin}`)).toHaveCount(0);
  for (const name of [waitingName, linkName]) {
    const invite = people.getByTestId("pending-invite").filter({ hasText: name });
    await invite.getByRole("button", { name: `Revoke invite for ${name}` }).click();
    await invite.getByRole("button", { name: /Tap again to revoke/ }).click();
    await expect(people.getByTestId("pending-invite").filter({ hasText: name })).toHaveCount(0);
  }
  await memberContext.close();
});
