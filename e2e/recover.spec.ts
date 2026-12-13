import { execFileSync } from "node:child_process";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { BASE_URL, ROOT_DIR, STORAGE_STATE_FILE } from "./env.mjs";
import { openApp } from "./support/app";
import { addVirtualAuthenticator, guestContext, newPassword, ownerPassword, signInWithPassword } from "./support/household";
import { E2E_DATABASE_PATH } from "./support/seed";

// Owner account recovery: a link made ON THE SERVER by ops/docker/recover-owner.mjs (run here as the
// real command against the test server's database, while the server keeps running), then finished
// in a signed-out browser.
//
// 1. A made-up link and a replaced link get the one generic message; a signed-in browser is asked
//    to sign out first. Recovery #1 (no passkeys yet): new password, signed in, the old owner
//    browser is signed out, the link is used up, a passkey is added on the next step.
// 2. Recovery #2 removes that passkey (the box is ticked by default), Settings says when the
//    account was recovered, the new password signs in and the old one doesn't.
//
// Recovery changes the owner's password and signs every owner session out. afterAll (which also
// runs when the test fails) puts things back the way the other specs expect them: one more
// recovery sets the original e2e owner password again, and its fresh owner session is written to
// the shared storage state file. So no spec ever depends on this one passing or on running order.

const SHOTS = path.join(ROOT_DIR, "e2e", ".design-review", "recover");
const INVALID_TEXT = "This recovery link doesn't work. It may have been used, replaced by a newer one or expired. Make a new one on the server.";

/** Runs the server command against the test database and returns the link it printed. */
function makeRecoveryLink(args: string[] = []): string {
  const out = execFileSync(process.execPath, [path.join(ROOT_DIR, "ops", "docker", "recover-owner.mjs"), ...args], {
    cwd: ROOT_DIR,
    env: { ...process.env, DATABASE_PATH: E2E_DATABASE_PATH, APP_URL: BASE_URL },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 30_000,
  });
  const link = new RegExp(`${BASE_URL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/recover/[A-Za-z0-9_-]{43}`).exec(out)?.[0];
  if (!link) throw new Error("recover-owner.mjs printed no link");
  return link;
}

async function expectInvalid(page: Page, url: string): Promise<void> {
  await page.goto(url);
  const invalid = page.getByTestId("recover-invalid");
  await expect(invalid).toBeVisible();
  await expect(invalid.getByRole("alert")).toHaveText(INVALID_TEXT);
  await expect(page.getByTestId("recover-form")).toHaveCount(0);
}

