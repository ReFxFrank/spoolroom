#!/usr/bin/env node
/**
 * The pictures in README.md and docs/, taken from the preview household (made-up data).
 *
 *   pnpm build && pnpm doc-images [--out docs/images]
 *
 * Starts a browser. `.github/workflows/doc-images.yml` does the same on GitHub and keeps the
 * pictures as a download of the run. Works without a graphics chip: 3D is asked for by name, and
 * each picture is taken once the page has stopped changing.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium, devices } from "@playwright/test";

const args = process.argv.slice(2);
const OUT = path.resolve(args.includes("--out") ? args[args.indexOf("--out") + 1] : "docs/images");
const PORT = Number(process.env.PORT ?? 3170);
const BASE = `http://localhost:${PORT}`;

// The server picks the phone layout by the browser's name, so it has to be a phone's.
const PHONE = { userAgent: devices["iPhone 15"].userAgent, viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const DESKTOP = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.5 };

/** name (the file), path, screen, what to tap before the picture, and whether the screen has no 3D ("flat"). */
const SHOTS = [
  { name: "home-desktop", path: "/", on: DESKTOP, tap: "P1S" },
  { name: "inventory-desktop", path: "/inventory", on: DESKTOP },
  { name: "stats-desktop", path: "/stats", on: DESKTOP, flat: true },
  { name: "home-phone-dark", path: "/", on: PHONE, tap: "P1S", dark: true },
  { name: "spool-phone", path: "/inventory/S-0064", on: PHONE },
  { name: "printers-phone", path: "/printers", on: PHONE },
  { name: "inventory-phone", path: "/inventory", on: PHONE },
];

/** The preview server on the standalone build; resolves once both printers have reported. */
function startPreview() {
  const child = spawn(process.execPath, ["--conditions=react-server", "--import", "tsx", "test/preview/server.ts"], {
    env: { ...process.env, PORT: String(PORT), PREVIEW_PROD: "1" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const ready = new Promise((resolve, reject) => {
    const late = setTimeout(() => reject(new Error("the preview household did not start within 90 s")), 90_000);
    child.stdout.on("data", (chunk) => {
      process.stdout.write(chunk);
      if (!String(chunk).includes("printers connected")) return;
      clearTimeout(late);
      resolve();
    });
    child.on("exit", (code) => reject(new Error(`the preview server ended (${code})`)));
  });
  return { child, ready };
}

/** Every 3D view on the screen has its picture, or the time is up. */
async function drawn(page) {
  await page.waitForFunction(
    () => {
      const seen = [...document.querySelectorAll("studio-view")].filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
      });
      return seen.length > 0 && seen.every((el) => el.shadowRoot?.querySelector("canvas"));
    },
    undefined,
    { timeout: 60_000 },
  );
}

/** Pictures until two in a row are the same (a slow computer sharpens a scene after it first shows). */
async function settled(page, name) {
  let last = null;
  let same = 0;
  for (let i = 0; i < 30; i++) {
    const now = await page.screenshot();
    same = last && now.equals(last) ? same + 1 : 0;
    if (same === 2) return now;
    last = now;
    await page.waitForTimeout(700);
  }
  console.warn(`${name}: still changing, took the last one`);
  return last;
}

async function take(browser, shot) {
  const { name, on, tap, dark, flat } = shot;
  const context = await browser.newContext({
    ...on,
    colorScheme: dark ? "dark" : "light",
    reducedMotion: "reduce",
    locale: "en-US",
    serviceWorkers: "block",
    storageState: `playwright/.auth/preview-owner-${PORT}.json`,
  });
  await context.addInitScript(() => localStorage.setItem("spoolroom.3d", "force"));
  const page = await context.newPage();
  try {
    await page.goto(BASE + shot.path, { waitUntil: "load" });
    await page.evaluate(() => document.fonts.ready);
    if (tap) await page.locator("#main").getByRole("button", { name: tap }).first().click();
    if (!flat) await drawn(page);
    fs.writeFileSync(path.join(OUT, `${name}.png`), await settled(page, name));
    const views = await page.evaluate(() => {
      const all = [...document.querySelectorAll("studio-view")];
      return [all.filter((el) => el.shadowRoot?.querySelector("canvas")).length, all.length];
    });
    console.log(`${name}: ${views[0]} of ${views[1]} views in 3D`);
  } catch (e) {
    fs.writeFileSync(path.join(OUT, `${name}-failed.png`), await page.screenshot().catch(() => Buffer.alloc(0)));
    throw new Error(`${name}: ${e instanceof Error ? e.message : e}`);
  } finally {
    await context.close();
  }
}

fs.mkdirSync(OUT, { recursive: true });
const preview = startPreview();
let browser;
const failed = [];
try {
  await preview.ready;
  browser = await chromium.launch({
    channel: process.env.E2E_CHANNEL?.trim() || "chromium",
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
  });
  // One at a time: without a graphics chip a scene takes every processor there is.
  for (const shot of SHOTS) await take(browser, shot).catch((e) => failed.push(e.message));
} finally {
  await browser?.close();
  preview.child.removeAllListeners("exit");
  preview.child.kill();
}
if (failed.length) {
  console.error(`failed:\n${failed.join("\n")}`);
  process.exit(1);
}
