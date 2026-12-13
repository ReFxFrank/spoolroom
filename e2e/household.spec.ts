import { expect, test, type Locator, type Page } from "@playwright/test";
import { openApp } from "./support/app";
import {
  INVALID_INVITE_TEXT,
  addVirtualAuthenticator,
  captureAction,
  createInvite,
  expectInvalidInvite,
  guestContext,
  joinWithPassword,
  newPassword,
  nextActionRequest,
  openJoin,
  ownerPassword,
  peopleSection,
  replayAction,
  runSuffix,
  signInWithPassword,
} from "./support/household";
import { ensureProduct, expireInvite, householdInfo, labelPhotoInfo, resetLabelPhotos, spoolAttribution } from "./support/seed";

// Household members (owner-invited accounts). The owner's rule: members can do everything except
// admin. Owner-only: Settings > People (invites, removing people, "Your name"), label-photo
// settings, backup download and restore, and setup.
//
// 1. Owner invites -> a fresh browser joins with a name and a password -> signed in as the member
//    -> adds a spool and weighs it (history and Home say "by <member>", the rows record the
//    member) -> signs in again on a "second device" with Name + password -> owner-only parts are
//    hidden in Settings AND refused when called directly (backup GET/restore POST: 403; replayed
//    createInvite / label-photo Server Actions: redirected to Settings, nothing changed) -> the
//    owner removes the member -> both member browsers are signed out on their next request and
//    can't sign in again. Opening the used link again shows the generic message.
// 2. Owner password sign-in with a blank Name (and the old "spoolroom" username) still works.
// 3. Expired, revoked and made-up invite links all show the same generic message.
// 4. Passkeys, with a CDP virtual authenticator: (a) a member creates their passkey on the join
//    page; (b) a member adds one in Settings, signs out and back in with it (discoverable: the
//    credential decides who it is), and after removal the same passkey is refused.
// 5. The sidebar's "Keyboard shortcuts" disclosure (fine pointers only); N still works.
//
// Bad invite links count toward the per-IP sign-in limit (5 failures per 15 minutes, reset by a
// success), so tests that open bad links start with a successful sign-in.

/** The test product members add (its own brand, so no other spec's empty-spool weights change). */
const HOUSEHOLD_PRODUCT = {
  brandName: "Household E2E",
  line: null,
  material: "PLA",
  colorName: "Test Household Blue",
  storeHex: "#3366CC",
  netWeightG: 1000,
  defaultPriceCents: null,
};

/** The owner's display name for these tests ("by <name>", invite page). */
const OWNER_NAME = "Robin";

async function setOwnerName(page: Page, name: string): Promise<void> {
  await openApp(page, "/settings");
  const people = peopleSection(page);
  const field = people.getByLabel("Your name");
  if ((await field.inputValue()) === name) return;
  await field.fill(name);
  await people.getByRole("button", { name: "Save", exact: true }).click();
  await expect(people.getByText("Name saved")).toBeVisible();
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The usage history rows (newest first) end with " · by <name>", one per expected name. */
async function expectUsageBy(history: Locator, names: string[]): Promise<void> {
  const by = history.getByTestId("usage-by");
  await expect(by).toHaveCount(names.length);
  await expect(by).toHaveText(names.map((n) => new RegExp(`· by ${escapeRe(n)}$`)));
}

async function removeMember(page: Page, loginName: string, displayName: string): Promise<void> {
  await openApp(page, "/settings");
  const row = peopleSection(page).getByTestId(`member-${loginName}`);
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: `Remove ${displayName}` }).click();
  await row.getByRole("button", { name: `Tap again to remove ${displayName}` }).click();
  await expect(peopleSection(page).getByTestId(`member-${loginName}`)).toHaveCount(0);
}

test.afterAll(() => {
  resetLabelPhotos();
});

// ---------------------------------------------------------------------------
// 1. Invite, join, work, owner-only refusals, removal
// ---------------------------------------------------------------------------

