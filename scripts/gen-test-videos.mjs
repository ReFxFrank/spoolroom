#!/usr/bin/env node
// Renders the fake-camera clips listed in e2e/clips.mjs into e2e/.videos/<name>.y4m (gitignored)
// for Chromium's --use-file-for-fake-video-capture. No ffmpeg: Y4M is a text header plus raw
// 4:2:0 frames, written here byte by byte.
//
//   pnpm e2e:videos            # generate what is missing or out of date
//   pnpm e2e:videos --force    # regenerate everything
//
// Each clip: a white label with the code on a grey background, slight blur, seeded noise and a
// small looping pan. zxing-wasm's writer supplies the symbol matrix; zxing-wasm's reader then
// decodes several frames of the written luma plane, and the script fails if any clip doesn't
// decode to exactly what e2e/clips.mjs expects (or, for the blank clip, decodes to anything).
// The .wasm binaries load from node_modules: nothing is fetched from the network.
//
// Chromium's Y4M rules (media/capture/video/file_video_capture_device.cc): 4:2:0 only, header
// under 200 bytes, every frame starts with exactly "FRAME\n", F<n>:1 (the rate is integer
// divided), even dimensions, absolute path, the file loops forever.

import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { prepareZXingModule as prepareReader, readBarcodes, ZXING_WASM_VERSION } from "zxing-wasm/reader";
import { prepareZXingModule as prepareWriter, writeBarcode } from "zxing-wasm/writer";
import { CLIPS } from "../e2e/clips.mjs";
import { VIDEOS_DIR } from "../e2e/env.mjs";

/** Bump when the rendering changes, so existing clips are regenerated. */
const GENERATOR_VERSION = 1;

const WIDTH = 640;
const HEIGHT = 480;
const FPS = 15;
const FRAMES = 45; // 3 s at 15 fps; Chromium loops the file
const FRAME_HEADER = Buffer.from("FRAME\n", "ascii");
const HEADER = Buffer.from(`YUV4MPEG2 W${WIDTH} H${HEIGHT} F${FPS}:1 Ip A1:1 C420jpeg\n`, "ascii");
const Y_SIZE = WIDTH * HEIGHT;
const C_SIZE = (WIDTH / 2) * (HEIGHT / 2);
const FILE_BYTES = HEADER.length + FRAMES * (FRAME_HEADER.length + Y_SIZE + 2 * C_SIZE);
/** Frames decoded to validate each clip: start, the far end of the pan, the middle. */
const CHECK_FRAMES = [0, Math.round(FRAMES / 4), Math.floor(FRAMES / 2)];

// Luma levels (studio range 16-235).
const BG_TOP = 100;
const BG_BOTTOM = 130;
const PAPER = 225;
const INK = 30;
const NOISE = 16; // peak-to-peak, so +/-8

const LINEAR_FORMATS = new Set(["EAN13", "UPCA", "Code128"]);

if (WIDTH % 2 || HEIGHT % 2) throw new Error("Y4M 4:2:0 needs even dimensions");
if (HEADER.length >= 200) throw new Error("Y4M header must stay under 200 bytes for Chromium");

const require = createRequire(import.meta.url);
const manifestPath = path.join(VIDEOS_DIR, "manifest.json");

/** Deterministic PRNG so every run writes identical bytes. */
function mulberry32(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function specHash(clip) {
  const spec = { GENERATOR_VERSION, ZXING_WASM_VERSION, WIDTH, HEIGHT, FPS, FRAMES, clip };
  return createHash("sha256").update(JSON.stringify(spec)).digest("hex");
}

function readManifest() {
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    return parsed && typeof parsed === "object" && parsed.clips ? parsed : { clips: {} };
  } catch {
    return { clips: {} };
  }
}

function isUpToDate(clip, manifest) {
  const file = path.join(VIDEOS_DIR, `${clip.name}.y4m`);
  const entry = manifest.clips[clip.name];
  if (!entry || entry.hash !== specHash(clip)) return false;
  try {
    return fs.statSync(file).size === FILE_BYTES;
  } catch {
    return false;
  }
}

/**
 * The symbol as a module grid: { cols, rows, dark(col,row) }, plus how many pixels each module
 * gets and the quiet zone in modules. Linear codes use their first row, stretched to bar height.
 */
