import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { jsonLdBlocks } from "@/lib/pictures/resolve";
import {
  BAMBU_STORE_CHECKED_ON,
  BAMBU_STORE_LINES,
  BAMBU_STORE_ORIGIN,
  BAMBU_STORE_PAGES,
  BAMBU_STORE_UNMAPPED,
  bambuStoreLinkFor,
  isBambuBrandName,
  storeLineKey,
  storePagesForLine,
  type StoreLinkProduct,
} from "../bambu-store";

const FIX = path.join(__dirname, "..", "..", "pictures", "__fixtures__");
const MATTE = "https://us.store.bambulab.com/products/pla-matte";

function product(over: Partial<StoreLinkProduct>): StoreLinkProduct {
  return { line: "PLA Matte", bambuColorCode: null, colorName: "Ivory White", format: "spool", netWeightG: 1000, ...over };
}

describe("the store map (invariants)", () => {
  it("has a checked date and only https us.store.bambulab.com product pages", () => {
    expect(BAMBU_STORE_CHECKED_ON).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(BAMBU_STORE_PAGES.length).toBeGreaterThan(30);
    for (const p of BAMBU_STORE_PAGES) {
      expect(p.url).toBe(`${BAMBU_STORE_ORIGIN}/products/${p.handle}`);
      expect(new URL(p.url).protocol).toBe("https:");
      expect(new URL(p.url).host).toBe("us.store.bambulab.com");
      expect(p.variants.length).toBeGreaterThan(0);
      for (const v of p.variants) {
        expect(v.id).toMatch(/^\d{1,20}$/);
        if (v.code !== null) expect(v.code).toMatch(/^\d{5}$/);
        expect([null, "spool", "refill"]).toContain(v.format);
      }
    }
  });

  it("maps every line to pages in the data file, and no line is both mapped and unmapped", () => {
    const handles = new Set(BAMBU_STORE_PAGES.map((p) => p.handle));
    for (const [line, list] of Object.entries(BAMBU_STORE_LINES)) {
      expect(list.length, line).toBeGreaterThan(0);
      for (const h of list) expect(handles.has(h), `${line} -> ${h}`).toBe(true);
      expect(BAMBU_STORE_UNMAPPED[line], line).toBeUndefined();
    }
    for (const reason of Object.values(BAMBU_STORE_UNMAPPED)) expect(reason.length).toBeGreaterThan(10);
  });

  it("keeps line keys apart where Bambu does (Silk vs Silk+, Tough vs Tough+)", () => {
    expect(storeLineKey("PLA Silk+")).not.toBe(storeLineKey("PLA Silk"));
    expect(storeLineKey("PLA Silk Plus")).toBe(storeLineKey("PLA Silk+"));
    expect(storeLineKey("Bambu PLA-CF")).toBe(storeLineKey("PLA CF"));
    expect(storePagesForLine("pla silk+")?.[0].handle).toBe("pla-silk-upgrade");
    expect(storePagesForLine("PLA Silk")?.[0].handle).toBe("pla-silk-multi-color");
    expect(storePagesForLine("PLA Tough")).toBeNull();
  });

  it("agrees with the saved store pages (fixture variant ids and codes are in the data file)", () => {
    for (const f of ["bambu-us-pla-matte.html", "bambu-us-petg-hf.html", "bambu-us-tpu-85a-tpu-90a.html"]) {
      const blocks = jsonLdBlocks(fs.readFileSync(path.join(FIX, f), "utf8"));
      const group = blocks.find((b) => (b as { "@type"?: string })["@type"] === "ProductGroup") as {
        url: string;
        hasVariant: { name: string; offers: { url: string } }[];
      };
      const page = BAMBU_STORE_PAGES.find((p) => p.url === group.url)!;
      expect(page, f).toBeDefined();
      for (const v of group.hasVariant) {
        const id = new URL(v.offers.url).searchParams.get("id");
        const stored = page.variants.find((x) => x.id === id);
        expect(stored, v.name).toBeDefined();
        expect(v.name).toContain(`${stored!.code})`);
      }
    }
  });
});