test("owner invites, the member joins with a password, adds and weighs a spool, is refused admin, and is signed out when removed", async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  const suffix = runSuffix();
  const displayName = `Alex ${suffix}`;
  const loginName = `alex${suffix}`;
  const password = newPassword();
  const productId = ensureProduct(HOUSEHOLD_PRODUCT);
  resetLabelPhotos();

  // --- Owner: name, invite link, and a captured label-photo settings save -------------------
  await setOwnerName(page, OWNER_NAME);
  await openApp(page, "/settings");
  const invite = await createInvite(page, displayName);
  const invitesBefore = householdInfo().invites.length;

  const labelPhotos = page.getByRole("region", { name: "Label photos" });
  await labelPhotos.getByTestId("label-photo-cap").fill("37");
  const labelRequest = nextActionRequest(page);
  await labelPhotos.getByTestId("label-photo-settings").getByRole("button", { name: "Save", exact: true }).click();
  const labelAction = await captureAction(await labelRequest);
  await expect.poll(() => labelPhotoInfo().capCents).toBe(3700);
  resetLabelPhotos();
  expect(labelPhotoInfo()).toMatchObject({ enabled: true, capCents: 5000 });

  // --- Member joins in a fresh browser ----------------------------------------------------------
  const memberContext = await guestContext(browser);
  const member = await memberContext.newPage();
  const joinForm = await openJoin(member, invite.url);
  await expect(joinForm.getByTestId("join-invited")).toHaveText(`${OWNER_NAME} invited you to SPOOLROOM as ${displayName}.`);
  await joinWithPassword(member, invite.url, loginName, password, displayName);

  const joined = householdInfo().members.find((m) => m.loginName === loginName);
  expect(joined).toMatchObject({ displayName, hasPassword: true, removedAt: null, passkeys: 0 });
  expect(joined!.sessions).toBe(1);
  const usedInvite = householdInfo().invites.find((i) => i.displayName === displayName);
  expect(usedInvite).toMatchObject({ usedByMemberId: joined!.id, revokedAt: null });
  expect(usedInvite!.usedAt).not.toBeNull();

  // The link worked once: opening it again (any browser) gets the generic message.
  const reuseContext = await guestContext(browser);
  await expectInvalidInvite(await reuseContext.newPage(), invite.url);
  await reuseContext.close();

  // --- Member adds a spool and weighs it ---------------------------------------------------------
  await openApp(member, `/inventory/new?product=${productId}`);
  await member.getByRole("button", { name: "Add spool", exact: true }).click();
  await expect(member).toHaveURL(/\/inventory\/S-\d{4,}$/, { timeout: 15_000 });
  const code = /S-\d{4,}/.exec(member.url())![0];
  const history = member.getByRole("region", { name: "Usage history" });
  await expectUsageBy(history, [displayName]);

  await member.getByRole("region", { name: "Remaining and actions" }).getByRole("button", { name: "Weigh in" }).click();
  const weigh = member.getByRole("dialog", { name: `Weigh ${code}` });
  await expect(weigh).toBeVisible();
  await weigh.getByLabel("Scale reading").fill("950");
  const empty = weigh.getByRole("textbox", { name: /^Empty spool weight/ });
  if ((await empty.inputValue()) === "") await empty.fill("200");
  await weigh.getByRole("button", { name: "Save weigh-in" }).click();
  await expect(weigh).toBeHidden();
  await expect(history.getByText("Weigh-in", { exact: true })).toBeVisible();
  await expectUsageBy(history, [displayName, displayName]);

  // The rows record the member (not the owner).
  const attribution = spoolAttribution(code);
  expect(attribution.createdByMemberId).toBe(joined!.id);
  expect(attribution.events.map((e) => [e.kind, e.createdByMemberId])).toEqual([
    ["initial", joined!.id],
    ["weigh_in", joined!.id],
  ]);

  // Home's Recently added says who added it; the owner sees the same names.
  await openApp(member, "/");
  const recent = member.getByRole("region", { name: "Recently added" });
  await expect(recent.getByTestId("recent-added-by").filter({ hasText: `Added by ${displayName}` }).first()).toBeVisible();
  await openApp(page, `/inventory/${code}`);
  await expectUsageBy(page.getByRole("region", { name: "Usage history" }), [displayName, displayName]);

  // --- Same member, second device: Name + password sign-in -------------------------------------
  const secondContext = await guestContext(browser);
  const second = await secondContext.newPage();
  await signInWithPassword(second, loginName, password);

  // --- Member's Settings: owner-only parts are hidden ---------------------------------------------
  await openApp(member, "/settings");
  await expect(member.getByTestId("member-account")).toContainText(`Signed in as ${displayName}`);
  await expect(member.getByTestId("member-account")).toContainText(loginName);
  await expect(member.getByTestId("member-account")).toContainText(`Ask ${OWNER_NAME} to invite or remove people.`);
  await expect(peopleSection(member)).toHaveCount(0);
  await expect(member.getByTestId("people-settings")).toHaveCount(0);
  await expect(member.getByRole("button", { name: "Create invite link" })).toHaveCount(0);
  await expect(member.getByRole("link", { name: "Download backup (JSON)" })).toHaveCount(0);
  await expect(member.getByRole("link", { name: "Export spools (CSV)" })).toBeVisible();
  await expect(member.getByTestId("backup-note")).toHaveText(`Backups and restores: Ask ${OWNER_NAME} to download or restore a backup.`);
  await expect(member.getByRole("region", { name: "Restore from backup" })).toHaveCount(0);
  const memberLabelPhotos = member.getByRole("region", { name: "Label photos" });
  await expect(memberLabelPhotos.getByTestId("label-photo-headline")).toBeVisible();
  await expect(memberLabelPhotos.getByTestId("label-photo-owner-only")).toHaveText(`Ask ${OWNER_NAME} to change label-photo settings.`);
  await expect(memberLabelPhotos.getByTestId("label-photo-enabled")).toHaveCount(0);
  await expect(memberLabelPhotos.getByTestId("label-photo-cap")).toHaveCount(0);
  // The Bambu account connection (Phase 5) is the owner's: status and sync log, no controls.
  await expect(member.getByTestId("settings-printer-sync")).toBeVisible();
  await openApp(member, "/settings/printers");
  await expect(member.getByTestId("bambu-account-readonly")).toBeVisible();
  await expect(member.getByTestId("printer-sync-ask-owner")).toContainText(`Ask ${OWNER_NAME} to`);
  await expect(member.getByTestId("bambu-account")).toHaveCount(0);
  await expect(member.getByTestId("bambu-connect")).toHaveCount(0);
  await expect(member.getByTestId("status-request-switch")).toHaveCount(0);
  await expect(member.getByTestId("status-requests-readonly")).toContainText(`Ask ${OWNER_NAME} to change this.`);
  await expect(member.getByRole("region", { name: "Sync log" })).toBeVisible();
  await openApp(member, "/settings");
  // Their own sign-in methods are theirs to manage.
  await expect(member.getByRole("region", { name: "Passkeys" })).toBeVisible();
  await expect(member.getByRole("region", { name: "Password" }).getByRole("button", { name: /Change password/ })).toBeVisible();

  // --- ...and refused when called directly ----------------------------------------------------------
  const backup = await memberContext.request.get("/api/backup", { maxRedirects: 0 });
  expect(backup.status()).toBe(403);
  expect(await backup.json()).toEqual({ error: "Only the owner can do that." });
  const restore = await memberContext.request.post("/api/backup/restore", {
    headers: { origin: new URL(invite.url).origin },
    multipart: {
      confirm: "RESTORE",
      file: { name: "backup.json", mimeType: "application/json", buffer: Buffer.from("{}") },
    },
    maxRedirects: 0,
  });
  expect(restore.status()).toBe(403);
  expect(await restore.json()).toEqual({ error: "Only the owner can do that." });

  // The owner's own createInvite request, replayed with the member's cookies: redirected to
  // Settings with the owner-only note, and no invite is made.
  const replayedInvite = await replayAction(memberContext, invite.action);
  expect(replayedInvite.status()).toBe(200);
  expect(replayedInvite.headers()["x-action-redirect"]).toMatch(/^\/settings\?owner-only=1;/);
  expect(householdInfo().invites.length).toBe(invitesBefore);
  // Same for the label-photo settings save (it would set the cap to $37).
  const replayedLabel = await replayAction(memberContext, labelAction);
  expect(replayedLabel.status()).toBe(200);
  expect(replayedLabel.headers()["x-action-redirect"]).toMatch(/^\/settings\?owner-only=1;/);
  expect(labelPhotoInfo()).toMatchObject({ enabled: true, capCents: 5000 });
  // Where the redirect lands: the "for the owner" note.
  await openApp(member, "/settings?owner-only=1");
  await expect(member.getByTestId("owner-only-notice")).toHaveText(`That page is for the owner. Ask ${OWNER_NAME} to help with it.`);
  // The owner sees no such note.
  await openApp(page, "/settings?owner-only=1");
  await expect(page.getByTestId("owner-only-notice")).toHaveCount(0);

  // Setup is the owner's, once: a member can't reach the setup form.
  await member.goto("/setup");
  await expect(member).not.toHaveURL(/\/setup$/);
  await expect(member.getByLabel("Setup token")).toHaveCount(0);

  // The owner's backup never carries sign-in data or the household tables.
  const ownerBackup = await page.request.get("/api/backup");
  expect(ownerBackup.status()).toBe(200);
  const backupText = await ownerBackup.text();
  for (const secret of [loginName, "household_members", "household_invites", "password_hash", "passwordHash", "webauthn"]) {
    expect(backupText, `backup contains ${secret}`).not.toContain(secret);
  }

  // --- Owner removes the member ------------------------------------------------------------------
  await removeMember(page, loginName, displayName);
  const removed = householdInfo().members.find((m) => m.id === joined!.id);
  expect(removed).toMatchObject({ sessions: 0, passkeys: 0, knownDevices: 0 });
  expect(removed!.removedAt).not.toBeNull();

  // Both member browsers are signed out on their next request.
  await member.goto("/inventory");
  await expect(member).toHaveURL((u) => u.pathname === "/login");
  await second.goto(`/inventory/${code}`);
  await expect(second).toHaveURL((u) => u.pathname === "/login");
  const afterRemoval = await memberContext.request.get("/api/backup", { maxRedirects: 0 });
  expect(afterRemoval.status()).toBe(401);

  // And can't sign in again with the old name and password.
  await member.getByLabel(/^Name/).fill(loginName);
  await member.getByLabel("Password", { exact: true }).fill(password);
  await member.getByRole("button", { name: "Sign in with password" }).click();
  await expect(member.getByRole("alert").filter({ hasText: "That name and password didn't match." })).toBeVisible();
  await expect(member).toHaveURL((u) => u.pathname === "/login");

  // Their history stays attributed after removal.
  await openApp(page, `/inventory/${code}`);
  await expectUsageBy(page.getByRole("region", { name: "Usage history" }), [displayName, displayName]);

  await secondContext.close();
  await memberContext.close();
});

