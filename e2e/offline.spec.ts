import { expect, test, type Page, type Request } from "@playwright/test";
import { PWA_TAG } from "./clips.mjs";
import { BASE_URL } from "./env.mjs";
import { openApp } from "./support/app";
import { guestContext, ownerPassword, runSuffix, signInWithPassword } from "./support/household";
import { addSpools, ensureLocation, ensureProduct, PRODUCTS, spoolUsageOne } from "./support/seed";

// Phase 7, offline writes: with the network off, a weigh-in, a move and "mark empty" wait on the
// phone ("3 changes waiting to sync"), the spool page still opens after a reload, and back online
// they sync in order with the times they were made. Replaying the same requests changes nothing.
// Signing out deletes the cached pages and the offline data. Runs only in the "pwa" project
// (the only one where the service worker may register).

/** Waits for the service worker to control the page, then reloads once so this page is cached. */
async function cacheThisPage(page: Page): Promise<void> {
  await page.evaluate(() => navigator.serviceWorker.ready);
  if (!(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)))) {
    await page.reload();
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  }
  await page.reload();
  const path = new URL(page.url()).pathname;
  await expect.poll(() => cachedPages(page), { message: `${path} cached` }).toContain(path);
}

/** Paths in the service worker's pages cache. */
function cachedPages(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const paths: string[] = [];
    for (const name of await caches.keys()) {
      if (!name.includes("-pages")) continue;
      for (const request of await (await caches.open(name)).keys()) paths.push(new URL(request.url).pathname);
    }
    return paths;
  });
}

/** Whether the offline snapshot (spool index for offline scans) is stored on this device. */
function hasSnapshot(page: Page): Promise<boolean> {
  return page.evaluate(
    () =>
      new Promise<boolean>((resolve) => {
        const open = indexedDB.open("spoolroom-offline");
        open.onerror = () => resolve(false);
        open.onupgradeneeded = () => {
          // It didn't exist: don't leave an empty one behind.
          open.transaction?.abort();
          resolve(false);
        };
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains("meta")) {
            db.close();
            resolve(false);
            return;
          }
          const get = db.transaction("meta").objectStore("meta").get("snapshot");
          get.onsuccess = () => {
            db.close();
            resolve(Boolean(get.result));
          };
          get.onerror = () => {
            db.close();
            resolve(false);
          };
        };
      }),
  );
}

const status = (page: Page) => page.getByTestId("sync-status");

test("offline weigh-in, move and mark empty wait, survive a reload, then sync once with their own times", { tag: PWA_TAG }, async ({ page, context }) => {
  const suffix = runSuffix();
  const productId = ensureProduct(PRODUCTS.esunGrey);
  const [spool] = addSpools(productId, 1, "open");
  const shelf = `Offline shelf ${suffix}`;
  ensureLocation(shelf);
  const code = spool!.code;

  await openApp(page, `/inventory/${code}`);
  await cacheThisPage(page);
  await expect.poll(() => hasSnapshot(page), { message: "offline snapshot stored" }).toBe(true);

  const startedAt = Date.now();
  await context.setOffline(true);
  await expect(status(page)).toContainText("Offline");

  const actions = page.getByRole("region", { name: "Remaining and actions" });

  // 1. Weigh-in.
  await actions.getByRole("button", { name: "Weigh in" }).click();
  const weigh = page.getByRole("dialog", { name: `Weigh ${code}` });
  await weigh.getByLabel("Scale reading").fill("700");
  const empty = weigh.getByRole("textbox", { name: /^Empty spool weight/ });
  if ((await empty.inputValue()) === "") await empty.fill("200");
  await weigh.getByRole("button", { name: "Save weigh-in" }).click();
  await expect(weigh).toBeHidden();
  await expect(status(page)).toContainText("1 change waiting to sync");

  // 2. Move.
  await actions.getByRole("button", { name: "Move", exact: true }).click();
  const move = page.getByRole("dialog", { name: `Move ${code}` });
  await move.getByRole("radio", { name: shelf }).check();
  await move.getByRole("button", { name: "Move here" }).click();
  await expect(move).toBeHidden();
  await expect(status(page)).toContainText("2 changes waiting to sync");

  // 3. Mark empty (two taps).
  await actions.getByRole("button", { name: "Mark empty" }).click();
  await actions.getByRole("button", { name: "Tap again: mark empty" }).click();
  await expect(status(page)).toContainText("3 changes waiting to sync");
  const madeBy = Date.now();

  // Nothing reached the server.
  expect(spoolUsageOne(code)).toMatchObject({ status: "open", locationName: null });

  // A reload with no network: the cached page opens and the three changes still wait.
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(PRODUCTS.esunGrey.colorName);
  await expect(status(page)).toContainText("Offline");
  await expect(status(page)).toContainText("3 changes waiting to sync");

  // The waiting list shows them in order.
  await status(page).getByRole("button", { name: "Review" }).click();
  const items = page.getByRole("dialog", { name: "Changes waiting to sync" }).getByTestId("pending-write");
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toContainText(/weigh/i);
  await expect(items.nth(1)).toContainText(/move/i);
  await expect(items.nth(2)).toContainText(/empty/i);
  await page.keyboard.press("Escape");

  // Back online: they sync in order, and the page catches up.
  const sent: Request[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && new URL(r.url()).pathname === "/api/offline/write") sent.push(r);
  });
  const syncedFrom = Date.now();
  await context.setOffline(false);
  await expect(status(page)).toContainText("Synced", { timeout: 20_000 });
  expect(sent).toHaveLength(3);

  const after = spoolUsageOne(code);
  expect(after).toMatchObject({ status: "empty", locationName: shelf, remainingG: 0 });
  const weighIn = after.events.filter((e) => e.kind === "weigh_in");
  expect(weighIn).toHaveLength(1);
  expect(weighIn[0]!.remainingG).toBe(500);
  // The weigh-in keeps the time it was made, not the time it synced.
  expect(weighIn[0]!.occurredAt).toBeGreaterThanOrEqual(startedAt - 1000);
  expect(weighIn[0]!.occurredAt).toBeLessThanOrEqual(madeBy);
  expect(weighIn[0]!.createdAt).toBeGreaterThanOrEqual(syncedFrom - 1000);
  const marked = after.events.filter((e) => e.note === "Marked empty");
  expect(marked).toHaveLength(1);
  expect(marked[0]!.occurredAt).toBeLessThanOrEqual(madeBy);

  // The history shows the original time.
  await openApp(page, `/inventory/${code}`);
  const history = page.getByRole("region", { name: "Usage history" });
  await expect(history.locator(`time[datetime="${new Date(weighIn[0]!.occurredAt).toISOString()}"]`)).toHaveCount(1);

  // Replaying the exact same requests (a lost answer, a second tab) writes nothing more.
  for (const r of sent) {
    const res = await page.request.post("/api/offline/write", {
      headers: { origin: BASE_URL, "content-type": "application/json" },
      data: r.postData() ?? "",
    });
    expect(res.status()).toBe(200);
    expect(await res.json()).toMatchObject({ status: "applied", duplicate: true });
  }
  expect(spoolUsageOne(code).events).toEqual(after.events);
});

