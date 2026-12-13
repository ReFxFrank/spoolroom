import path from "node:path";
import { expect, test, type APIRequestContext, type Locator, type Page, type TestInfo } from "@playwright/test";
import { BASE_URL, ROOT_DIR } from "./env.mjs";
import { openApp } from "./support/app";
import { captureAction, createInvite, guestContext, joinWithPassword, newPassword, nextActionRequest, replayAction, runSuffix } from "./support/household";

// Roku TV pairing (docs/tv-api.md), owner side in Settings › People › TVs and TV side through the
// /api/tv/* routes, called with a cookieless request context like the Roku channel.
//
// 1. A TV asks for a code -> the owner types it (lowercase, with a space) -> sees the TV's name and
//    model -> approves with a name -> the TV's next poll gets its token once -> the dashboard
//    answers with that token -> Settings shows "Last seen" -> rename. A member's Settings has no TV
//    controls ("Ask <owner> to pair a TV"), and the owner's captured lookup / rename Server Actions
//    replayed with the member's cookies are refused (redirected, nothing changed). The owner
//    revokes the TV -> the dashboard answers 401 with WWW-Authenticate: Bearer.
// 2. Decline: the TV's next poll reads expired.
// 3. Phone (390 x 844): the TVs section with a paired TV and a TV waiting for approval;
//    E2E_SCREENSHOTS=1 writes docs/screenshots/tv-phone-settings-tvs.png.

type StartBody = { pairCode: string; pollToken: string; expiresAt: number; expiresInSec: number; intervalMs: number };

async function tvClient(playwright: { request: { newContext: (o: object) => Promise<APIRequestContext> } }): Promise<APIRequestContext> {
  // No cookies, no Origin: exactly what the Roku channel sends.
  return playwright.request.newContext({ baseURL: BASE_URL, storageState: { cookies: [], origins: [] } });
}

async function startPairing(tv: APIRequestContext, deviceName: string, deviceId: string): Promise<StartBody> {
  const res = await tv.post("/api/tv/pair/start", { data: { deviceName, deviceModel: "Roku Ultra (4850X)", deviceId } });
  expect(res.status()).toBe(200);
  expect(res.headers()["cache-control"]).toBe("no-store");
  const body = (await res.json()) as StartBody;
  expect(body.pairCode).toMatch(/^[ACDEFHJKMNPRTUVWXY3479]{6}$/);
  return body;
}

async function poll(tv: APIRequestContext, pollToken: string): Promise<{ status: string; token?: string }> {
  const res = await tv.post("/api/tv/pair/poll", { data: { pollToken } });
  expect(res.status()).toBe(200);
  return (await res.json()) as { status: string; token?: string };
}

function tvSection(page: Page): Locator {
  return page.getByTestId("tv-settings");
}

/** Types the code, taps Find TV and waits for the confirm step. Returns the captured lookup action. */
async function findTv(page: Page, typed: string) {
  const section = tvSection(page);
  await section.getByLabel("Code on the TV").fill(typed);
  const requested = nextActionRequest(page);
  await section.getByRole("button", { name: "Find TV" }).click();
  const action = await captureAction(await requested);
  await expect(section.getByTestId("tv-pair-confirm")).toBeVisible();
  return action;
}