async function symbolGrid(symbol) {
  const result = await writeBarcode(symbol.text, { format: symbol.format, scale: 1, addHRT: false });
  if (result.error) throw new Error(`zxing writer refused ${symbol.format} "${symbol.text}": ${result.error}`);
  const { data, width, height } = result.symbol;
  if (!width || !height) throw new Error(`zxing writer returned an empty ${symbol.format} symbol`);
  const linear = LINEAR_FORMATS.has(symbol.format);
  // The writer's symbol has no quiet zone; add our own (GS1 EAN-13 needs 11X/7X, QR 4X).
  const quiet = linear ? 12 : 4;
  return {
    cols: width,
    rows: linear ? 1 : height,
    linear,
    quiet,
    dark: (c, r) => data[(linear ? 0 : r) * width + c] < 128,
  };
}

/** Renders one clip's luma frames into the file; returns copies of the frames we validate. */
async function renderClip(clip) {
  const rand = mulberry32(parseInt(createHash("sha256").update(clip.name).digest("hex").slice(0, 8), 16));
  const grid = clip.symbol ? await symbolGrid(clip.symbol) : null;
  const m = clip.symbol?.moduleSize ?? 0;

  // Label (paper) and symbol geometry, in pixels, relative to the label's top-left corner.
  let labelW, labelH, symX, symY, symW, symH;
  if (grid) {
    symW = grid.cols * m;
    symH = grid.linear ? Math.round(symW * 0.6) : grid.rows * m;
    const padX = grid.quiet * m + 8;
    const padY = (grid.linear ? 4 * m : grid.quiet * m) + 8;
    labelW = symW + 2 * padX;
    labelH = symH + 2 * padY;
    symX = padX;
    symY = padY;
  } else {
    labelW = 320;
    labelH = 190;
  }
  if (labelW + 40 > WIDTH || labelH + 20 > HEIGHT) throw new Error(`${clip.name}: the label doesn't fit the frame`);

  const base = new Float32Array(Y_SIZE);
  const tmp = new Float32Array(Y_SIZE);
  const out = Buffer.alloc(Y_SIZE);
  const chroma = Buffer.alloc(C_SIZE, 128); // greyscale: Cb = Cr = 128
  /** @type {Map<number, Buffer>} */
  const kept = new Map();

  const tmpFile = path.join(VIDEOS_DIR, `${clip.name}.y4m.tmp`);
  const fd = fs.openSync(tmpFile, "w");
  try {
    fs.writeSync(fd, HEADER);
    for (let f = 0; f < FRAMES; f++) {
      // Small pan that loops seamlessly: +/-18 px horizontally, +/-6 px vertically.
      const phase = (2 * Math.PI * f) / FRAMES;
      const ox = Math.round((WIDTH - labelW) / 2 + 18 * Math.sin(phase));
      const oy = Math.round((HEIGHT - labelH) / 2 + 6 * Math.sin(2 * phase));

      for (let r = 0; r < HEIGHT; r++) {
        const bg = BG_TOP + ((BG_BOTTOM - BG_TOP) * r) / HEIGHT;
        base.fill(bg, r * WIDTH, (r + 1) * WIDTH);
      }
      for (let r = oy; r < oy + labelH; r++) base.fill(PAPER, r * WIDTH + ox, r * WIDTH + ox + labelW);
      if (grid) {
        for (let y = 0; y < symH; y++) {
          const row = grid.linear ? 0 : Math.floor(y / m);
          const lineStart = (oy + symY + y) * WIDTH + ox + symX;
          for (let x = 0; x < symW; x++) if (grid.dark(Math.floor(x / m), row)) base[lineStart + x] = INK;
        }
      }

      // Slight defocus: separable 3-tap box blur (edges clamp).
      for (let r = 0; r < HEIGHT; r++) {
        const o = r * WIDTH;
        for (let c = 0; c < WIDTH; c++) {
          const l = c > 0 ? c - 1 : c;
          const rr = c < WIDTH - 1 ? c + 1 : c;
          tmp[o + c] = (base[o + l] + base[o + c] + base[o + rr]) / 3;
        }
      }
      for (let r = 0; r < HEIGHT; r++) {
        const up = (r > 0 ? r - 1 : r) * WIDTH;
        const dn = (r < HEIGHT - 1 ? r + 1 : r) * WIDTH;
        const o = r * WIDTH;
        for (let c = 0; c < WIDTH; c++) {
          const v = (tmp[up + c] + tmp[o + c] + tmp[dn + c]) / 3 + (rand() - 0.5) * NOISE;
          out[o + c] = v < 16 ? 16 : v > 235 ? 235 : Math.round(v);
        }
      }

      fs.writeSync(fd, FRAME_HEADER);
      fs.writeSync(fd, out);
      fs.writeSync(fd, chroma); // Cb
      fs.writeSync(fd, chroma); // Cr
      if (CHECK_FRAMES.includes(f)) kept.set(f, Buffer.from(out));
    }
  } finally {
    fs.closeSync(fd);
  }
  return { tmpFile, kept };
}

