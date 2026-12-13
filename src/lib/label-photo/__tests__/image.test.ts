import { describe, expect, it } from "vitest";
import { readLabelImage, sniffImageType } from "../image";
import { LABEL_PHOTO_MAX_BYTES } from "../types";
import { jpegBytes, pngBytes, webpBytes } from "./helpers";

function file(bytes: Uint8Array, type: string, name = "label.jpg"): File {
  return new File([bytes as Uint8Array<ArrayBuffer>], name, { type });
}

describe("magic bytes", () => {
  it("recognizes JPEG, PNG and WebP and nothing else", () => {
    expect(sniffImageType(jpegBytes())).toBe("image/jpeg");
    expect(sniffImageType(pngBytes())).toBe("image/png");
    expect(sniffImageType(webpBytes())).toBe("image/webp");
    expect(sniffImageType(new TextEncoder().encode("GIF89a........"))).toBeNull();
    expect(sniffImageType(new TextEncoder().encode("<svg xmlns="))).toBeNull();
    expect(sniffImageType(new Uint8Array([0xff, 0xd8]))).toBeNull();
  });
});

describe("readLabelImage", () => {
  it("accepts a JPEG, PNG or WebP whose bytes match its type", async () => {
    for (const [bytes, type] of [
      [jpegBytes(), "image/jpeg"],
      [pngBytes(), "image/png"],
      [webpBytes(), "image/webp"],
    ] as const) {
      const r = await readLabelImage(file(bytes, type));
      expect(r).toMatchObject({ ok: true, mediaType: type });
      if (r.ok) expect(r.bytes.length).toBe(64);
    }
  });

  it("refuses a missing file, a string, an unsupported type and a mismatch", async () => {
    expect(await readLabelImage(null)).toMatchObject({ ok: false, code: "bad_image" });
    expect(await readLabelImage("data:image/jpeg;base64,AAAA")).toMatchObject({ ok: false, code: "bad_image" });
    expect(await readLabelImage(file(new TextEncoder().encode("GIF89a"), "image/gif"))).toMatchObject({ ok: false, code: "bad_image" });
    // A PNG sent as JPEG, an HTML page sent as JPEG, and an empty file.
    expect(await readLabelImage(file(pngBytes(), "image/jpeg"))).toMatchObject({ ok: false, code: "bad_image" });
    expect(await readLabelImage(file(new TextEncoder().encode("<html>hi</html>"), "image/jpeg"))).toMatchObject({ ok: false, code: "bad_image" });
    expect(await readLabelImage(file(new Uint8Array(0), "image/jpeg"))).toMatchObject({ ok: false, code: "bad_image" });
  });

  it("refuses anything over 4 MB and accepts exactly 4 MB", async () => {
    expect(LABEL_PHOTO_MAX_BYTES).toBe(4 * 1024 * 1024);
    expect(await readLabelImage(file(jpegBytes(LABEL_PHOTO_MAX_BYTES + 1), "image/jpeg"))).toMatchObject({ ok: false, code: "too_large" });
    expect(await readLabelImage(file(jpegBytes(LABEL_PHOTO_MAX_BYTES), "image/jpeg"))).toMatchObject({ ok: true });
  });
});