test("owner pairs a TV, the TV reads the dashboard, a member is refused, revoke ends access", async ({ page, browser, playwright }) => {
  test.setTimeout(120_000);
  const suffix = runSuffix();
  const deviceName = `Living room Roku ${suffix}`;
  const tv = await tvClient(playwright);

  // The TV asks for a code and polls: pending.
  const start = await startPairing(tv, deviceName, `e2e-${suffix}`);
  expect(await poll(tv, start.pollToken)).toEqual({ status: "pending" });

  // The owner types it lowercase with a space, checks the TV's name and model, approves.
  await openApp(page, "/settings");
  const section = tvSection(page);
  await expect(section.getByRole("heading", { name: "TVs" })).toBeVisible();
  const typed = `${start.pairCode.slice(0, 3)} ${start.pairCode.slice(3)}`.toLowerCase();
  const lookupAction = await findTv(page, typed);
  await expect(section.getByTestId("tv-pair-device-name")).toHaveText(deviceName);
  await expect(section.getByTestId("tv-pair-device-model")).toHaveText("Roku Ultra (4850X)");
  await section.getByLabel("Name in SPOOLROOM").fill(`Living room TV ${suffix}`);
  await section.getByRole("button", { name: "Approve" }).click();
  await expect(section.getByText(`Living room TV ${suffix} paired.`)).toBeVisible();
  const row = section.getByTestId("tv-row").filter({ hasText: `Living room TV ${suffix}` });
  await expect(row).toBeVisible();
  await expect(row.getByText("Waiting for the TV")).toBeVisible();

  // The TV's next poll gets the token, exactly once.
  await page.waitForTimeout(start.intervalMs);
  const approved = await poll(tv, start.pollToken);
  expect(approved.status).toBe("approved");
  expect(approved.token).toMatch(/^sptv_[A-Za-z0-9_-]{43}$/);
  const token = approved.token!;
  expect(await poll(tv, start.pollToken)).toEqual({ status: "expired" });

  // The dashboard with the token (and only with it).
  const dash = await tv.get("/api/tv/dashboard", { headers: { Authorization: `Bearer ${token}` } });
  expect(dash.status()).toBe(200);
  expect(dash.headers()["cache-control"]).toBe("no-store");
  const body = (await dash.json()) as Record<string, unknown>;
  expect(Object.keys(body).sort()).toEqual(["accessoryLowStock", "alerts", "generatedAt", "lowStock", "maintenance", "printers", "refreshMs"]);
  expect(body.refreshMs).toBe(15000);
  expect((await tv.get("/api/tv/dashboard")).status()).toBe(401);
  // The owner's own signed-in browser has cookies, not a TV token: refused too.
  expect((await page.request.get("/api/tv/dashboard")).status()).toBe(401);

  // Settings: seen now, and a rename (captured for the member replay below).
  await openApp(page, "/settings");
  await expect(row.getByTestId("tv-last-seen")).toContainText("Last seen");
  await expect(row.getByText("Waiting for the TV")).toHaveCount(0);
  await row.getByRole("button", { name: /^Rename/ }).click();
  await section.getByLabel("TV name").fill(`Den TV ${suffix}`);
  const renameRequested = nextActionRequest(page);
  await section.getByRole("button", { name: "Save", exact: true }).click();
  const renameAction = await captureAction(await renameRequested);
  const renamed = section.getByTestId("tv-row").filter({ hasText: `Den TV ${suffix}` });
  await expect(renamed).toBeVisible();
  // Back to the first name, so a replay of the captured rename would show.
  await renamed.getByRole("button", { name: /^Rename/ }).click();
  await section.getByLabel("TV name").fill(`Living room TV ${suffix}`);
  await section.getByRole("button", { name: "Save", exact: true }).click();
  await expect(row).toBeVisible();

  // A member: no TV controls, and the owner's actions replayed with their cookies are refused.
  const memberName = `Tess ${suffix}`;
  const invite = await createInvite(page, memberName);
  const memberContext = await guestContext(browser);
  const member = await memberContext.newPage();
  await joinWithPassword(member, invite.url, `tess${suffix}`, newPassword(), memberName);
  await openApp(member, "/settings");
  // "Ask <owner> to pair a TV." once the owner has a name, else "Only the owner can pair a TV."
  await expect(member.getByTestId("member-tvs")).toContainText(/(to|can) pair a TV\./);
  await expect(member.getByTestId("tv-settings")).toHaveCount(0);
  await expect(member.getByRole("button", { name: "Find TV" })).toHaveCount(0);
  for (const action of [lookupAction, renameAction]) {
    const replayed = await replayAction(memberContext, action);
    expect(replayed.status()).toBe(200);
    expect(replayed.headers()["x-action-redirect"]).toMatch(/^\/settings\?owner-only=1;/);
  }
  await openApp(page, "/settings");
  await expect(row).toBeVisible();
  await expect(section.getByTestId("tv-row").filter({ hasText: `Den TV ${suffix}` })).toHaveCount(0);
  await memberContext.close();

  // Revoke (tap twice) -> the token gets 401 and the TV goes back to pairing.
  await row.getByRole("button", { name: /^Revoke/ }).click();
  await row.getByRole("button", { name: /Tap again to revoke/ }).click();
  await expect(section.getByText(`Living room TV ${suffix} removed.`)).toBeVisible();
  await expect(row).toHaveCount(0);
  const revoked = await tv.get("/api/tv/dashboard", { headers: { Authorization: `Bearer ${token}` } });
  expect(revoked.status()).toBe(401);
  expect(revoked.headers()["www-authenticate"]).toMatch(/^Bearer/);
  await tv.dispose();
});

test("decline: the TV's next poll reads expired", async ({ page, playwright }) => {
  const suffix = runSuffix();
  const tv = await tvClient(playwright);
  const start = await startPairing(tv, `Guest room Roku ${suffix}`, `e2e-decline-${suffix}`);
  await openApp(page, "/settings");
  await findTv(page, start.pairCode);
  await tvSection(page).getByRole("button", { name: "Decline" }).click();
  await expect(tvSection(page).getByText("Declined.", { exact: false })).toBeVisible();
  await expect(tvSection(page).getByTestId("tv-pair-form")).toBeVisible();
  expect(await poll(tv, start.pollToken)).toEqual({ status: "expired" });
  // A made-up code is explained, and nothing is created.
  await tvSection(page).getByLabel("Code on the TV").fill("0O0");
  await tvSection(page).getByRole("button", { name: "Find TV" }).click();
  await expect(tvSection(page).getByText(/Codes are 6 letters and digits/)).toBeVisible();
  await tv.dispose();
});

