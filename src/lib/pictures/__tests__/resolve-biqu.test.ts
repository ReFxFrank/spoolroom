// The picture resolver against BIQU's CryoGrip plates. The fixtures are in Shopify's `/products/<handle>.js`
// shape and hold only what BIQU's own store returned on 2026-12-12 (its search JSON: product id, title,
// featured image, and per variant the id, title, availability and picture). The product pages and
// `.js` answered 429 to this check, so the fixtures were assembled from that store answer, not copied.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ACCESSORY_CATALOG_SEED } from "@/lib/accessories/catalog-data";
import { imageFromShopifyProduct, shopifyProductJsUrl } from "../resolve";

const FIX = path.join(__dirname, "..", "__fixtures__");

type ShopifyJs = { handle: string; featured_image: string; variants: { id: number; title: string; featured_image: { src: string } }[] };
const fixtures = new Map<string, ShopifyJs>(
  ["biqu-panda-buildplate-cryogrip-pro", "biqu-panda-buildplate-cryogrip-pro-for-bambu", "biqu-omni-cryogrip"].map((h) => [
    h,
    JSON.parse(fs.readFileSync(path.join(FIX, `${h}.js.json`), "utf8")) as ShopifyJs,
  ]),
);

const cryoRows = ACCESSORY_CATALOG_SEED.filter((r) => r.brand === "BIQU" && /cryogrip/i.test(r.line));

describe("BIQU CryoGrip plates", () => {
  it("every CryoGrip row is a variant on its page, with the same id", () => {
    expect(cryoRows.length).toBe(16);
    for (const row of cryoRows) {
      const handle = new URL(row.sourceUrl).pathname.split("/").at(-1)!;
      const product = fixtures.get(handle);
      expect(product, row.ref).toBeDefined();
      expect(shopifyProductJsUrl(row.sourceUrl)).toBe(`https://biqu.equipment/products/${handle}.js`);
      expect(product!.variants.some((v) => String(v.id) === row.variantRef), row.ref).toBe(true);
    }
  });

  it("each color resolves to its own picture through the row's ?variant=", () => {
    const seen = new Set<string>();
    for (const row of cryoRows) {
      const handle = new URL(row.sourceUrl).pathname.split("/").at(-1)!;
      const product = fixtures.get(handle)!;
      const variant = product.variants.find((v) => String(v.id) === row.variantRef)!;
      const got = imageFromShopifyProduct(product, row.sourceUrl, {});
      expect(got, row.ref).toEqual({ imageUrl: variant.featured_image.src, how: "shopify_variant" });
      expect(got!.imageUrl).toMatch(/^https:\/\/cdn\.shopify\.com\/s\/files\/1\/1619\/4791\/files\//);
      seen.add(got!.imageUrl);
    }
    // No two catalog rows share a picture: the colors and sizes are told apart.
    expect(seen.size).toBe(cryoRows.length);
  });

  it("the color names BIQU uses are in the picker's variant text", () => {
    const variants = cryoRows.map((r) => r.variant ?? "");
    for (const color of ["Blue", "Matte Orange", "Glacier-Original", "Glacier-Purple", "Glacier-Green", "Glacier-Pink", "Glacier-Yellow"]) {
      expect(variants.some((v) => v.includes(color)), color).toBe(true);
    }
  });

  it("the product page alone falls back to the product picture", () => {
    const product = fixtures.get("biqu-panda-buildplate-cryogrip-pro-for-bambu")!;
    expect(imageFromShopifyProduct(product, "https://biqu.equipment/products/biqu-panda-buildplate-cryogrip-pro-for-bambu", {})).toEqual({
      imageUrl: product.featured_image,
      how: "shopify_product",
    });
  });
});