async function seriousFindings(page: Page): Promise<string[]> {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  return results.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.help}`);
}

/** Fills and submits the recovery form, landing on the passkey step. */
async function recover(page: Page, password: string): Promise<void> {
  const form = page.getByTestId("recover-form");
  await form.getByLabel("New password", { exact: true }).fill(password);
  await form.getByLabel("Confirm new password").fill(password);
  await form.getByRole("button", { name: "Set password and sign in" }).click();
  await expect(page).toHaveURL(/\/setup\/passkey\?recovered=1/, { timeout: 15_000 });
  await expect(page.getByTestId("passkey-step-notice")).toContainText("Owner account recovered");
}

test.describe.configure({ mode: "serial" });

/** The e2e owner password from before this spec (written by e2e/auth.setup.ts); restored in afterAll. */
let originalPassword = "";

test.beforeAll(() => {
  originalPassword = ownerPassword();
});

test.afterAll(async ({ browser }) => {
  if (!originalPassword) return;
  // A fresh signed-out browser, so whatever state the test left behind doesn't matter.
  const context = await guestContext(browser);
  try {
    const page = await context.newPage();
    await page.goto(makeRecoveryLink());
    await expect(page.getByTestId("recover-form")).toBeVisible();
    // Any passkey a half-finished run left on the owner goes too (the box is ticked by default).
    await recover(page, originalPassword);
    await page.getByRole("link", { name: "Skip for now" }).click();
    await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();
    await context.storageState({ path: STORAGE_STATE_FILE });
  } finally {
    await context.close();
  }
});

test("owner recovery with a server-made link, twice: passwords, sessions, passkeys, notice", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const oldPassword = originalPassword;

  // The owner's existing browser (the saved storage state) is signed in.
  await openApp(page, "/settings");

  const guest = await guestContext(browser, { viewport: { width: 390, height: 844 } });
  const phone = await guest.newPage();
  try {
    // A made-up link and a replaced one: the same generic message.
    await expectInvalid(phone, `${BASE_URL}/recover/${"x".repeat(43)}`);
    const replaced = makeRecoveryLink();
    const link1 = makeRecoveryLink();
    await expectInvalid(phone, replaced);

    // A signed-in browser is asked to sign out first (the link stays usable).
    await page.goto(link1);
    await expect(page.getByTestId("recover-signed-in")).toBeVisible();

    // The form, phone size, light and dark: no serious axe findings, screenshots for the design review.
    for (const scheme of ["light", "dark"] as const) {
      await phone.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      await phone.goto(link1);
      await expect(phone.getByTestId("recover-form")).toBeVisible();
      await expect(phone.getByTestId("recover-remove-passkeys")).toHaveCount(0); // no owner passkeys yet
      expect(await seriousFindings(phone)).toEqual([]);
      await phone.screenshot({ path: path.join(SHOTS, `recover-phone-${scheme}.png`), fullPage: true, animations: "disabled" });
    }
    await phone.emulateMedia({ colorScheme: "light" });

    // A too-short password is refused on the page; nothing is used up.
    await phone.getByLabel("New password", { exact: true }).fill("short");
    await phone.getByLabel("Confirm new password").fill("short");
    await phone.getByRole("button", { name: "Set password and sign in" }).click();
    await expect(phone.getByText("Use at least 12 characters.")).toBeVisible();

    // Recovery #1.
    const password1 = newPassword();
    await recover(phone, password1);
    await phone.screenshot({ path: path.join(SHOTS, "recover-passkey-step-phone-light.png"), fullPage: true, animations: "disabled" });

    // The owner's old browser is signed out; the link is used up.
    await page.goto("/settings");
    await expect(page).toHaveURL(/\/login/);
    await expectInvalid(page, link1);

    // Step 2: add a passkey (CDP virtual authenticator, no OS prompt).
    const authenticator = await addVirtualAuthenticator(phone);
    await phone.getByRole("button", { name: "Add a passkey" }).click();
    await expect(phone.getByText(/Passkey .* added\./)).toBeVisible({ timeout: 15_000 });
    expect(await authenticator.credentials()).toHaveLength(1);
    await phone.getByRole("link", { name: "Continue to SPOOLROOM" }).click();
    await expect(phone.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();

    // Recovery #2 from the same phone: it must sign out first, then the passkey box is offered and ticked.
    const link2 = makeRecoveryLink();
    await phone.goto(link2);
    await expect(phone.getByTestId("recover-signed-in")).toBeVisible();
    await phone.getByRole("button", { name: "Sign out" }).click();
    await expect(phone).toHaveURL(/\/login/);
    await phone.goto(link2);
    const removeBox = phone.getByTestId("recover-remove-passkeys");
    await expect(removeBox).toBeChecked();
    await expect(phone.getByText("Also remove the owner's passkey")).toBeVisible();
    for (const scheme of ["light", "dark"] as const) {
      await phone.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      expect(await seriousFindings(phone)).toEqual([]);
      await phone.screenshot({ path: path.join(SHOTS, `recover-with-passkeys-phone-${scheme}.png`), fullPage: true, animations: "disabled" });
    }
    await phone.emulateMedia({ colorScheme: "light" });
    const password2 = newPassword();
    await recover(phone, password2);
    await expect(phone.getByText(/You have \d+ passkey/)).toHaveCount(0); // the old one was removed
    await phone.getByRole("link", { name: "Skip for now" }).click();
    await expect(phone.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();

    // Settings says it happened.
    await openApp(phone, "/settings");
    const notice = phone.getByTestId("owner-recovered-notice");
    await expect(notice).toContainText("Account recovered on");
    await expect(notice).toContainText("1 passkey was removed");

    // The old password no longer works; the new one does (in a fresh browser).
    const other = await guestContext(browser);
    try {
      const p = await other.newPage();
      await p.goto("/login");
      await p.getByLabel("Password", { exact: true }).fill(oldPassword);
      await p.getByRole("button", { name: "Sign in with password" }).click();
      await expect(p.getByText("That password didn't work.")).toBeVisible();
      await signInWithPassword(p, "", password2);
    } finally {
      await other.close();
    }
  } finally {
    await guest.close();
  }
});
