// The picture resolver against trimmed copies of real Bambu Lab US store pages (read 2026-12-12),
// fed the store links SPOOLROOM fills (src/lib/catalog/bambu-store.ts).
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { bambuStoreLinkFor } from "@/lib/catalog/bambu-store";
import { jsonLdBlocks, resolveFromHtml } from "../resolve";

const FIX = path.join(__dirname, "..", "__fixtures__");

function page(file: string) {
  const html = fs.readFileSync(path.join(FIX, file), "utf8");
  const group = jsonLdBlocks(html).find((b) => (b as { "@type"?: string })["@type"] === "ProductGroup") as {
    url: string;
    hasVariant: { name: string; image: string; offers: { url: string } }[];
  };
  const imageOf = (code: string, packaging?: RegExp) =>
    group.hasVariant.find((v) => v.name.includes(`(${code})`) && (!packaging || packaging.test(v.name)))!.image;
  return { html, url: group.url, imageOf };
}

describe("Bambu Lab US store pages", () => {
  it("PLA Matte: the filled variant link picks the exact spool or refill picture", () => {
    const p = page("bambu-us-pla-matte.html");
    for (const [format, packaging] of [
      ["spool", /with spool/],
      ["refill", /Refill/],
    ] as const) {
      const link = bambuStoreLinkFor({ line: "PLA Matte", bambuColorCode: "11101", colorName: "Charcoal", format, netWeightG: 1000 })!;
      expect(link.variantId).not.toBeNull();
      expect(resolveFromHtml(p.html, link.url, { bambuCode: "11101", colorName: "Charcoal", format })).toEqual({
        imageUrl: p.imageOf("11101", packaging),
        how: "jsonld_variant",
      });
    }
  });

  it("PLA Matte: the line page alone still finds the color by code, then by name", () => {
    const p = page("bambu-us-pla-matte.html");
    expect(resolveFromHtml(p.html, p.url, { bambuCode: "11400", format: "refill" })?.imageUrl).toBe(p.imageOf("11400"));
    expect(resolveFromHtml(p.html, p.url, { colorName: "Lemon Yellow" })?.imageUrl).toBe(p.imageOf("11400"));
  });

  it("PETG HF: a refill link and a spool link resolve to their own variant pictures", () => {
    const p = page("bambu-us-petg-hf.html");
    const refill = bambuStoreLinkFor({ line: "PETG HF", bambuColorCode: "33102", colorName: "Black", format: "refill", netWeightG: 1000 })!;
    const spool = bambuStoreLinkFor({ line: "PETG HF", bambuColorCode: "33102", colorName: "Black", format: "spool", netWeightG: 1000 })!;
    expect(refill.url).not.toBe(spool.url);
    expect(resolveFromHtml(p.html, refill.url, {})?.imageUrl).toBe(p.imageOf("33102", /Refill/));
    expect(resolveFromHtml(p.html, spool.url, {})?.imageUrl).toBe(p.imageOf("33102", /with spool/));
  });

  it("TPU 85A / 90A: names without packaging and a code glued to the color still match", () => {
    const p = page("bambu-us-tpu-85a-tpu-90a.html");
    const link = bambuStoreLinkFor({ line: "TPU 85A", bambuColorCode: "51201", colorName: "Rose Beige/Flesh", format: "spool", netWeightG: 1000 })!;
    expect(resolveFromHtml(p.html, link.url, {})).toEqual({ imageUrl: p.imageOf("51201"), how: "jsonld_variant" });
    expect(resolveFromHtml(p.html, p.url, { bambuCode: "51107" })?.imageUrl).toBe(p.imageOf("51107"));
  });

  it("falls back to the page's og:image when the color isn't on it", () => {
    const p = page("bambu-us-petg-hf.html");
    expect(resolveFromHtml(p.html, p.url, { bambuCode: "99999", colorName: "Nope" })?.how).toBe("og_image");
  });
});
