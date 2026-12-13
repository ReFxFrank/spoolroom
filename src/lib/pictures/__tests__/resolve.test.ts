import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  absoluteHttpsUrl,
  imageFromShopifyProduct,
  jsonLdBlocks,
  looksLikeShopify,
  pickVariant,
  resolveFromHtml,
  shopifyProductJsUrl,
  variantRefFromUrl,
} from "../resolve";

const FIX = path.join(__dirname, "..", "__fixtures__");
const read = (f: string) => fs.readFileSync(path.join(FIX, f), "utf8");
const PAGE = "https://store.fixture.test/products/pla-basic";

describe("variant refs and URLs", () => {
  it("reads ?variant= and ?id=, nothing else", () => {
    expect(variantRefFromUrl("https://x.test/products/a?variant=41154576253026")).toBe("41154576253026");
    expect(variantRefFromUrl("https://x.test/products/a?id=746609042228801577")).toBe("746609042228801577");
    expect(variantRefFromUrl("https://x.test/products/a")).toBeNull();
    expect(variantRefFromUrl("https://x.test/products/a?variant=<script>")).toBeNull();
    expect(variantRefFromUrl("not a url")).toBeNull();
  });

  it("makes image URLs absolute https and refuses anything else", () => {
    expect(absoluteHttpsUrl("//cdn.x.test/a.png", PAGE)).toBe("https://cdn.x.test/a.png");
    expect(absoluteHttpsUrl("/img/a.png", PAGE)).toBe("https://store.fixture.test/img/a.png");
    expect(absoluteHttpsUrl("https://cdn.x.test/a.png?w=1&amp;h=2", PAGE)).toBe("https://cdn.x.test/a.png?w=1&h=2");
    expect(absoluteHttpsUrl("http://cdn.x.test/a.png", PAGE)).toBeNull();
    expect(absoluteHttpsUrl("javascript:alert(1)", PAGE)).toBeNull();
    expect(absoluteHttpsUrl("data:image/png;base64,AAAA", PAGE)).toBeNull();
    expect(absoluteHttpsUrl(42, PAGE)).toBeNull();
  });

  it("builds the Shopify product JSON address from a product page", () => {
    expect(shopifyProductJsUrl("https://biqu.fixture.test/products/panda-build-plate?variant=1")).toBe("https://biqu.fixture.test/products/panda-build-plate.js");
    expect(shopifyProductJsUrl("https://biqu.fixture.test/collections/all")).toBeNull();
  });

  it("recognizes a Shopify page by markup or headers", () => {
    expect(looksLikeShopify('<script src="https://cdn.shopify.com/s/x.js"></script>')).toBe(true);
    expect(looksLikeShopify("<html></html>", { "x-shopid": "123" })).toBe(true);
    expect(looksLikeShopify(read("bambu-like.html"))).toBe(false);
  });
});

describe("JSON-LD product pages (Bambu Lab store style)", () => {
  const html = read("bambu-like.html");

  it("finds the ProductGroup inside @graph", () => {
    expect(jsonLdBlocks(html).some((b) => (b as { "@type"?: string })["@type"] === "ProductGroup")).toBe(true);
  });

  it("prefers the exact variant from the store link's ?id=", () => {
    expect(resolveFromHtml(html, `${PAGE}?id=900002`, {})).toEqual({ imageUrl: "https://cdn.fixture.test/jade-refill.png", how: "jsonld_variant" });
  });

  it("falls back to the 5-digit Bambu code, then the packaging (refill vs spool)", () => {
    expect(resolveFromHtml(html, PAGE, { bambuCode: "10100", format: "spool" })?.imageUrl).toBe("https://cdn.fixture.test/jade-spool.png");
    expect(resolveFromHtml(html, PAGE, { bambuCode: "10100", format: "refill" })?.imageUrl).toBe("https://cdn.fixture.test/jade-refill.png");
    expect(resolveFromHtml(html, PAGE, { colorName: "black" })?.imageUrl).toBe("https://cdn.fixture.test/black-refill.png");
  });

  it("uses the product image when no variant matches, og:image when there is no JSON-LD", () => {
    expect(resolveFromHtml(html, PAGE, { colorName: "Neon Purple" })).toEqual({ imageUrl: "https://cdn.fixture.test/group.png", how: "jsonld_product" });
    const og = '<meta content="https://cdn.fixture.test/og.png" property="og:image">';
    expect(resolveFromHtml(og, PAGE, {})).toEqual({ imageUrl: "https://cdn.fixture.test/og.png", how: "og_image" });
    expect(resolveFromHtml("<html><body>no picture</body></html>", PAGE, {})).toBeNull();
  });

  it("ignores broken JSON-LD blocks", () => {
    const broken = '<script type="application/ld+json">{ not json</script><meta property="og:image" content="https://cdn.fixture.test/x.png">';
    expect(resolveFromHtml(broken, PAGE, {})?.how).toBe("og_image");
  });
});

describe("Shopify product JSON", () => {
  it("the .js shape: the variant's featured image, else the product's", () => {
    const js = JSON.parse(read("shopify-product.js.json"));
    const page = "https://biqu.fixture.test/products/panda-build-plate";
    expect(imageFromShopifyProduct(js, `${page}?variant=41154576253026`, {})).toEqual({ imageUrl: "https://cdn.shopify.fixture.test/files/plate-ts.jpg", how: "shopify_variant" });
    expect(imageFromShopifyProduct(js, `${page}?variant=41154576351330`, {})).toEqual({ imageUrl: "https://cdn.shopify.fixture.test/files/plate-main.jpg", how: "shopify_product" });
  });

  it("the .json shape: variant image_id into images[]", () => {
    const json = JSON.parse(read("shopify-product.json"));
    const page = "https://wham.fixture.test/products/pex";
    expect(imageFromShopifyProduct(json, `${page}?variant=40028490170466`, {})?.imageUrl).toBe("https://cdn.shopify.fixture.test/files/pex-258.jpg");
    expect(imageFromShopifyProduct(json, page, {})?.imageUrl).toBe("https://cdn.shopify.fixture.test/files/pex-main.jpg");
    expect(imageFromShopifyProduct(null, page, {})).toBeNull();
  });

  it("pickVariant: exact id beats names", () => {
    const vs = [
      { ids: ["1"], name: "Jade White Refill", image: null },
      { ids: ["2"], name: "Jade White Spool", image: null },
    ];
    expect(pickVariant(vs, { variantRef: "2", colorName: "Jade White", format: "refill" })?.ids).toEqual(["2"]);
    expect(pickVariant(vs, { colorName: "Jade White", format: "refill" })?.ids).toEqual(["1"]);
    expect(pickVariant([], { variantRef: "1" })).toBeNull();
  });
});
