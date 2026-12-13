import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { Page, TestInfo } from "@playwright/test";
import { CLIPS, type Clip } from "../clips.mjs";
import { ROOT_DIR, VIDEOS_DIR } from "../env.mjs";

// Helpers for camera tests. Flow specs should drive the app's own scanner UI; these exist to
// prove the plumbing underneath it (fake camera -> <video> -> zxing-wasm -> text) on its own.

// Resolve packages from the project root (no import.meta: Playwright may load specs as CommonJS).
const resolveFromRoot = createRequire(path.join(ROOT_DIR, "package.json"));

/** The clip a "cam-<name>" project plays, from the running test's project name. */
export function clipForProject(testInfo: TestInfo): Clip {
  const name = testInfo.project.name.replace(/^cam-/, "");
  const clip = CLIPS.find((c) => c.name === name);
  if (!clip) throw new Error(`project "${testInfo.project.name}" has no fake-camera clip; tag the test "@cam-<clip>"`);
  return clip;
}

/** Absolute path of a clip's .y4m file. */
export function clipFile(name: string): string {
  return path.join(VIDEOS_DIR, `${name}.y4m`);
}

const sha256 = (bytes: Buffer | Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** zxing-wasm's reader binary in node_modules (what scripts/copy-wasm.mjs self-hosts). */
export function packagedReaderWasm(): { file: string; sha256: string } {
  const file = resolveFromRoot.resolve("zxing-wasm/reader/zxing_reader.wasm");
  return { file, sha256: sha256(fs.readFileSync(file)) };
}

/**
 * The self-hosted reader .wasm the build put under public/wasm/, as a URL path. Read from disk
 * rather than hard-coded, so a versioned file name (zxing_reader-<version>.wasm) just works.
 */
export function servedReaderWasmPath(): string {
  const dir = path.join(ROOT_DIR, "public", "wasm");
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /reader.*\.wasm$/i.test(f)) : [];
  if (files.length !== 1) {
    throw new Error(
      `expected exactly one zxing reader .wasm in public/wasm/, found ${files.length ? files.join(", ") : "none"}; ` +
        "scripts/copy-wasm.mjs (run by pnpm build) should put it there",
    );
  }
  return `/wasm/${files[0]}`;
}

export type FakeCamera = { label: string; width: number; height: number; playing: boolean };

/**
 * Opens the camera in the page with getUserMedia and plays it in a <video id="e2e-fake-camera">.
 * Resolves once frames are flowing (currentTime advances).
 */
export async function openFakeCamera(page: Page): Promise<FakeCamera> {
  return page.evaluate(async () => {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      // Never facingMode {exact}: the fake device (and many webcams) report no facing mode.
      video: { width: { ideal: 1280 }, height: { ideal: 720 } },
    });
    const video = document.createElement("video");
    video.id = "e2e-fake-camera";
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    video.style.cssText = "position:fixed;right:0;bottom:0;width:320px;height:240px;z-index:2147483647";
    document.body.append(video);
    await video.play();
    if (video.readyState < 2 || !video.videoWidth) {
      await new Promise((resolve) => video.addEventListener("loadeddata", resolve, { once: true }));
    }
    const t0 = video.currentTime;
    await new Promise((resolve) => setTimeout(resolve, 400));
    const track = stream.getVideoTracks()[0];
    const settings = track.getSettings();
    return {
      label: track.label,
      width: settings.width ?? video.videoWidth,
      height: settings.height ?? video.videoHeight,
      playing: !video.paused && video.currentTime > t0,
    };
  });
}

/** getUserMedia's outcome without opening a preview: "granted" or the DOMException name. */
export async function probeCamera(page: Page): Promise<string> {
  return page.evaluate(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      stream.getTracks().forEach((t) => t.stop());
      return "granted";
    } catch (error) {
      return error instanceof DOMException ? error.name : String(error);
    }
  });
}

/**
 * Loads zxing-wasm's reader into the page: the JS glue from node_modules (same version the app
 * bundles), the .wasm from the app server's self-hosted URL. Nothing is added to the app.
 */
export async function loadReaderInPage(page: Page, wasmPath: string): Promise<void> {
  const glue = path.resolve(path.dirname(resolveFromRoot.resolve("zxing-wasm/reader")), "..", "..", "iife", "reader", "index.js");
  await page.addScriptTag({ content: fs.readFileSync(glue, "utf8") });
  await page.evaluate(async (wasmUrl) => {
    type Reader = {
      prepareZXingModule(options: {
        overrides: { locateFile: (file: string, prefix: string) => string };
        fireImmediately: true;
      }): Promise<unknown>;
    };
    const zxing = (globalThis as unknown as { ZXingWASM: Reader }).ZXingWASM;
    await zxing.prepareZXingModule({
      overrides: { locateFile: (file, prefix) => (file.endsWith(".wasm") ? wasmUrl : prefix + file) },
      fireImmediately: true,
    });
  }, wasmPath);
}

export type Decoded = { text: string; format: string; frames: number };

/**
 * Grabs frames from <video id="e2e-fake-camera"> into a canvas and decodes them with the reader
 * loaded by loadReaderInPage. Returns the first valid symbol, or null after `attempts` frames.
 */
export async function decodeFromVideo(page: Page, { attempts = 20, intervalMs = 100 } = {}): Promise<Decoded | null> {
  return page.evaluate(
    async ({ attempts, intervalMs }) => {
      type Result = { isValid: boolean; text: string; format: string };
      type Reader = { readBarcodes(image: ImageData, options: Record<string, unknown>): Promise<Result[]> };
      const zxing = (globalThis as unknown as { ZXingWASM: Reader }).ZXingWASM;
      const video = document.getElementById("e2e-fake-camera") as HTMLVideoElement | null;
      if (!video) throw new Error("openFakeCamera() first");
      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) throw new Error("no 2d canvas");
      for (let frame = 1; frame <= attempts; frame++) {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const results = await zxing.readBarcodes(image, { tryHarder: true, maxNumberOfSymbols: 1 });
        const hit = results.find((r) => r.isValid);
        if (hit) return { text: hit.text, format: hit.format, frames: frame };
        await new Promise((resolve) => setTimeout(resolve, intervalMs));
      }
      return null;
    },
    { attempts, intervalMs },
  );
}