/** Decodes a luma plane with zxing-wasm's reader (all readable formats). */
async function decodeLuma(luma) {
  const rgba = new Uint8ClampedArray(Y_SIZE * 4);
  for (let i = 0; i < Y_SIZE; i++) {
    const v = luma[i];
    rgba[i * 4] = v;
    rgba[i * 4 + 1] = v;
    rgba[i * 4 + 2] = v;
    rgba[i * 4 + 3] = 255;
  }
  // readBarcodes duck-types ImageData, so a plain object works in Node.
  const results = await readBarcodes(
    { data: rgba, width: WIDTH, height: HEIGHT, colorSpace: "srgb" },
    { tryHarder: true, maxNumberOfSymbols: 4 },
  );
  return results.filter((r) => r.isValid);
}

function validate(clip, frame, results) {
  const where = `${clip.name}.y4m frame ${frame}`;
  if (clip.expectedText === null) {
    if (results.length) throw new Error(`${where}: expected no code, decoded ${results.map((r) => `${r.format} "${r.text}"`).join(", ")}`);
    return;
  }
  const hit = results.find((r) => r.text === clip.expectedText && r.format === clip.expectedFormat);
  if (!hit) {
    const got = results.length ? results.map((r) => `${r.format} "${r.text}"`).join(", ") : "nothing";
    throw new Error(`${where}: expected ${clip.expectedFormat} "${clip.expectedText}", decoded ${got}`);
  }
  const other = results.filter((r) => r !== hit);
  if (other.length) throw new Error(`${where}: decoded extra symbols ${other.map((r) => `${r.format} "${r.text}"`).join(", ")}`);
}

/** Generates every missing or outdated clip. Returns the names it (re)wrote. */
export async function generateTestVideos({ force = false } = {}) {
  fs.mkdirSync(VIDEOS_DIR, { recursive: true });
  const names = new Set();
  for (const clip of CLIPS) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(clip.name)) throw new Error(`clip name "${clip.name}" must be lowercase kebab-case`);
    if (names.has(clip.name)) throw new Error(`duplicate clip name "${clip.name}"`);
    names.add(clip.name);
  }

  const manifest = readManifest();
  const todo = CLIPS.filter((clip) => force || !isUpToDate(clip, manifest));
  if (todo.length === 0) {
    console.log(`[e2e:videos] ${CLIPS.length} clips up to date in ${path.relative(process.cwd(), VIDEOS_DIR) || VIDEOS_DIR}`);
    return [];
  }

  const wasm = (/** @type {string} */ id) => {
    const bytes = fs.readFileSync(require.resolve(id));
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  };
  await prepareWriter({ overrides: { wasmBinary: wasm("zxing-wasm/writer/zxing_writer.wasm") }, fireImmediately: true });
  await prepareReader({ overrides: { wasmBinary: wasm("zxing-wasm/reader/zxing_reader.wasm") }, fireImmediately: true });

  for (const clip of todo) {
    const started = Date.now();
    const { tmpFile, kept } = await renderClip(clip);
    try {
      for (const [frame, luma] of kept) validate(clip, frame, await decodeLuma(luma));
    } catch (error) {
      fs.rmSync(tmpFile, { force: true });
      throw error;
    }
    const file = path.join(VIDEOS_DIR, `${clip.name}.y4m`);
    fs.renameSync(tmpFile, file);
    manifest.clips[clip.name] = { hash: specHash(clip), bytes: FILE_BYTES };
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    const what = clip.expectedText === null ? "no code (checked)" : `${clip.expectedFormat} "${clip.expectedText}" (decoded)`;
    console.log(`[e2e:videos] ${clip.name}.y4m: ${what}, ${(FILE_BYTES / 1048576).toFixed(1)} MiB, ${Date.now() - started} ms`);
  }

  // Drop clips that are no longer listed.
  for (const name of Object.keys(manifest.clips)) {
    if (!names.has(name)) {
      fs.rmSync(path.join(VIDEOS_DIR, `${name}.y4m`), { force: true });
      delete manifest.clips[name];
    }
  }
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return todo.map((c) => c.name);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  generateTestVideos({ force: process.argv.includes("--force") }).catch((error) => {
    console.error(`[e2e:videos] FAILED: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
