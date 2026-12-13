import { expect, test, type Page } from "@playwright/test";
import { openApp } from "./support/app";
import { createInvite, guestContext, joinWithPassword, newPassword, peopleSection, runSuffix } from "./support/household";
import { addSpools, ensureProduct } from "./support/seed";

// Alert read state is per person: the owner opening the Shopping screen clears the owner's badge
// only; a household member still sees the alert as new until they open the list themselves.

const suffix = runSuffix();
const COLOR = `Reads Plum ${suffix}`;
const TITLE = `Readwell PLA ${COLOR}`;

async function badgeCount(page: Page): Promise<number> {
  const res = await page.request.get("/api/alerts/badge");
  expect(res.status()).toBe(200);
  return ((await res.json()) as { alerts: number }).alerts;
}

function alertRow(page: Page) {
  return page.getByTestId("alerts-list").locator("li").filter({ hasText: `Low stock: ${TITLE}` });
}

test("one person reading an alert leaves the other's badge and list unread", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const displayName = `Robin ${suffix}`;
  const loginName = `robin${suffix}`;

  // --- A member joins ---------------------------------------------------------------------------
  await openApp(page, "/settings");
  const invite = await createInvite(page, displayName);
  const memberContext = await guestContext(browser);
  const member = await memberContext.newPage();
  await joinWithPassword(member, invite.url, loginName, newPassword(), displayName);

  // --- A staple runs low: one new alert for the household ---------------------------------------
  const productId = ensureProduct({ brandName: "Readwell", line: null, material: "PLA", colorName: COLOR, storeHex: "#7A3E6B", netWeightG: 1000 });
  const [spool] = addSpools(productId, 1);
  await openApp(page, `/catalog/${productId}`);
  await page.getByRole("button", { name: "Mark as staple" }).click();
  await expect(page.getByRole("heading", { name: "Staple", exact: true })).toBeVisible();
  await openApp(page, `/inventory/${spool.code}`);
  await page.getByRole("button", { name: "Mark opened", exact: true }).first().click();
  await expect(page.getByRole("button", { name: "Mark opened", exact: true })).toHaveCount(0);

  await expect.poll(() => badgeCount(page)).toBeGreaterThan(0);
  const memberBefore = await badgeCount(member);
  expect(memberBefore).toBeGreaterThan(0);

  // --- The owner opens the list: the owner's badge clears, the member's doesn't ------------------
  await openApp(page, "/shopping");
  await expect(alertRow(page)).toContainText("(new)");
  await expect.poll(() => badgeCount(page)).toBe(0);
  expect(await badgeCount(member)).toBe(memberBefore);
  await openApp(member, "/");
  await expect(member.getByTestId("nav-badge").filter({ visible: true })).toBeVisible();

  // --- The member opens it: still new for them, then their badge clears too ---------------------
  await openApp(member, "/shopping");
  await expect(alertRow(member)).toContainText("(new)");
  await expect.poll(() => badgeCount(member)).toBe(0);
  await openApp(page, "/shopping");
  await expect(alertRow(page)).not.toContainText("(new)");

  // --- Clean up: remove the member ---------------------------------------------------------------
  await openApp(page, "/settings");
  const row = peopleSection(page).getByTestId(`member-${loginName}`);
  await row.getByRole("button", { name: `Remove ${displayName}` }).click();
  await row.getByRole("button", { name: `Tap again to remove ${displayName}` }).click();
  await expect(peopleSection(page).getByTestId(`member-${loginName}`)).toHaveCount(0);
  await memberContext.close();
});
