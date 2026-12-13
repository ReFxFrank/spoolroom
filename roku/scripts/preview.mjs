#!/usr/bin/env node
/**
 * Off-device previews of the dashboard: runs the real view code in the BrightScript
 * interpreter (@rokucommunity/brs) on test/fixtures.mjs, dumps every Rectangle, Label and
 * Poster with its absolute position (test/brs/preview_probe.brs) and draws that in Chrome
 * (Playwright from the repo root) at 1920x1080.
 *
 *   npm run preview        writes out/preview-<scenario>.png (slot pictures: mock/pictures)
 *
 * An approximation for layout checks: browser fonts stand in for Roku's system font (the
 * bundled CJK font is the real one), and text measuring follows the channel's estimate
 * because boundingRect() is 0 off-device. Not a substitute for looking at a real TV.
 * Needs the root's dev dependencies (pnpm install) and Chrome (E2E_CHANNEL, default chrome).
 */
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dashboardVariants, fixtureBrs } from "../test/fixtures.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "out");

function dump() {
  const dir = mkdtempSync(path.join(tmpdir(), "spoolroom-roku-preview-"));
  try {
    // A copy of src/ whose labels say when they are bold (a Font node doesn't, off-device).
    cpSync(path.join(ROOT, "src"), path.join(dir, "src"), { recursive: true });
    const ui = path.join(dir, "src", "components", "common", "ui.brs");
    const patched = readFileSync(ui, "utf8").replace('label.font = "font:MediumBoldSystemFont"', 'label.font = "font:MediumBoldSystemFont"\n        label.id = "bold"');
    writeFileSync(ui, patched);
    writeFileSync(path.join(dir, "fixture.brs"), fixtureBrs(dashboardVariants()));
    const cli = path.join(ROOT, "node_modules", "@rokucommunity", "brs", "bin", "cli.js");
    const run = spawnSync(process.execPath, [cli, "--no-color", "-r", path.join(dir, "src"), path.join(dir, "fixture.brs"), path.join(ROOT, "test", "brs", "preview_probe.brs")], {
      cwd: dir,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    if (run.status !== 0 || /Type Mismatch|BRIGHTSCRIPT: ERROR|not a function|Uninitialized/.test(`${run.stdout}${run.stderr}`)) throw new Error(`${run.stdout}${run.stderr}`);
    return run.stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function parse(text) {
  const scenes = new Map();
  let cur = null;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("== ")) scenes.set(line.slice(3).trim(), (cur = []));
    else if (cur && /^[RLP] /.test(line)) cur.push(line);
  }
  return scenes;
}

const color = (sg) => `#${sg.slice(2, 8)}${sg.slice(8, 10) ?? "FF"}`;
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

function html(items, fontUrl) {
  const parts = [];
  for (const line of items) {
    const kind = line[0];
    if (kind === "R") {
      const [x, y, w, h, c] = line.slice(2).split(" ");
      parts.push(`<div style="left:${x}px;top:${y}px;width:${w}px;height:${h}px;background:${color(c)}"></div>`);
    } else if (kind === "P") {
      const [x, y, w, h, uri] = line.slice(2).split(" ");
      // A slot picture ApiTask downloaded (tmp:/spoolroom-pic-<key>.jpg): the mock's drawn JPEG,
      // scaled to fit like the Poster's loadDisplayMode "scaleToFit". Anything else is the mark.
      const pic = /^tmp:\/spoolroom-pic-([0-9a-f]{32})\.jpg$/.exec(uri ?? "");
      if (pic) {
        const src = pathToFileURL(path.join(ROOT, "mock", "pictures", `${pic[1]}.jpg`)).href;
        parts.push(`<img src="${src}" style="position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px;object-fit:contain">`);
      } else {
        parts.push(`<div style="left:${x}px;top:${y}px;width:${w}px;height:${h}px;background:#CC4A12;border-radius:50%"></div>`);
      }
    } else {
      const bar = line.indexOf("|");
      const [x, y, w, size, bold, cjk, align, wrap, maxLines, c] = line.slice(2, bar).split(" ");
      const text = line.slice(bar + 1);
      const lh = Math.ceil(Number(size) * 1.25);
      const style = [
        `left:${x}px`,
        `top:${y}px`,
        `font-size:${size}px`,
        `line-height:${lh}px`,
        `color:${color(c)}`,
        `font-weight:${bold === "1" ? 700 : 400}`,
        `font-family:${cjk === "1" ? "SpoolroomCJK" : "'Segoe UI', Arial, sans-serif"}`,
        `text-align:${align}`,
      ];
      if (Number(w) > 0) style.push(`width:${w}px`);
      if (wrap === "1") style.push(`display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:${maxLines};overflow:hidden;white-space:normal`);
      else if (Number(w) > 0) style.push("white-space:nowrap;overflow:hidden;text-overflow:ellipsis");
      else style.push("white-space:nowrap");
      parts.push(`<div style="${style.join(";")}">${esc(text)}</div>`);
    }
  }
  return `<!doctype html><meta charset="utf-8"><style>
@font-face { font-family: SpoolroomCJK; src: url("${fontUrl}"); }
html, body { margin: 0; background: #0F0F11; width: 1920px; height: 1080px; overflow: hidden; }
div { position: absolute; box-sizing: border-box; }
</style>${parts.join("\n")}`;
}

async function main() {
  const { chromium } = await import("@playwright/test");
  const scenes = parse(dump());
  mkdirSync(OUT, { recursive: true });
  const fontUrl = pathToFileURL(path.join(ROOT, "src", "fonts", "SpoolroomCJK-Regular.otf")).href;
  const browser = await chromium.launch({ channel: process.env.E2E_CHANNEL || "chrome" });
  try {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    for (const [name, items] of scenes) {
      const file = path.join(OUT, `preview-${name}.html`);
      writeFileSync(file, html(items, fontUrl));
      await page.goto(pathToFileURL(file).href);
      await page.evaluate(() => document.fonts.ready);
      const png = path.join(OUT, `preview-${name}.png`);
      await page.screenshot({ path: png });
      rmSync(file);
      console.log(`wrote ${path.relative(ROOT, png)}`);
    }
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(`preview failed: ${err instanceof Error ? err.message : err}`);
  process.exitCode = 1;
});
