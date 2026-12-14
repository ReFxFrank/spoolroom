/**
 * Phase 7 performance measurement against the REAL app: the standalone build (`pnpm build` first)
 * on a throwaway database seeded with a large household (test/perf/seed-large.ts: 520 spools,
 * 150 products, 20 brands, ~14 months of usage).
 *
 *   pnpm perf                     (PERF_PORT overrides the port, default 3700;
 *                                  E2E_CHANNEL=chrome uses the installed Chrome)
 *
 * Measures and prints:
 * 1. Server render time per screen: full HTML response (all Suspense boundaries streamed) for a
 *    signed-in GET, median of 10 after 3 warm-ups, on this machine.
 * 2. Client JS per screen: every script the page loads (raw and gzip bytes).
 * 3. Interaction latency in Chrome's mobile emulation (390x844, touch) with 4x CPU throttling:
 *    a status chip tap on Inventory (tap to the new list painted), each keystroke in the
 *    Inventory search (Event Timing API: input delay + handlers + next paint), and a fling
 *    scroll through the 500-spool list (frames per second and frames over 50 ms).
 *
 * Nothing here talks to the network beyond localhost: catalogs, pictures, printer sync and alert
 * delivery are off, and only an allowlist of the parent environment reaches the server.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { chromium, expect, type Page } from "@playwright/test";
import { openDatabase } from "@/db/client";
import { runMigrations } from "@/db/migrate";
import { createSession } from "@/lib/auth/session-store";
import { seedLargeHousehold } from "./seed-large";

const ROOT = process.cwd();
const PORT = Number(process.env.PERF_PORT ?? 3700);
const BASE = `http://localhost:${PORT}`;
const standalone = path.join(ROOT, ".next", "standalone");
const serverJs = path.join(standalone, "server.js");
const IPHONE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const DESKTOP_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const ROUTES = [
  "/",
  "/inventory",
  "/inventory?group=product",
  "/catalog",
  "/stats",
  "/shopping",
  "/printers",
];

function fail(message: string): never {
  console.error(`[perf] ${message}`);
  process.exit(1);
}

if (!fs.existsSync(serverJs))
  fail(".next/standalone/server.js is missing: run `pnpm build` first.");

// Static files and migrations next to server.js, as e2e/start-server.mjs does; no .env copies.
for (const [from, to] of [
  ["public", "public"],
  [path.join(".next", "static"), path.join(".next", "static")],
  ["drizzle", "drizzle"],
] as const) {
  const dest = path.join(standalone, to);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(path.join(ROOT, from), dest, { recursive: true });
}
for (const entry of fs.readdirSync(standalone)) {
  if (entry === ".env" || entry.startsWith(".env."))
    fs.rmSync(path.join(standalone, entry), { force: true });
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
};
const round = (n: number) => Math.round(n * 10) / 10;

async function main(): Promise<void> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "spoolroom-perf-"));
  const dbFile = path.join(dataDir, "spoolroom.db");
  const { sqlite, db } = openDatabase(dbFile);
  runMigrations(db, path.join(ROOT, "drizzle"));
  const t0 = Date.now();
  // PERF_SHOTS=<dir>: screenshots of Home and Inventory (phone, light and dark) instead of timings.
  const SHOTS = process.env.PERF_SHOTS;
  const seed = seedLargeHousehold(db, { withOwner: true, pictures: !SHOTS });
  const { token } = createSession(db, { userAgent: "spoolroom-perf" });
  sqlite.close();
  console.log(
    `[perf] seeded ${seed.spoolCount} spools, ${seed.productIds.length} products, ${seed.brandIds.length} brands, ${seed.usageEventCount} usage events, ${seed.purchaseCount} purchases in ${Date.now() - t0} ms`,
  );

  const passthrough = new Set([
    "PATH",
    "PATHEXT",
    "SYSTEMROOT",
    "WINDIR",
    "TEMP",
    "TMP",
    "TMPDIR",
    "HOME",
    "USERPROFILE",
    "LANG",
    "TZ",
  ]);
  const env: Record<string, string | undefined> = {};
  for (const key of Object.keys(process.env))
    if (passthrough.has(key.toUpperCase())) env[key] = process.env[key];
  Object.assign(env, {
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
    PORT: String(PORT),
    HOSTNAME: "localhost",
    APP_URL: BASE,
    WEBAUTHN_RP_ID: "localhost",
    WEBAUTHN_RP_NAME: "SPOOLROOM perf",
    DATABASE_PATH: dbFile,
    SETUP_TOKEN: randomBytes(32).toString("hex"),
    SESSION_SECRET: randomBytes(32).toString("hex"),
    SPOOLROOM_CATALOG_AUTO: "0",
    SPOOLROOM_PRINTER_SYNC: "0",
    SPOOLROOM_IMAGES_AUTO: "0",
    SPOOLROOM_SALE_AUTO: "0",
    SPOOLROOM_TRANSLATE_AUTO: "0",
  });
  const server: ChildProcess = spawn(process.execPath, [serverJs], {
    cwd: standalone,
    env: env as NodeJS.ProcessEnv,
    stdio: ["ignore", "ignore", "inherit"],
  });
  const cookieName = "__Host-spoolroom_session";
  const headers = { cookie: `${cookieName}=${token}` };

  let exitCode = 0;
  try {
    const deadline = Date.now() + 60_000;
    for (;;) {
      try {
        if ((await fetch(`${BASE}/api/health`)).ok) break;
      } catch {
        // not listening yet
      }
      if (Date.now() > deadline)
        throw new Error("the server did not come up within 60 s");
      await new Promise((r) => setTimeout(r, 300));
    }

    if (SHOTS) {
      await screenshots(SHOTS, token, cookieName);
      return;
    }

    // 1. Server render time (desktop and iPhone user agents) and HTML size.
    const server_ms: Record<string, number> = {};
    const server_ms_phone: Record<string, number> = {};
    const html_kib: Record<string, number> = {};
    for (const route of ROUTES) {
      for (const [ua, into] of [
        [DESKTOP_UA, server_ms],
        [IPHONE_UA, server_ms_phone],
      ] as const) {
        const times: number[] = [];
        for (let i = 0; i < 13; i++) {
          const start = performance.now();
          const res = await fetch(`${BASE}${route}`, {
            headers: { ...headers, "user-agent": ua },
            redirect: "manual",
          });
          const body = await res.text();
          const ms = performance.now() - start;
          if (res.status !== 200)
            throw new Error(`${route}: HTTP ${res.status}`);
          if (i === 0 && route === "/inventory" && !body.includes("S-0520"))
            throw new Error("/inventory did not list the seeded spools");
          if (i === 0 && ua === IPHONE_UA) {
            html_kib[route] = Math.round(Buffer.byteLength(body) / 1024);
            // PERF_DUMP=<dir>: keep each page's HTML for a closer look.
            if (process.env.PERF_DUMP)
              fs.writeFileSync(
                path.join(
                  process.env.PERF_DUMP,
                  `${route.replace(/[^a-z0-9]+/gi, "_") || "home"}.html`,
                ),
                body,
              );
          }
          if (i >= 3) times.push(ms);
        }
        into[route] = round(median(times));
      }
    }

    // 2 + 3. Browser: mobile emulation, 4x CPU throttling (PERF_SERVER_ONLY=1 skips it).
    const js: Record<string, { raw: number; gzip: number }> = {};
    const load_ms: Record<string, number> = {};
    const dom_nodes: Record<string, number> = {};
    let interactions: Record<string, Record<string, number | string>> = {};
    if (process.env.PERF_SERVER_ONLY !== "1") {
      const browser = await chromium.launch({
        channel: process.env.E2E_CHANNEL?.trim() || "chromium",
      });
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
        userAgent: IPHONE_UA,
        serviceWorkers: "block",
      });
      // A Secure cookie is set through an https URL; Chrome sends it to http://localhost (a secure context).
      await context.addCookies([
        {
          name: cookieName,
          value: token,
          url: BASE.replace("http:", "https:"),
          httpOnly: true,
          secure: true,
          sameSite: "Lax",
        },
      ]);
      const page = await context.newPage();
      const cdp = await context.newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });

      for (const route of ROUTES) {
        const scripts = new Map<string, Buffer>();
        const onResponse = async (r: import("@playwright/test").Response) => {
          if (r.request().resourceType() !== "script") return;
          try {
            scripts.set(r.url(), await r.body());
          } catch {
            // navigation raced the body read
          }
        };
        page.on("response", onResponse);
        // A fresh context per route would also drop the HTTP cache; clear it instead.
        await cdp.send("Network.clearBrowserCache");
        const start = Date.now();
        await page.goto(`${BASE}${route}`, { waitUntil: "load" });
        load_ms[route] = Date.now() - start;
        await page.waitForTimeout(300);
        page.off("response", onResponse);
        dom_nodes[route] = await page.evaluate(
          () => document.getElementsByTagName("*").length,
        );
        let raw = 0;
        let gzip = 0;
        for (const b of scripts.values()) {
          raw += b.length;
          gzip += zlib.gzipSync(b).length;
        }
        js[route] = {
          raw: Math.round(raw / 1024),
          gzip: Math.round(gzip / 1024),
        };
      }

      interactions = await measureInteractions(page);
      await browser.close();
    }

    console.log(
      "\n[perf] results (server: median ms on this machine; JS: KiB; browser: 390x844 touch, 4x CPU throttle)",
    );
    console.table(
      Object.fromEntries(
        ROUTES.map((r) => [
          r,
          {
            "server ms": server_ms[r],
            "server ms (iPhone)": server_ms_phone[r],
            "HTML KiB (iPhone)": html_kib[r],
            "DOM nodes": dom_nodes[r],
            "load ms (4x)": load_ms[r],
            "JS KiB": js[r]?.raw,
            "JS KiB gzip": js[r]?.gzip,
          },
        ]),
      ),
    );
    console.table(interactions);
    const out = {
      at: new Date().toISOString(),
      seed: {
        spools: seed.spoolCount,
        products: seed.productIds.length,
        usageEvents: seed.usageEventCount,
      },
      server_ms,
      server_ms_phone,
      html_kib,
      dom_nodes,
      load_ms,
      js,
      interactions,
    };
    if (process.env.PERF_OUT)
      fs.writeFileSync(
        process.env.PERF_OUT,
        `${JSON.stringify(out, null, 2)}\n`,
      );
  } catch (e) {
    console.error(`[perf] ${(e as Error).stack ?? (e as Error).message}`);
    exitCode = 1;
  } finally {
    server.kill();
    setTimeout(() => {
      try {
        fs.rmSync(dataDir, { recursive: true, force: true });
      } catch {
        // Windows may hold the file a moment longer; it is in the temp folder anyway.
      }
      process.exit(exitCode);
    }, 500);
  }
}

async function screenshots(dir: string, token: string, cookieName: string): Promise<void> {
  fs.mkdirSync(dir, { recursive: true });
  const browser = await chromium.launch({ channel: process.env.E2E_CHANNEL?.trim() || "chromium" });
  for (const scheme of ["light", "dark"] as const) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: IPHONE_UA, colorScheme: scheme, serviceWorkers: "block" });
    await context.addCookies([{ name: cookieName, value: token, url: BASE.replace("http:", "https:"), httpOnly: true, secure: true, sameSite: "Lax" }]);
    const page = await context.newPage();
    for (const [route, name] of [["/", "home"], ["/inventory", "inventory"]] as const) {
      await page.goto(`${BASE}${route}`, { waitUntil: "networkidle" });
      await page.screenshot({ path: path.join(dir, `${name}-phone-${scheme}.png`), animations: "disabled" });
      await page.evaluate(() => window.scrollBy(0, 700));
      await page.waitForTimeout(200);
      await page.screenshot({ path: path.join(dir, `${name}-phone-${scheme}-scrolled.png`), animations: "disabled" });
    }
    await context.close();
    // Desktop Inventory (the table) at 1024, 1280 and 1440 wide; also reports clipping and wrapped remaining text.
    for (const width of [1024, 1280, 1440]) {
      const desktop = await browser.newContext({ viewport: { width, height: 800 }, colorScheme: scheme, serviceWorkers: "block" });
      await desktop.addCookies([{ name: cookieName, value: token, url: BASE.replace("http:", "https:"), httpOnly: true, secure: true, sameSite: "Lax" }]);
      const dpage = await desktop.newPage();
      await dpage.goto(`${BASE}/inventory`, { waitUntil: "networkidle" });
      await dpage.screenshot({ path: path.join(dir, `inventory-desktop-${width}-${scheme}.png`), animations: "disabled" });
      const fit = await dpage.evaluate(() => {
        const wrap = document.querySelector("table[aria-label='Spools']")!.parentElement!;
        const meters = [...document.querySelectorAll("table[aria-label='Spools'] [role=meter]")];
        const wrapped = meters.filter((m) => { const t = m.nextElementSibling as HTMLElement | null; return t ? t.getClientRects()[0]!.height > 20 : false; }).length;
        const cells = [...document.querySelectorAll("table[aria-label='Spools'] td:last-child")];
        const lastClipped = cells.filter((c) => c.getBoundingClientRect().right > wrap.getBoundingClientRect().right + 0.5).length;
        return { overflowPx: wrap.scrollWidth - wrap.clientWidth, wrappedRemaining: wrapped, lastCellClipped: lastClipped };
      });
      console.log(`[perf] inventory ${width}px ${scheme}: ${JSON.stringify(fit)}`);
      await desktop.close();
    }
  }
  await browser.close();
  console.log(`[perf] screenshots in ${dir}`);
}

/** Event Timing entries (input delay + processing + next paint) gathered in the page. */
async function startEventTiming(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as {
      __perfEvents: { name: string; duration: number }[];
    };
    w.__perfEvents = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries())
        w.__perfEvents.push({ name: e.name, duration: e.duration });
    }).observe({
      type: "event",
      buffered: false,
      durationThreshold: 16,
    } as PerformanceObserverInit);
  });
}

