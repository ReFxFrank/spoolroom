import { expect, test } from "@playwright/test";
import { BASE_URL, E2E_PRINTER_SYNC } from "./env.mjs";

// Phase 5 UI before any Bambu account is connected (the e2e server never talks to Bambu): the
// Printers screen's empty state, Settings > Printers (connect form or the missing-key notice, the
// status-request switch, the sync log), the Home pointer, and the session-checked live updates
// stream. Runs before e2e/phase5-sync-flow.spec.ts (files run in name order), which connects the
// fake Bambu account.
//
// In the default e2e mode (E2E_PRINTER_SYNC on) the server has a secrets key, so Settings shows the
// email-code connect form; with E2E_PRINTER_SYNC=0 it has none and shows how to add the key.

test("Printers screen without an account points to Settings and to manual slots", async ({ page }) => {
  await page.goto("/printers");
  await expect(page.getByRole("heading", { name: "Printers", level: 1 })).toBeVisible();
  await expect(page.getByText("Connect your Bambu account")).toBeVisible();
  await expect(page.getByRole("link", { name: "Connect in Settings" })).toHaveAttribute("href", "/settings/printers");
  await expect(page.getByRole("link", { name: "Record slots by hand" })).toHaveAttribute("href", "/locations");
  await expect(page.locator("[data-live-mode]")).toBeVisible();
});

test("Settings > Printers: the connect form (or the missing-key notice), never a password, switch off by default", async ({ page }) => {
  await page.goto("/settings/printers");
  await expect(page.getByRole("heading", { name: "Printers", level: 1 })).toBeVisible();
  if (E2E_PRINTER_SYNC) {
    // Secrets key present: email + "Send code", nothing else.
    await expect(page.getByTestId("bambu-connect")).toBeVisible();
    await expect(page.getByLabel("Bambu account email")).toBeVisible();
    await expect(page.getByRole("button", { name: "Send code" })).toBeVisible();
    await expect(page.getByTestId("secrets-key-problem")).toHaveCount(0);
  } else {
    // No SPOOLROOM_SECRETS_KEY: the connect form is replaced by how to add one.
    await expect(page.getByTestId("secrets-key-problem")).toContainText("SPOOLROOM_SECRETS_KEY");
    await expect(page.getByRole("button", { name: "Send code" })).toHaveCount(0);
  }
  await expect(page.locator('input[type="password"]')).toHaveCount(0);

  const sw = page.getByTestId("status-request-switch");
  await expect(sw).toHaveAttribute("aria-checked", "false");
  await expect(page.getByText("Ask printers for a full status")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Sync log" })).toBeVisible();
});

test("the main Settings page links to Settings > Printers and More lists the Printers screen", async ({ page }) => {
  await page.goto("/settings");
  await expect(page.getByTestId("settings-printer-sync")).toBeVisible();
  await expect(page.getByRole("link", { name: "Connect your Bambu account" })).toHaveAttribute("href", "/settings/printers");

  await page.goto("/more");
  await expect(page.getByRole("link", { name: "Printers" }).first()).toHaveAttribute("href", "/printers");
});

test("the live updates stream needs a session and speaks text/event-stream", async ({ page }) => {
  // Without the session cookie (plain Node fetch): refused.
  const refused = await fetch(`${BASE_URL}/api/printer-sync/events`, { redirect: "manual" });
  expect(refused.status).toBe(401);

  await page.goto("/printers");
  const head = await page.evaluate(async () => {
    const ctrl = new AbortController();
    const res = await fetch("/api/printer-sync/events", { signal: ctrl.signal });
    const reader = res.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    ctrl.abort();
    return { status: res.status, type: res.headers.get("content-type"), cache: res.headers.get("cache-control"), first };
  });
  expect(head.status).toBe(200);
  expect(head.type).toContain("text/event-stream");
  expect(head.cache).toContain("no-store");
  expect(head.first).toMatch(/retry: \d+/);
});