// ---------------------------------------------------------------------------
// 2. Owner sign-in stays backwards compatible
// ---------------------------------------------------------------------------

test("owner password sign-in with a blank Name (or the old 'spoolroom' username) is the owner", async ({ browser }) => {
  test.setTimeout(60_000);
  for (const name of ["", "spoolroom"]) {
    const context = await guestContext(browser);
    const page = await context.newPage();
    await signInWithPassword(page, name, ownerPassword());
    await openApp(page, "/settings");
    await expect(peopleSection(page)).toBeVisible();
    await expect(page.getByTestId("member-account")).toHaveCount(0);
    await context.close();
  }
});

// ---------------------------------------------------------------------------
// 3. Bad invite links: one generic message
// ---------------------------------------------------------------------------

test("expired, revoked and made-up invite links show the same generic message", async ({ page, browser }) => {
  test.setTimeout(90_000);
  // A success from this IP first, so earlier bad links can't trip the per-IP limit.
  const ownerContext = await guestContext(browser);
  await signInWithPassword(await ownerContext.newPage(), "", ownerPassword());
  await ownerContext.close();

  const suffix = runSuffix();
  await openApp(page, "/settings");
  const expired = await createInvite(page, `Expired ${suffix}`);
  const revoked = await createInvite(page, `Revoked ${suffix}`);

  // Revoke from Open invites (tap twice).
  const row = peopleSection(page).getByTestId("pending-invite").filter({ hasText: `Revoked ${suffix}` });
  await row.getByRole("button", { name: `Revoke invite for Revoked ${suffix}` }).click();
  await row.getByRole("button", { name: /Tap again to revoke/ }).click();
  await expect(peopleSection(page).getByTestId("pending-invite").filter({ hasText: `Revoked ${suffix}` })).toHaveCount(0);
  expect(householdInfo().invites.find((i) => i.displayName === `Revoked ${suffix}`)!.revokedAt).not.toBeNull();

  // Expire the other one (24 h is the app's rule; the test moves the clock on that row only).
  expect(expireInvite(`Expired ${suffix}`)).toBe(1);

  const guest = await guestContext(browser);
  const visitor = await guest.newPage();
  await expectInvalidInvite(visitor, expired.url);
  await expectInvalidInvite(visitor, revoked.url);
  // A made-up token of the right shape, and a malformed one, read exactly the same.
  const origin = new URL(expired.url).origin;
  await expectInvalidInvite(visitor, `${origin}/join/${"A".repeat(43)}`);
  // The join API answers the same generic 404 for a bad token.
  const api = await guest.request.post("/api/auth/join/complete", {
    headers: { origin },
    data: { token: new URL(revoked.url).pathname.split("/").pop(), loginName: `nobody${suffix}`, password: "long-enough-password", confirm: "long-enough-password" },
  });
  expect(api.status()).toBe(404);
  expect((await api.json()).error).toBe(INVALID_INVITE_TEXT);
  expect(householdInfo().members.some((m) => m.loginName === `nobody${suffix}`)).toBe(false);
  await guest.close();

  // The expired invite no longer shows as open.
  await openApp(page, "/settings");
  await expect(peopleSection(page).getByTestId("pending-invite").filter({ hasText: `Expired ${suffix}` })).toHaveCount(0);

  // Leave the IP's failure count clean for the specs after this one.
  const after = await guestContext(browser);
  await signInWithPassword(await after.newPage(), "", ownerPassword());
  await after.close();
});