async function eventTimings(
  page: Page,
): Promise<{ name: string; duration: number }[]> {
  return page.evaluate(
    () =>
      (
        window as unknown as {
          __perfEvents: { name: string; duration: number }[];
        }
      ).__perfEvents,
  );
}

async function measureInteractions(
  page: Page,
): Promise<Record<string, Record<string, number | string>>> {
  const out: Record<string, Record<string, number | string>> = {};

  // a) Status chip tap: "Sealed" on /inventory, from tap to the filtered list painted.
  await page.goto(`${BASE}/inventory`, { waitUntil: "load" });
  await page.waitForTimeout(500);
  const chipTimes: number[] = [];
  const feedbackTimes: number[] = [];
  for (const label of ["Sealed", "Open", "Empty"]) {
    const chip = page.getByRole("link", { name: new RegExp(`^${label}\\b`) }).first();
    // In-page clock: pointerdown to the chip's pending dot (useLinkStatus) showing.
    await page.evaluate(`(() => {
      window.__tapAt = 0; window.__pendingAt = 0;
      addEventListener("pointerdown", () => { window.__tapAt = performance.now(); }, { capture: true, once: true });
      const mo = new MutationObserver(() => {
        if (!window.__pendingAt && document.querySelector(".link-pending[data-pending]")) { window.__pendingAt = performance.now(); mo.disconnect(); }
      });
      mo.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["data-pending"] });
    })()`);
    const start = Date.now();
    await chip.tap();
    await page.waitForURL(new RegExp(`status=${label.toLowerCase()}`));
    await expect(page.getByRole("link", { name: new RegExp(`^${label}\\b`) }).first()).toHaveAttribute("aria-current", "true", { timeout: 15_000 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    chipTimes.push(Date.now() - start);
    const fb = (await page.evaluate("window.__pendingAt && window.__tapAt ? window.__pendingAt - window.__tapAt : -1")) as number;
    if (fb >= 0) feedbackTimes.push(Math.round(fb));
    await page.goto(`${BASE}/inventory`, { waitUntil: "load" });
    await page.waitForTimeout(300);
  }
  out["status chip tap -> list painted"] = { "median ms": median(chipTimes), "max ms": Math.max(...chipTimes) };
  out["status chip tap -> pending feedback"] = feedbackTimes.length
    ? { "median ms": median(feedbackTimes), "max ms": Math.max(...feedbackTimes) }
    : { "median ms": "n/a (no pending state)" };

  // b) Typing in the Inventory search: per-keystroke event latency.
  await startEventTiming(page);
  const search = page.getByRole("searchbox", { name: "Search spools" });
  await search.tap();
  await page.keyboard.type("pla ivory", { delay: 120 });
  await page.waitForTimeout(500);
  const keyEvents = (await eventTimings(page)).filter((e) =>
    ["keydown", "keypress", "keyup", "input", "beforeinput"].includes(e.name),
  );
  out["search keystroke (Event Timing)"] = {
    "events >16ms": keyEvents.length,
    "max ms": keyEvents.length
      ? Math.max(...keyEvents.map((e) => e.duration))
      : "< 16",
  };
  const submitStart = Date.now();
  await page.keyboard.press("Enter");
  await page.waitForURL(/q=pla/);
  await page.waitForLoadState("load");
  out["search submit -> results"] = { ms: Date.now() - submitStart };

  // c) Scrolling the full list (every active spool).
  await page.goto(`${BASE}/inventory`, { waitUntil: "load" });
  await page.waitForTimeout(800);
  // A string, not a function: tsx's keepNames would wrap a named inner function in a __name()
  // helper the page doesn't have.
  await page.evaluate(`(() => {
    window.__frames = [];
    window.__stop = false;
    const tick = (t) => {
      window.__frames.push(t);
      if (!window.__stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  })()`);
  const cdp = await page.context().newCDPSession(page);
  for (let i = 0; i < 4; i++) {
    await cdp.send("Input.synthesizeScrollGesture", {
      x: 200,
      y: 600,
      yDistance: -2500,
      speed: 2500,
      gestureSourceType: "touch",
    });
  }
  const frames = await page.evaluate(() => {
    const w = window as unknown as { __frames: number[]; __stop: boolean };
    w.__stop = true;
    return w.__frames;
  });
  const gaps = frames.slice(1).map((t, i) => t - frames[i]!);
  const span = (frames.at(-1)! - frames[0]!) / 1000;
  out["scroll 10,000 px (touch fling)"] = {
    fps: round(frames.length / span),
    "frames > 50 ms": gaps.filter((g) => g > 50).length,
    "worst frame ms": round(Math.max(...gaps)),
  };
  return out;
}

void main();
