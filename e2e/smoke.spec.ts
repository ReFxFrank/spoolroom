import { createHash } from "node:crypto";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { CLIPS, PWA_TAG, camTag } from "./clips.mjs";
import { BASE_URL } from "./env.mjs";
import {
  clipFile,
  clipForProject,
  decodeFromVideo,
  loadReaderInPage,
  openFakeCamera,
  packagedReaderWasm,
  probeCamera,
  servedReaderWasmPath,
} from "./support/camera";

// Infrastructure smoke: the standalone server, the signed-in session, the self-hosted barcode
// engine and the fake camera all work before any flow spec relies on them.

/** Fails the test if the page talks to any host other than the test server. */
function forbidThirdPartyRequests(page: Page): string[] {
  const offenders: string[] = [];
  page.on("request", (request) => {
    const url = request.url();
    if (url.startsWith(`${BASE_URL}/`) || url.startsWith("data:") || url.startsWith("blob:")) return;
    offenders.push(url);
  });
  return offenders;
}

test("signed-in home loads", async ({ page }) => {
  const offenders = forbidThirdPartyRequests(page);
  await page.goto("/");
  await expect(page).toHaveURL((url) => url.pathname === "/");
  await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();
  expect(offenders, "requests to other hosts").toEqual([]);
});

test("/api/health is ok and never cached", async ({ request }) => {
  const response = await request.get("/api/health");
  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ status: "ok" });
  expect(response.headers()["cache-control"]).toContain("no-store");
});

test("the barcode engine's .wasm is self-hosted as application/wasm", async ({ page }) => {
  const wasmPath = servedReaderWasmPath();
  const response = await page.request.get(wasmPath, { maxRedirects: 0 });
  expect(response.status(), `GET ${wasmPath}`).toBe(200);
  // WebAssembly.instantiateStreaming refuses any other type (Emscripten then falls back to a
  // slower path). If this fails, fix the server headers (Next or Caddy), don't loosen the test.
  expect(response.headers()["content-type"]).toBe("application/wasm");
  const served = createHash("sha256").update(await response.body()).digest("hex");
  expect(served, "served .wasm matches zxing-wasm's reader in node_modules").toBe(packagedReaderWasm().sha256);
});

const codedClips = CLIPS.filter((clip) => clip.expectedText !== null);

test(
  "the fake camera plays its clip and it decodes in the page",
  { tag: codedClips.map((clip) => camTag(clip.name)) },
  async ({ page }, testInfo) => {
    const clip = clipForProject(testInfo);
    const offenders = forbidThirdPartyRequests(page);
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();

    const camera = await openFakeCamera(page);
    // A silent fallback to Chromium's built-in test pattern would also "play"; the label is the
    // file path only when our clip is the source (catches "Requested device not found" setups).
    expect(path.resolve(camera.label)).toBe(clipFile(clip.name));
    expect([camera.width, camera.height]).toEqual([640, 480]);
    expect(camera.playing, "video frames advance").toBe(true);

    await loadReaderInPage(page, servedReaderWasmPath());
    const decoded = await decodeFromVideo(page);
    expect(decoded, `decode ${clip.name}`).not.toBeNull();
    expect(decoded?.text).toBe(clip.expectedText);
    expect(decoded?.format).toBe(clip.expectedFormat);
    expect(offenders, "requests to other hosts (the engine must not come from a CDN)").toEqual([]);
  },
);

test("a blank camera view decodes nothing", { tag: camTag("blank") }, async ({ page }) => {
  await page.goto("/");
  const camera = await openFakeCamera(page);
  expect(path.basename(camera.label)).toBe("blank.y4m");
  expect(camera.playing).toBe(true);
  await loadReaderInPage(page, servedReaderWasmPath());
  expect(await decodeFromVideo(page, { attempts: 10, intervalMs: 50 })).toBeNull();
});

test("camera permission refused gives NotAllowedError", { tag: "@cam-denied" }, async ({ page }) => {
  await page.goto("/");
  expect(await probeCamera(page)).toBe("NotAllowedError");
});

/** Waits for the service worker to activate; null if it hasn't within `ms` (install failed). */
async function activeWorker(page: Page, ms = 15_000): Promise<string | null> {
  return page.evaluate(async (ms) => {
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), ms));
    const ready = navigator.serviceWorker.ready.then((r) => r.active?.scriptURL ?? null);
    return Promise.race([ready, timeout]);
  }, ms);
}

/** Every precached /wasm/ entry as "url status content-type" (Serwist's revision query dropped). */
async function precachedWasm(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const entries: string[] = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) {
        const url = new URL(request.url);
        if (!url.pathname.startsWith("/wasm/")) continue;
        const response = await cache.match(request);
        entries.push(`${url.origin}${url.pathname} ${response?.status} ${response?.headers.get("content-type")}`);
      }
    }
    return entries;
  });
}

test("the service worker installs and controls the app", { tag: PWA_TAG }, async ({ page }) => {
  await page.goto("/");
  expect(await activeWorker(page)).toBe(`${BASE_URL}/sw.js`);
  // The barcode engine is precached as the real binary (not, say, a login page).
  const wasmPath = servedReaderWasmPath();
  expect(await precachedWasm(page)).toEqual([`${BASE_URL}${wasmPath} 200 application/wasm`]);
  await page.reload();
  expect(await page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();
});

test.describe("signed out", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("the service worker also installs on the sign-in page", { tag: PWA_TAG }, async ({ page }) => {
    // The worker precaches every URL in one go; one precached URL behind the session gate (a 307
    // to /login) makes the whole install fail, so a signed-out visitor never gets a worker.
    await page.goto("/login");
    expect(await activeWorker(page), "service worker activated while signed out").toBe(`${BASE_URL}/sw.js`);
  });
});
