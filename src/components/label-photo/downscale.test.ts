import { describe, expect, it, vi } from "vitest";
import { LABEL_PHOTO_MAX_BYTES } from "@/lib/label-photo/types";
import { ENCODE_ATTEMPTS, LABEL_UPLOAD_TARGET_BYTES, downscaleLabelPhoto, fitWithin, type DecodedImage, type DownscaleDeps } from "./downscale";

function blobOf(bytes: number): Blob {
  return new Blob([new Uint8Array(bytes)], { type: "image/jpeg" });
}

function deps(width: number, height: number, sizeFor: (size: { width: number; height: number }, quality: number) => number) {
  const close = vi.fn();
  const encode = vi.fn(async (_img: DecodedImage, size: { width: number; height: number }, quality: number) =>
    blobOf(sizeFor(size, quality)),
  );
  const d: DownscaleDeps = {
    decode: vi.fn(async () => ({ width, height, source: {} as CanvasImageSource, close })),
    encode,
  };
  return { d, encode, close };
}

describe("fitWithin", () => {
  it("scales the long edge down to 1568 px by default, keeping the aspect ratio", () => {
    expect(fitWithin(4032, 3024)).toEqual({ width: 1568, height: 1176 });
    expect(fitWithin(3024, 4032)).toEqual({ width: 1176, height: 1568 });
  });

  it("never upscales a small photo", () => {
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 });
    expect(fitWithin(1568, 1000)).toEqual({ width: 1568, height: 1000 });
  });

  it("honors a custom edge and keeps at least 1 px", () => {
    expect(fitWithin(2000, 1000, 1024)).toEqual({ width: 1024, height: 512 });
    expect(fitWithin(100_000, 10, 1000)).toEqual({ width: 1000, height: 1 });
  });

  it("returns 0x0 for an empty or broken size", () => {
    expect(fitWithin(0, 100)).toEqual({ width: 0, height: 0 });
    expect(fitWithin(Number.NaN, 100)).toEqual({ width: 0, height: 0 });
  });
});

/** A tight target, to exercise the step-down. */
const TARGET = 950 * 1024;

describe("downscaleLabelPhoto", () => {
  it("normally sends the first encode: the target is well above a typical 1568 px JPEG", () => {
    expect(LABEL_UPLOAD_TARGET_BYTES).toBeGreaterThan(3_000_000);
    expect(LABEL_UPLOAD_TARGET_BYTES).toBeLessThan(LABEL_PHOTO_MAX_BYTES);
  });

  it("encodes once at 1568 px and quality 0.85 when that fits", async () => {
    const { d, encode, close } = deps(4032, 3024, () => 400_000);
    const r = await downscaleLabelPhoto(blobOf(10), d);
    expect(r).toMatchObject({ ok: true, width: 1568, height: 1176, quality: 0.85 });
    expect(encode).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("steps quality, then size, down until the JPEG is under the upload target", async () => {
    // Too big until 1280 px at 0.75.
    const { d, encode } = deps(4000, 3000, (size, q) => (size.width <= 1280 && q <= 0.75 ? 700_000 : 1_200_000));
    const r = await downscaleLabelPhoto(blobOf(10), d, TARGET);
    expect(r).toMatchObject({ ok: true, width: 1280, height: 960, quality: 0.75 });
    expect(encode.mock.calls.map(([, s, q]) => [s.width, q])).toEqual([
      [1568, 0.85],
      [1568, 0.75],
      [1568, 0.65],
      [1280, 0.75],
    ]);
  });

  it("skips repeated sizes for a photo smaller than every edge step", async () => {
    const { d, encode } = deps(900, 600, () => 2_000_000);
    const r = await downscaleLabelPhoto(blobOf(10), d, TARGET);
    // 900 px for every attempt: only the distinct qualities are encoded.
    const distinct = new Set(ENCODE_ATTEMPTS.map((a) => a.quality)).size;
    expect(encode).toHaveBeenCalledTimes(distinct);
    // Over the 950 KB target but within the server's 4 MB: still sent.
    expect(r).toMatchObject({ ok: true, width: 900 });
  });

  it("sends the smallest result when nothing gets under the target but it is within 4 MB", async () => {
    let n = 0;
    const sizes = [3_000_000, 1_500_000, 1_100_000, 1_300_000, 1_050_000, 1_200_000];
    const { d } = deps(4000, 3000, () => sizes[n++]);
    const r = await downscaleLabelPhoto(blobOf(10), d, TARGET);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.blob.size).toBe(1_050_000);
    expect(r.ok && r.blob.size > TARGET).toBe(true);
  });

  it("refuses when even the smallest result is over 4 MB", async () => {
    const { d, close } = deps(4000, 3000, () => LABEL_PHOTO_MAX_BYTES + 1);
    expect(await downscaleLabelPhoto(blobOf(10), d)).toEqual({ ok: false, reason: "too_large" });
    expect(close).toHaveBeenCalled();
  });

  it("reports a file the browser can't decode", async () => {
    const d: DownscaleDeps = {
      decode: async () => {
        throw new Error("not an image");
      },
      encode: async () => blobOf(1),
    };
    expect(await downscaleLabelPhoto(blobOf(10), d)).toEqual({ ok: false, reason: "decode" });
  });

  it("reports a zero-size image or a failed encode as undecodable and still frees the image", async () => {
    const zero = deps(0, 0, () => 10);
    expect(await downscaleLabelPhoto(blobOf(10), zero.d)).toEqual({ ok: false, reason: "decode" });
    expect(zero.close).toHaveBeenCalled();

    const close = vi.fn();
    const failing: DownscaleDeps = {
      decode: async () => ({ width: 100, height: 100, source: {} as CanvasImageSource, close }),
      encode: async () => {
        throw new Error("canvas");
      },
    };
    expect(await downscaleLabelPhoto(blobOf(10), failing)).toEqual({ ok: false, reason: "decode" });
    expect(close).toHaveBeenCalled();
  });
});