test("an offline change that's refused stays listed with its reason until it's discarded", { tag: PWA_TAG }, async ({ page, context }) => {
  const productId = ensureProduct(PRODUCTS.esunGrey);
  const [spool] = addSpools(productId, 1, "open");
  const code = spool!.code;
  await openApp(page, `/inventory/${code}`);
  await cacheThisPage(page);
  await expect.poll(() => hasSnapshot(page)).toBe(true);

  await context.setOffline(true);
  await expect(status(page)).toContainText("Offline");
  const actions = page.getByRole("region", { name: "Remaining and actions" });
  // "Mark empty" twice: the second can't apply once the first has (empty -> empty).
  for (let i = 0; i < 2; i++) {
    await actions.getByRole("button", { name: "Mark empty" }).click();
    await actions.getByRole("button", { name: "Tap again: mark empty" }).click();
    await expect(status(page)).toContainText(`${i + 1} change${i ? "s" : ""} waiting to sync`);
  }
  await context.setOffline(false);
  await expect(status(page)).toContainText("1 change couldn't sync", { timeout: 20_000 });
  expect(spoolUsageOne(code).status).toBe("empty");

  await openApp(page, "/sync");
  const item = page.getByRole("list", { name: "Changes waiting to sync" }).getByTestId("pending-write");
  await expect(item).toHaveCount(1);
  await expect(item).toContainText(/empty/i);
  await item.getByRole("button", { name: "Discard" }).click();
  await item.getByRole("button", { name: "Tap again to discard" }).click();
  await expect(item).toHaveCount(0);
});

test("signing out deletes the cached pages and the offline data", { tag: PWA_TAG }, async ({ browser }) => {
  const productId = ensureProduct(PRODUCTS.esunGrey);
  const [spool] = addSpools(productId, 1, "open");
  const context = await guestContext(browser, { serviceWorkers: "allow" });
  try {
    const page = await context.newPage();
    await signInWithPassword(page, "", ownerPassword());
    await openApp(page, `/inventory/${spool!.code}`);
    await cacheThisPage(page);
    await expect.poll(() => hasSnapshot(page)).toBe(true);

    await openApp(page, "/more");
    await page.getByRole("main").getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/login/);
    expect(await cachedPages(page)).toEqual([]);
    expect(await hasSnapshot(page)).toBe(false);

    // Offline after sign-out: the spool page isn't there to read.
    await context.setOffline(true);
    await page.goto(`/inventory/${spool!.code}`).catch(() => undefined);
    await expect(page.getByText(spool!.code, { exact: true })).toHaveCount(0);
    await context.setOffline(false);
  } finally {
    await context.close();
  }
});
