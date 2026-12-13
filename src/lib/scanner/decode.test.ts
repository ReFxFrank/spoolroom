/**
 * End-to-end decode check in Node: zxing-wasm's writer draws real symbols, we paint them into a
 * synthetic camera frame, crop with the same ROI math the overlay uses, and decode with the same
 * reader options. (The browser engine loads the wasm from /wasm/..; here it comes from disk.)
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { beforeAll, describe, expect, it } from "vitest";
import * as reader from "zxing-wasm/reader";
import * as writer from "zxing-wasm/writer";
import { readerOptionsFor } from "./engine";
import { DEFAULT_SCAN_FORMATS, toScanHit } from "./formats";
import { computeRoi, type Rect } from "./frame";

const require = createRequire(import.meta.url);

interface Frame {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  colorSpace: "srgb";
}

function blankFrame(width: number, height: number, grey = 115): Frame {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = data[i + 1] = data[i + 2] = grey;
    data[i + 3] = 255;
  }
  return { width, height, data, colorSpace: "srgb" };
}

/** Paints a module bitmap (0 = dark) centered on a white label with a quiet zone. */
function paintSymbol(frame: Frame, symbol: { data: Uint8ClampedArray; width: number; height: number }, px: number, quiet: number) {
  const w = (symbol.width + quiet * 2) * px;
  const h = (symbol.height + quiet * 2) * px;
  const x0 = Math.floor((frame.width - w) / 2);
  const y0 = Math.floor((frame.height - h) / 2);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const mx = Math.floor(x / px) - quiet;
      const my = Math.floor(y / px) - quiet;
      const inside = mx >= 0 && my >= 0 && mx < symbol.width && my < symbol.height;
      const dark = inside && symbol.data[my * symbol.width + mx] === 0;
      const v = dark ? 30 : 225;
      const i = ((y0 + y) * frame.width + (x0 + x)) * 4;
      frame.data[i] = frame.data[i + 1] = frame.data[i + 2] = v;
    }
  }
}

function crop(frame: Frame, r: Rect): Frame {
  const out = new Uint8ClampedArray(r.width * r.height * 4);
  for (let y = 0; y < r.height; y++) {
    const src = ((r.y + y) * frame.width + r.x) * 4;
    out.set(frame.data.subarray(src, src + r.width * 4), y * r.width * 4);
  }
  return { width: r.width, height: r.height, data: out, colorSpace: "srgb" };
}

async function decode(image: Frame, tryHarder = true) {
  const results = await reader.readBarcodes(image as unknown as ImageData, readerOptionsFor({ tryHarder }));
  return results.filter((r) => r.isValid).map((r) => toScanHit(r.text, r.format));
}

beforeAll(async () => {
  await reader.prepareZXingModule({
    overrides: { wasmBinary: readFileSync(require.resolve("zxing-wasm/reader/zxing_reader.wasm")).buffer as ArrayBuffer },
    fireImmediately: true,
  });
  await writer.prepareZXingModule({
    overrides: { wasmBinary: readFileSync(require.resolve("zxing-wasm/writer/zxing_writer.wasm")).buffer as ArrayBuffer },
    fireImmediately: true,
  });
});

describe("decode through the overlay's crop and reader options", () => {
  it("reads an EAN-13 inside the 1D band of a portrait phone view", async () => {
    const { symbol } = await writer.writeBarcode("4006381333931", { format: "EAN13", scale: 1 });
    // iPhone held upright: 1080x1920 frames shown cover-fit in a 390x844 view.
    const frame = blankFrame(1080, 1920);
    paintSymbol(frame, symbol, 3, 10);
    const roi = computeRoi("band", 1080, 1920, 390, 844);
    expect(roi.width).toBeGreaterThan(345); // the painted label fits the band
    const hits = await decode(crop(frame, roi));
    expect(hits).toEqual([{ text: "4006381333931", format: "EAN13", symbology: "ean13" }]);
  });

  it("also reads it with the cheap (alternate-frame) options", async () => {
    const { symbol } = await writer.writeBarcode("6975337036326", { format: "EAN13", scale: 1 });
    const frame = blankFrame(1280, 720);
    paintSymbol(frame, symbol, 3, 10);
    const hits = await decode(crop(frame, computeRoi("band", 1280, 720, 1280, 720)), false);
    expect(hits.map((h) => h.text)).toEqual(["6975337036326"]);
  });

  it("reads a UPC-A (third-party boxes) as a retail code", async () => {
    const { symbol } = await writer.writeBarcode("036000291452", { format: "UPCA", scale: 1 });
    const frame = blankFrame(1280, 720);
    paintSymbol(frame, symbol, 3, 10);
    const hits = await decode(crop(frame, computeRoi("band", 1280, 720, 1280, 720)));
    // With "EANUPC" zxing reports UPC-A as its EAN-13 form (leading 0); src/lib/scan/gtin.ts normalizes.
    expect(hits).toEqual([{ text: "0036000291452", format: "EAN13", symbology: "ean13" }]);
  });

  it("reads a Code 128 label", async () => {
    const { symbol } = await writer.writeBarcode("BL-PLA-10101", { format: "Code128", scale: 1 });
    const frame = blankFrame(1280, 720);
    paintSymbol(frame, symbol, 2, 10);
    const hits = await decode(crop(frame, computeRoi("band", 1280, 720, 1280, 720)));
    expect(hits).toEqual([{ text: "BL-PLA-10101", format: "Code128", symbology: "code128" }]);
  });

  it("reads a spool-label QR code in the full view", async () => {
    const url = "https://spoolroom.my.test/s/S-0042";
    const { symbol } = await writer.writeBarcode(url, { format: "QRCode", scale: 1 });
    const frame = blankFrame(1280, 720);
    paintSymbol(frame, symbol, 6, 4);
    const hits = await decode(crop(frame, computeRoi("full", 1280, 720, 1280, 720)));
    expect(hits).toEqual([{ text: url, format: "QRCode", symbology: "qr" }]);
  });

  it("reads a Data Matrix", async () => {
    const { symbol } = await writer.writeBarcode("S-0042", { format: "DataMatrix", scale: 1 });
    const frame = blankFrame(640, 480);
    paintSymbol(frame, symbol, 8, 2);
    const hits = await decode(crop(frame, computeRoi("full", 640, 480, 640, 480)));
    expect(hits).toEqual([{ text: "S-0042", format: "DataMatrix", symbology: "datamatrix" }]);
  });

  it("finds nothing in an empty frame", async () => {
    expect(await decode(blankFrame(640, 480))).toEqual([]);
  });

  it("asks zxing for exactly the brief's formats", () => {
    expect(readerOptionsFor({}).formats).toEqual([...DEFAULT_SCAN_FORMATS]);
    expect(readerOptionsFor({ tryHarder: false })).toMatchObject({ tryHarder: false, tryRotate: false, maxNumberOfSymbols: 1 });
  });
});