test("cancel all waiting codes: every TV showing a code reads expired; a text/plain POST is refused", async ({ page, playwright }) => {
  const suffix = runSuffix();
  const tv = await tvClient(playwright);
  // A web page can only send text/plain cross-site without a preflight: refused, nothing created.
  const sneaky = await tv.post("/api/tv/pair/start", { headers: { "Content-Type": "text/plain" }, data: JSON.stringify({ deviceName: "Evil page" }) });
  expect(sneaky.status()).toBe(415);
  const a = await startPairing(tv, `Spare Roku A ${suffix}`, `e2e-cancel-a-${suffix}`);
  const b = await startPairing(tv, `Spare Roku B ${suffix}`, `e2e-cancel-b-${suffix}`);
  await openApp(page, "/settings");
  const waiting = tvSection(page).getByTestId("tv-waiting-codes");
  await expect(waiting).toContainText("waiting for approval");
  await waiting.getByRole("button", { name: "Cancel all waiting codes" }).click();
  await waiting.getByRole("button", { name: "Tap again to cancel them" }).click();
  await expect(tvSection(page).getByText(/^Cancelled \d+ waiting codes?\./)).toBeVisible();
  await expect(tvSection(page).getByTestId("tv-waiting-codes")).toHaveCount(0);
  expect(await poll(tv, a.pollToken)).toEqual({ status: "expired" });
  expect(await poll(tv, b.pollToken)).toEqual({ status: "expired" });
  await tv.dispose();
});

test.describe("phone", () => {
  const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true } as const;
  test.use(PHONE);

  async function snap(page: Page, testInfo: TestInfo, name: string): Promise<void> {
    const file = process.env.E2E_SCREENSHOTS === "1" ? path.join(ROOT_DIR, "docs", "screenshots", `${name}.png`) : testInfo.outputPath(`${name}.png`);
    await page.waitForTimeout(400);
    await page.screenshot({ path: file, animations: "disabled" });
    await testInfo.attach(name, { path: file, contentType: "image/png" });
  }

  test("phone: Settings › People › TVs with a paired TV and one waiting for approval", async ({ page, playwright }, testInfo) => {
    test.setTimeout(90_000);
    const suffix = runSuffix();
    const tv = await tvClient(playwright);
    // One paired TV (seen), then a second TV showing its code.
    const first = await startPairing(tv, "Living room Roku", `e2e-phone-a-${suffix}`);
    await openApp(page, "/settings");
    await findTv(page, first.pairCode);
    await tvSection(page).getByLabel("Name in SPOOLROOM").fill("Living room TV");
    await tvSection(page).getByRole("button", { name: "Approve" }).click();
    await expect(tvSection(page).getByText("Living room TV paired.")).toBeVisible();
    await page.waitForTimeout(first.intervalMs);
    const { token } = await poll(tv, first.pollToken);
    expect((await tv.get("/api/tv/dashboard", { headers: { Authorization: `Bearer ${token}` } })).status()).toBe(200);

    const second = await startPairing(tv, "Bedroom Roku TV", `e2e-phone-b-${suffix}`);
    await openApp(page, "/settings");
    await findTv(page, second.pairCode.toLowerCase());
    const section = tvSection(page);

    // Phone rules: 44 px targets, 16 px inputs, nothing wider than the screen.
    const heights = await section
      .locator("button")
      .filter({ visible: true })
      .evaluateAll((els) => els.map((el) => ({ name: el.textContent?.trim() ?? "", h: el.getBoundingClientRect().height })));
    expect(heights.filter((b) => b.h > 0 && b.h < 44), "buttons under 44 px").toEqual([]);
    const sizes = await section
      .locator("input:not([type=hidden])")
      .filter({ visible: true })
      .evaluateAll((els) => els.map((el) => Number.parseFloat(getComputedStyle(el).fontSize)));
    expect(sizes.length).toBeGreaterThan(0);
    for (const s of sizes) expect(s).toBeGreaterThanOrEqual(16);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    await section.evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().top - 72));
    await snap(page, testInfo, "tv-phone-settings-tvs");

    // Leave the server tidy: decline the waiting TV, revoke the paired one.
    await section.getByRole("button", { name: "Decline" }).click();
    await expect(section.getByTestId("tv-pair-form")).toBeVisible();
    const row = section.getByTestId("tv-row").filter({ has: page.getByTestId("tv-name").getByText("Living room TV", { exact: true }) });
    await row.getByRole("button", { name: /^Revoke/ }).click();
    await row.getByRole("button", { name: /Tap again to revoke/ }).click();
    await expect(row).toHaveCount(0);
    await tv.dispose();
  });
});
