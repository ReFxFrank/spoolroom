import { expect, test, type APIRequestContext } from "@playwright/test";
import { BASE_URL } from "./env.mjs";
import { openApp } from "./support/app";
import { captureAction, createInvite, guestContext, joinWithPassword, newPassword, nextActionRequest, replayAction, runSuffix } from "./support/household";

// The Home Assistant link (docs/home-assistant.md): the owner makes a token in Settings › Home
// Assistant (shown once), Home Assistant reads GET /api/ha/v1/state with it (a cookieless request
// context, like Home Assistant's RESTful integration), Settings shows "Last used", rename, a member
// sees "Ask <owner>" and the owner's captured Server Action replayed with the member's cookies is
// refused, and after Revoke the same token gets 401 with WWW-Authenticate: Bearer.

async function haClient(playwright: { request: { newContext: (o: object) => Promise<APIRequestContext> } }): Promise<APIRequestContext> {
  // No cookies, no Origin: what Home Assistant sends.
  return playwright.request.newContext({ baseURL: BASE_URL, storageState: { cookies: [], origins: [] } });
}

test("owner makes a token, Home Assistant reads the state with it, a member is refused, revoke ends access", async ({ page, browser, playwright }) => {
  test.setTimeout(120_000);
  const suffix = runSuffix();
  const ha = await haClient(playwright);

  // Settings › People links to the page.
  await openApp(page, "/settings");
  await page.getByTestId("settings-ha").getByRole("link", { name: /Home Assistant/ }).click();
  await expect(page).toHaveURL(/\/settings\/home-assistant$/);
  const section = page.getByTestId("ha-settings");
  await expect(page.getByRole("heading", { name: "Home Assistant", level: 1 })).toBeVisible();
  await expect(section.getByTestId("ha-example")).toContainText("/api/ha/v1/state");

  // Make a token: shown once, with the address to use.
  await section.getByLabel("Token name").fill(`Home Assistant ${suffix}`);
  const makeRequested = nextActionRequest(page);
  await section.getByRole("button", { name: "Make token" }).click();
  const makeAction = await captureAction(await makeRequested);
  const fresh = section.getByTestId("ha-fresh-token");
  await expect(fresh).toBeVisible();
  await expect(fresh).toContainText("shows it only once");
  await expect(section.getByTestId("ha-state-url")).toHaveText(`${BASE_URL}/api/ha/v1/state`);
  const token = await section.getByTestId("ha-token-value").inputValue();
  expect(token).toMatch(/^spha_[A-Za-z0-9_-]{43}$/);
  const row = section.getByTestId("ha-token-row").filter({ hasText: `Home Assistant ${suffix}` });
  await expect(row).toBeVisible();
  await expect(row.getByTestId("ha-token-last-used")).toHaveText("Not used yet");

  // Home Assistant reads the state with it (and only with it).
  const res = await ha.get("/api/ha/v1/state", { headers: { Authorization: `Bearer ${token}` } });
  expect(res.status()).toBe(200);
  expect(res.headers()["cache-control"]).toBe("no-store");
  const body = (await res.json()) as Record<string, unknown>;
  expect(Object.keys(body).sort()).toEqual(["accessoryLowStock", "alerts", "apiVersion", "app", "generatedAt", "lastPrint", "lowStock", "maintenance", "printers", "staples", "summary"]);
  expect(body).toMatchObject({ app: "spoolroom", apiVersion: 1, summary: { spoolsOnHand: expect.any(Number), lowStockCount: expect.any(Number) } });
  const unauthorized = await ha.get("/api/ha/v1/state");
  expect(unauthorized.status()).toBe(401);
  expect(unauthorized.headers()["www-authenticate"]).toMatch(/^Bearer/);
  // The owner's own signed-in browser has cookies, not a token: refused too.
  expect((await page.request.get("/api/ha/v1/state")).status()).toBe(401);

  // Settings: used now (the token is gone from the page after a reload), and a rename.
  await openApp(page, "/settings/home-assistant");
  await expect(section.getByTestId("ha-fresh-token")).toHaveCount(0);
  await expect(page.getByText(token)).toHaveCount(0);
  await expect(row.getByTestId("ha-token-last-used")).toContainText("Last used");
  await row.getByRole("button", { name: /^Rename/ }).click();
  await section.getByTestId("ha-token-row").getByLabel("Token name").fill(`Kitchen HA ${suffix}`);
  await section.getByRole("button", { name: "Save", exact: true }).click();
  const renamed = section.getByTestId("ha-token-row").filter({ hasText: `Kitchen HA ${suffix}` });
  await expect(renamed).toBeVisible();

  // A member: no token controls, and the owner's "Make token" replayed with their cookies is refused.
  const memberName = `Hana ${suffix}`;
  await openApp(page, "/settings");
  const invite = await createInvite(page, memberName);
  const memberContext = await guestContext(browser);
  const member = await memberContext.newPage();
  await joinWithPassword(member, invite.url, `hana${suffix}`, newPassword(), memberName);
  await openApp(member, "/settings");
  await expect(member.getByTestId("member-ha")).toContainText(/(to|can) make a Home Assistant token\./);
  await openApp(member, "/settings/home-assistant");
  await expect(member.getByTestId("ha-member-note")).toContainText(/(to|can) make a Home Assistant token\./);
  await expect(member.getByRole("button", { name: "Make token" })).toHaveCount(0);
  const replayed = await replayAction(memberContext, makeAction);
  expect(replayed.status()).toBe(200);
  expect(replayed.headers()["x-action-redirect"]).toMatch(/^\/settings\?owner-only=1;/);
  expect(await replayed.text()).not.toMatch(/spha_/);
  await memberContext.close();
  await openApp(page, "/settings/home-assistant");
  // Nothing was made for the member.
  await expect(renamed).toBeVisible();
  await expect(section.getByTestId("ha-token-row").filter({ hasText: `Home Assistant ${suffix}` })).toHaveCount(0);

  // Revoke (tap twice) -> the token gets 401.
  await renamed.getByRole("button", { name: /^Revoke/ }).click();
  await renamed.getByRole("button", { name: /Tap again to revoke/ }).click();
  await expect(section.getByText(`Kitchen HA ${suffix} revoked.`)).toBeVisible();
  await expect(renamed).toHaveCount(0);
  const revoked = await ha.get("/api/ha/v1/state", { headers: { Authorization: `Bearer ${token}` } });
  expect(revoked.status()).toBe(401);
  expect(revoked.headers()["www-authenticate"]).toMatch(/^Bearer/);
  await ha.dispose();
});
