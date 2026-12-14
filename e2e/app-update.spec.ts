import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { PWA_TAG } from "./clips.mjs";
import { ROOT_DIR } from "./env.mjs";
import { openApp } from "./support/app";

// A new deploy takes effect without a manual refresh (src/components/pwa/app-freshness.tsx): when a
// new service worker takes over an open page, the page marks the update as ready, keeps running
// (no reload under the person's hands), and the next tap on an in-app link loads the new version
// in full. A "deploy" here is a changed sw.js on the running standalone server, which is exactly
// what the browser sees after a real one. Runs only in the "pwa" project.

const SERVED_SW = path.join(ROOT_DIR, ".next", "standalone", "public", "sw.js");
let original: string | null = null;

test.afterEach(() => {
  if (original !== null) fs.writeFileSync(SERVED_SW, original);
  original = null;
});

async function controlled(page: Page): Promise<void> {
  await page.evaluate(() => navigator.serviceWorker.ready);
  if (!(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)))) {
    await page.reload();
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  }
}

test(`a new deploy switches over at the next link tap ${PWA_TAG}`, async ({ page }) => {
  await openApp(page, "/");
  await controlled(page);
  await page.evaluate(() => {
    (window as unknown as { __oldBuild?: boolean }).__oldBuild = true;
  });

  original = fs.readFileSync(SERVED_SW, "utf8");
  fs.writeFileSync(SERVED_SW, `${original}\n// e2e deploy ${randomUUID()}\n`);
  await page.evaluate(() => navigator.serviceWorker.getRegistration().then((reg) => reg?.update()));

  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.appUpdate ?? null), { timeout: 15_000 }).toBe("ready");
  // Still the same page: nothing reloads while the person is using it.
  expect(await page.evaluate(() => (window as unknown as { __oldBuild?: boolean }).__oldBuild === true)).toBe(true);

  await page.getByRole("link", { name: "Inventory", exact: true }).filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/inventory$/);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __oldBuild?: boolean }).__oldBuild === true)).toBe(false);
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.appUpdate ?? null)).toBeNull();
});

test(`a first install is not an update ${PWA_TAG}`, async ({ page }) => {
  await openApp(page, "/");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  expect(await page.evaluate(() => document.documentElement.dataset.appUpdate ?? null)).toBeNull();
});
