import { randomBytes } from "node:crypto";
import { expect, type APIResponse, type Browser, type BrowserContext, type BrowserContextOptions, type Locator, type Page, type Request } from "@playwright/test";
import { BASE_URL } from "../env.mjs";
import { readCredentials, readServerSecrets } from "./auth-files";

// Helpers for the household member specs: invites from Settings > People, fresh signed-out browser
// contexts for the invitee, joining, password sign-in, a virtual WebAuthn authenticator (CDP), and
// replaying a captured Server Action request with another person's cookies (to prove owner-only
// actions refuse a member even when the UI is bypassed).

/** Short per-run suffix (lowercase letters and digits) so names never clash on a reused server. */
export function runSuffix(): string {
  return randomBytes(4).toString("hex").replace(/[^a-z0-9]/g, "").slice(0, 6);
}

/** A fresh, signed-out browser context on the test server (no owner cookies). */
export async function guestContext(browser: Browser, options: BrowserContextOptions = {}): Promise<BrowserContext> {
  return browser.newContext({
    baseURL: BASE_URL,
    storageState: { cookies: [], origins: [] },
    serviceWorkers: "block",
    ...options,
  });
}

/** The owner's generated password for this server run (written by e2e/auth.setup.ts). */
export function ownerPassword(): string {
  const saved = readCredentials(readServerSecrets().runId);
  if (!saved) throw new Error("no saved owner password for this server run; the setup project must run first");
  return saved.password;
}

/** A password that satisfies the app's policy (12+ characters). Never printed. */
export function newPassword(): string {
  return `hh-${randomBytes(12).toString("base64url")}`;
}

/** Settings > People (owner only). */
export function peopleSection(page: Page): Locator {
  return page.getByRole("region", { name: "People", exact: true });
}

/** Waits for the next Server Action POST (it carries a Next-Action header) made by `page`. */
export function nextActionRequest(page: Page): Promise<Request> {
  return page.waitForRequest((r) => r.method() === "POST" && Boolean(r.headers()["next-action"]), { timeout: 15_000 });
}

/** A Server Action request as the browser sent it, minus the cookies. */
export type CapturedAction = { url: string; headers: Record<string, string>; body: Buffer };

export async function captureAction(request: Request): Promise<CapturedAction> {
  const all = await request.allHeaders();
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(all)) {
    const k = key.toLowerCase();
    if (k === "cookie" || k === "host" || k === "content-length" || k.startsWith(":")) continue;
    headers[k] = value;
  }
  headers.origin = BASE_URL;
  const body = request.postDataBuffer();
  if (!body) throw new Error("the captured Server Action request has no body");
  return { url: request.url(), headers, body };
}

/** Sends the captured Server Action again, byte for byte, with `context`'s cookies. */
export async function replayAction(context: BrowserContext, action: CapturedAction): Promise<APIResponse> {
  return context.request.post(action.url, { headers: action.headers, data: action.body, maxRedirects: 0 });
}

/**
 * Settings > People > Invite someone: creates an invite for `displayName` and returns the link
 * shown once in the invite box, plus the captured createInviteAction request.
 */
export async function createInvite(page: Page, displayName: string): Promise<{ url: string; action: CapturedAction }> {
  const people = peopleSection(page);
  await expect(people).toBeVisible();
  await people.getByLabel("Their name").fill(displayName);
  const requested = nextActionRequest(page);
  await people.getByRole("button", { name: "Create invite link" }).click();
  const action = await captureAction(await requested);
  const box = people.getByTestId("invite-link");
  await expect(box).toBeVisible();
  await expect(box).toContainText(displayName);
  const url = await box.getByTestId("invite-url").inputValue();
  expect(url).toMatch(new RegExp(`^${BASE_URL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/join/[A-Za-z0-9_-]{43}$`));
  await expect(people.getByTestId("pending-invite").filter({ hasText: displayName })).toBeVisible();
  return { url, action };
}

/** The join form, once React has hydrated it (the passkey box is enabled only in the browser). */
export async function openJoin(page: Page, url: string): Promise<Locator> {
  await page.goto(url);
  const form = page.getByTestId("join-form");
  await expect(form).toBeVisible();
  await expect(form.getByTestId("join-with-passkey")).toBeEnabled();
  return form;
}

/** Joins with a sign-in name and a password only (no passkey), then lands on Home. */
export async function joinWithPassword(page: Page, url: string, loginName: string, password: string, displayName: string): Promise<void> {
  const form = await openJoin(page, url);
  await form.getByLabel("Sign-in name").fill(loginName);
  await form.getByTestId("join-with-passkey").uncheck();
  await form.getByLabel("Password", { exact: true }).fill(password);
  await form.getByLabel("Repeat the password").fill(password);
  await form.getByRole("button", { name: `Join as ${displayName}` }).click();
  await expect(page).toHaveURL((u) => u.pathname === "/", { timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();
}

/** The generic message every unknown, used, revoked or expired invite link gets. */
export const INVALID_INVITE_TEXT = "This invite link doesn't work. It may have been used, revoked or expired. Ask for a new one.";

/** Opens an invite link and expects the one generic "doesn't work" answer (and no join form). */
export async function expectInvalidInvite(page: Page, url: string): Promise<void> {
  await page.goto(url);
  const invalid = page.getByTestId("invite-invalid");
  await expect(invalid).toBeVisible();
  await expect(invalid.getByRole("alert")).toHaveText(INVALID_INVITE_TEXT);
  await expect(invalid.getByRole("link", { name: "Go to sign in" })).toBeVisible();
  await expect(page.getByTestId("join-form")).toHaveCount(0);
}

/**
 * Password sign-in on /login. `name` blank = the owner. With no passkey of their own, the person
 * is offered one at /setup/passkey; "Skip for now" goes on to Home.
 */
export async function signInWithPassword(page: Page, name: string, password: string): Promise<void> {
  await page.goto("/login");
  if (name) await page.getByLabel(/^Name/).fill(name);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in with password" }).click();
  await expect(page).toHaveURL(/\/setup\/passkey/, { timeout: 15_000 });
  await page.getByRole("link", { name: "Skip for now" }).click();
  await expect(page).toHaveURL((u) => u.pathname === "/");
  await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();
}

/**
 * A CDP virtual authenticator (platform, resident keys, user verification that always passes),
 * so navigator.credentials.create/get succeed without any OS prompt. Chromium only.
 */
export async function addVirtualAuthenticator(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  return {
    async credentials() {
      const { credentials } = await cdp.send("WebAuthn.getCredentials", { authenticatorId });
      return credentials;
    },
  };
}