// ---------------------------------------------------------------------------
// 4. Passkeys (CDP virtual authenticator)
// ---------------------------------------------------------------------------

test("a member joins with a passkey created on the join page", async ({ page, browser }) => {
  test.setTimeout(90_000);
  const suffix = runSuffix();
  const displayName = `Kim ${suffix}`;
  const loginName = `kim${suffix}`;

  await openApp(page, "/settings");
  const invite = await createInvite(page, displayName);

  const memberContext = await guestContext(browser);
  const member = await memberContext.newPage();
  const authenticator = await addVirtualAuthenticator(member);
  const form = await openJoin(member, invite.url);
  await form.getByLabel("Sign-in name").fill(loginName);
  await expect(form.getByTestId("join-with-passkey")).toBeChecked();
  await form.getByRole("button", { name: `Join as ${displayName}` }).click();
  // No error under the passkey box (e.g. "The passkey request expired"), and on to Home.
  await expect(member).toHaveURL((u) => u.pathname === "/", { timeout: 15_000 });
  await expect(member.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();

  const creds = await authenticator.credentials();
  expect(creds).toHaveLength(1);
  expect(creds[0]).toMatchObject({ isResidentCredential: true, rpId: "localhost" });
  const joined = householdInfo().members.find((m) => m.loginName === loginName);
  expect(joined).toMatchObject({ displayName, hasPassword: false, passkeys: 1, sessions: 1 });

  // Settings: their own passkey only, and a "Set password" offer (they have none).
  await openApp(member, "/settings");
  await expect(member.getByTestId("member-account")).toContainText(`Signed in as ${displayName}`);
  await expect(member.getByRole("region", { name: "Passkeys" }).getByRole("listitem")).toHaveCount(1);
  await expect(member.getByRole("region", { name: "Password" }).getByRole("button", { name: /Set password/ })).toBeVisible();

  await removeMember(page, loginName, displayName);
  await memberContext.close();
});

test("a member's own passkey signs them in as the member, and is refused once they are removed", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const suffix = runSuffix();
  const displayName = `Lee ${suffix}`;
  const loginName = `lee${suffix}`;

  await openApp(page, "/settings");
  const invite = await createInvite(page, displayName);

  const memberContext = await guestContext(browser);
  const member = await memberContext.newPage();
  const authenticator = await addVirtualAuthenticator(member);
  await joinWithPassword(member, invite.url, loginName, newPassword(), displayName);

  // Settings > Passkeys > Add a passkey (the same /setup/passkey page the owner uses).
  await openApp(member, "/settings");
  await member.getByRole("region", { name: "Passkeys" }).getByRole("link", { name: "Add a passkey" }).click();
  await expect(member).toHaveURL(/\/setup\/passkey/);
  await member.getByLabel(/^Name/).fill("E2E authenticator");
  await member.getByRole("button", { name: "Add a passkey" }).click();
  await expect(member.getByRole("status")).toContainText("Passkey “E2E authenticator” added.");
  expect(await authenticator.credentials()).toHaveLength(1);
  const joined = householdInfo().members.find((m) => m.loginName === loginName);
  expect(joined).toMatchObject({ displayName, hasPassword: true, passkeys: 1 });
  await openApp(member, "/settings");
  await expect(member.getByRole("region", { name: "Passkeys" }).getByRole("listitem")).toHaveCount(1);
  await expect(member.getByRole("region", { name: "Passkeys" })).toContainText("E2E authenticator");

  // Sign out, then sign in with the passkey: the credential decides it is this member.
  await memberContext.clearCookies();
  await member.goto("/login");
  // The login page also starts conditional (autofill) mediation, which the virtual authenticator
  // answers at once with the only credential, so it may sign in before any tap; else tap the button.
  await member.getByRole("button", { name: "Sign in with passkey" }).click({ timeout: 3_000 }).catch(() => undefined);
  await expect(member).toHaveURL((u) => u.pathname === "/", { timeout: 15_000 });
  await openApp(member, "/settings");
  await expect(member.getByTestId("member-account")).toContainText(`Signed in as ${displayName}`);
  await expect(peopleSection(member)).toHaveCount(0);

  // Owner removes them: signed out at once, and the same passkey is refused.
  await removeMember(page, loginName, displayName);
  expect(householdInfo().members.find((m) => m.id === joined!.id)).toMatchObject({ sessions: 0, passkeys: 0, knownDevices: 0 });
  await member.goto("/settings");
  await expect(member).toHaveURL((u) => u.pathname === "/login");
  // Conditional mediation (or the button) presents the deleted credential: the server refuses it.
  await member.getByRole("button", { name: "Sign in with passkey" }).click({ timeout: 3_000 }).catch(() => undefined);
  await expect(member.locator(".field-error[role=alert]")).toBeVisible();
  await member.waitForTimeout(1_000);
  await expect(member).toHaveURL((u) => u.pathname === "/login");

  await memberContext.close();
  // A success from this IP, so the refused passkey doesn't count against later sign-ins.
  const after = await guestContext(browser);
  await signInWithPassword(await after.newPage(), "", ownerPassword());
  await after.close();
});