describe("isBambuBrandName", () => {
  it("accepts Bambu and Bambu Lab in any case, nothing else", () => {
    for (const n of ["Bambu", "bambu lab", "BAMBU LAB", " Bambu Lab ", "BambuLab"]) expect(isBambuBrandName(n), n).toBe(true);
    for (const n of ["Inland", "Dancyn 3D Prints", "Bambu Clone Co", "", null]) expect(isBambuBrandName(n), String(n)).toBe(false);
  });
});

describe("bambuStoreLinkFor", () => {
  it("links the exact variant: code, packaging and weight (spool and refill differ)", () => {
    expect(bambuStoreLinkFor(product({ bambuColorCode: "11100", format: "spool" }))).toEqual({
      url: `${MATTE}?id=41078280159368`,
      handle: "pla-matte",
      variantId: "41078280159368",
    });
    expect(bambuStoreLinkFor(product({ bambuColorCode: "11100", format: "refill" }))?.url).toBe(`${MATTE}?id=40489681780872`);
  });

  it("uses the page alone when the packaging or weight isn't sold", () => {
    expect(bambuStoreLinkFor(product({ bambuColorCode: "11100", netWeightG: 500 }))).toEqual({ url: MATTE, handle: "pla-matte", variantId: null });
    expect(bambuStoreLinkFor(product({ bambuColorCode: "11100", format: "bulk" }))?.url).toBe(MATTE);
  });

  it("matches by color name when there is no code, and gives nothing for an unknown name", () => {
    expect(bambuStoreLinkFor(product({ colorName: "ivory-white", format: "refill" }))?.url).toBe(`${MATTE}?id=40489681780872`);
    expect(bambuStoreLinkFor(product({ colorName: "Some Other Color" }))).toBeNull();
  });

  it("gives no link for a code the store doesn't sell, or a line it doesn't carry", () => {
    // PETG Matte Yellow (35400) is in BambuStudio's table but not on the US store page.
    expect(bambuStoreLinkFor(product({ line: "PETG Matte", bambuColorCode: "35400", colorName: "Yellow" }))).toBeNull();
    expect(bambuStoreLinkFor(product({ line: "PLA Tough", bambuColorCode: "12300", colorName: "Orange" }))).toBeNull();
    expect(bambuStoreLinkFor(product({ line: "PLA Tough", colorName: "Orange" }))).toBeNull();
    expect(bambuStoreLinkFor(product({ line: null, colorName: "Orange" }))).toBeNull();
  });

  it("trusts the code over a missing or mistyped line", () => {
    expect(bambuStoreLinkFor(product({ line: null, bambuColorCode: "11100" }))?.url).toBe(`${MATTE}?id=41078280159368`);
    expect(bambuStoreLinkFor(product({ line: "PLA Basic", bambuColorCode: "11100" }))?.handle).toBe("pla-matte");
  });

  it("finds colors sold on a second page of the line (PLA Basic gradients)", () => {
    const gradient = BAMBU_STORE_PAGES.find((p) => p.handle === "pla-basic-gradient")!.variants[0];
    const link = bambuStoreLinkFor(product({ line: "PLA Basic", bambuColorCode: gradient.code, format: gradient.format ?? "spool", netWeightG: gradient.weightG ?? 1000 }));
    expect(link?.handle).toBe("pla-basic-gradient");
    expect(link?.variantId).toBe(gradient.id);
  });

  it("takes variants the store doesn't split by packaging (TPU 85A / 90A)", () => {
    const link = bambuStoreLinkFor(product({ line: "TPU 90A", bambuColorCode: "51105", colorName: "White", format: "spool" }));
    expect(link?.url).toBe("https://us.store.bambulab.com/products/tpu-85a-tpu-90a?id=667270238289068033");
  });
});
