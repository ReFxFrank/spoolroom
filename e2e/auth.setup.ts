import { randomBytes } from "node:crypto";
import { expect, test as setup } from "@playwright/test";
import { STORAGE_STATE_FILE } from "./env.mjs";
import { readCredentials, readServerSecrets, writeCredentials } from "./support/auth-files";

// Creates the owner through the real first-run flow (SETUP_TOKEN gate, argon2id hash, session
// cookie), skips passkey enrolment, and saves the signed-in state for every other project.
// The password is generated per server run and kept in playwright/.auth/credentials.json
// (gitignored) so a /login test can use it. Against a reused server whose owner already exists,
// it signs in with that saved password instead.

setup("create the owner and sign in", async ({ page }) => {
  const server = readServerSecrets();

  await page.goto("/setup");
  const tokenField = page.getByLabel("Setup token");
  const passwordOnLogin = page.getByRole("button", { name: "Sign in with password" });
  await expect(tokenField.or(passwordOnLogin)).toBeVisible();

  if (await tokenField.isVisible()) {
    const password = `e2e-${randomBytes(18).toString("base64url")}`;
    await tokenField.fill(server.setupToken);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByLabel("Confirm password").fill(password);
    await page.getByRole("button", { name: "Create account and continue" }).click();
    await expect(page).toHaveURL(/\/setup\/passkey/);
    writeCredentials({ runId: server.runId, password });
  } else {
    const saved = readCredentials(server.runId);
    if (!saved) {
      throw new Error(
        "The test server already has an owner, but no saved password for this server run. Restart it with " +
          "`node e2e/start-server.mjs` (or let Playwright start it) to get a fresh database.",
      );
    }
    await page.getByLabel("Password", { exact: true }).fill(saved.password);
    await passwordOnLogin.click();
    // With no passkey registered, every password sign-in is offered one.
    await expect(page).toHaveURL(/\/setup\/passkey/);
  }

  await page.getByRole("link", { name: "Skip for now" }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/");
  await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();

  await page.context().storageState({ path: STORAGE_STATE_FILE });
});