// ---------------------------------------------------------------------------
// 5. Sidebar: the keyboard shortcuts hint (the old "N New spool" line read like an error)
// ---------------------------------------------------------------------------

test("sidebar: 'Keyboard shortcuts' is a disclosure shown only with a fine pointer, and N still opens Add spools", async ({ page, browser }) => {
  await openApp(page, "/");
  const hint = page.getByTestId("shortcut-hint");
  const fine = await page.evaluate(() => matchMedia("(hover: hover) and (pointer: fine)").matches);
  expect(fine, "desktop Chrome has a mouse").toBe(true);
  await expect(hint).toBeVisible();
  await expect(hint.locator("summary")).toHaveText(/Keyboard shortcuts/);
  await expect(hint.getByText("for a new spool")).toBeHidden();
  await hint.locator("summary").click();
  await expect(hint.getByRole("listitem")).toHaveText([/Press\s*N\s*for a new spool/, /Press\s*S\s*to scan/, /Press\s*\/\s*to search/]);
  await expect(page.getByText(/^N\s*New spool$/)).toHaveCount(0);

  // The shortcut itself still works.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("n");
  await expect(page).toHaveURL((u) => u.pathname === "/inventory/new");

  // A wide touch screen (tablet in landscape) without a mouse: the hint follows the media query.
  const touch = await guestContext(browser, {
    storageState: await page.context().storageState(),
    viewport: { width: 1280, height: 800 },
    hasTouch: true,
    isMobile: true,
  });
  const tablet = await touch.newPage();
  await openApp(tablet, "/");
  const tabletFine = await tablet.evaluate(() => matchMedia("(hover: hover) and (pointer: fine)").matches);
  if (tabletFine) await expect(tablet.getByTestId("shortcut-hint")).toBeVisible();
  else await expect(tablet.getByTestId("shortcut-hint")).toBeHidden();
  await touch.close();
});
