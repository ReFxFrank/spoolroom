// The price readers on real store page shapes: Bambu Lab's US store JSON-LD (trimmed copies of the
// real pages in src/lib/pictures/__fixtures__), Shopify product JSON (.js and .json) and garbage.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  availabilityOf,
  currencyCode,
  decimalToCents,
  offersFromHtml,
  offersFromJsonLd,
  offersFromShopify,
  pageCurrency,
  pickOffer,
  readingOf,
  REASON_AMBIGUOUS,
  REASON_NO_CURRENCY,
  REASON_NO_PRICE,
  REASON_NO_VARIANT_PRICE,
  REASON_VARIANT_GONE,
} from "../readers";

const FIXTURES = path.join(process.cwd(), "src", "lib", "pictures", "__fixtures__");
const read = (name: string) => fs.readFileSync(path.join(FIXTURES, name), "utf8");
const ld = (obj: unknown) => `<html><head><script type="application/ld+json">${JSON.stringify(obj)}</script></head><body></body></html>`;

describe("values", () => {
  it("prices become cents only when they are a plain positive amount", () => {
    expect(decimalToCents("19.99")).toBe(1999);
    expect(decimalToCents(15.9)).toBe(1590);
    expect(decimalToCents("18")).toBe(1800);
    expect(decimalToCents(" 24.5 ")).toBe(2450);
    for (const bad of ["$19.99", "19,99", "1,299.00", "from 19.99", "19.999", "-5", "0", "0.00", "", null, undefined, NaN, Infinity, "1e3", {}]) {
      expect(decimalToCents(bad), String(bad)).toBeNull();
    }
    expect(decimalToCents("99999999")).toBeNull(); // past the sanity cap
  });

  it("currency codes are 3 letters", () => {
    expect(currencyCode("usd")).toBe("USD");
    expect(currencyCode("EUR")).toBe("EUR");
    expect(currencyCode("$")).toBeNull();
    expect(currencyCode("US Dollar")).toBeNull();
  });

  it("schema.org availability reads as in stock / out / unknown", () => {
    expect(availabilityOf("https://schema.org/InStock")).toBe(true);
    expect(availabilityOf("http://schema.org/LimitedAvailability")).toBe(true);
    expect(availabilityOf("InStock")).toBe(true);
    expect(availabilityOf("https://schema.org/OutOfStock")).toBe(false);
    expect(availabilityOf("https://schema.org/PreOrder")).toBe(false);
    expect(availabilityOf("https://schema.org/SoldOut")).toBe(false);
    expect(availabilityOf("maybe")).toBeNull();
    expect(availabilityOf(undefined)).toBeNull();
  });
});

describe("Bambu Lab's US store (JSON-LD ProductGroup)", () => {
  const html = read("bambu-us-pla-matte.html");
  const offers = offersFromHtml(html);

  it("lists every variant with its own price, currency and stock", () => {
    expect(offers).toHaveLength(5);
    const charcoalRefill = offers.find((o) => o.ids.includes("40489681944712"))!;
    expect(charcoalRefill).toMatchObject({ name: "PLA Matte - Charcoal (11101) / Refill / 1kg", priceCents: 1599, currency: "USD", available: true });
    const ivoryRefill = offers.find((o) => o.ids.includes("40489681780872"))!;
    expect(ivoryRefill).toMatchObject({ priceCents: 1599, available: false });
    expect(pageCurrency(html, offers)).toBe("USD");
  });

  it("the link's ?id= picks exactly that variant", () => {
    const pick = pickOffer(offers, { variantRef: "41078280126600" });
    expect(pick.ok && pick.offer.name).toBe("PLA Matte - Charcoal (11101) / Filament with spool / 1kg");
    const reading = pick.ok ? readingOf(pick.offer, "jsonld", { variantRef: "41078280126600" }) : null;
    expect(reading).toEqual({ priceCents: 1899, currency: "USD", available: true, variantRef: "41078280126600", reader: "jsonld" });
  });

  it("a variant id the page no longer lists is never replaced by another one", () => {
    expect(pickOffer(offers, { variantRef: "999", bambuCode: "11101", format: "refill" })).toEqual({ ok: false, reason: REASON_VARIANT_GONE });
  });

  it("without an id: the Bambu code and the packaging must narrow it to exactly one", () => {
    const refill = pickOffer(offers, { bambuCode: "11101", format: "refill" });
    expect(refill.ok && refill.offer.ids).toContain("40489681944712");
    const spool = pickOffer(offers, { bambuCode: "11101", format: "spool" });
    expect(spool.ok && spool.offer.ids).toContain("41078280126600");
    // Code alone fits two packagings: not a guess.
    expect(pickOffer(offers, { bambuCode: "11101" })).toEqual({ ok: false, reason: REASON_AMBIGUOUS });
    // Color name only works the same way.
    const lemon = pickOffer(offers, { colorName: "Lemon Yellow" });
    expect(lemon.ok && lemon.offer.priceCents).toBe(1599);
    expect(pickOffer(offers, {})).toEqual({ ok: false, reason: REASON_AMBIGUOUS });
  });

  it("the store's own strikethrough price is never read as the selling price", () => {
    const tpu = offersFromHtml(read("bambu-us-tpu-85a-tpu-90a.html"));
    const white = tpu.find((o) => o.ids.includes("667270238289068033"))!;
    expect(white.priceCents).toBe(2519);
  });
});

describe("Shopify product JSON", () => {
  const js = JSON.parse(read("shopify-product.js.json")) as Record<string, unknown>;

  it(".js: integer cents and available per variant, the currency from the page", () => {
    const offers = offersFromShopify(
      {
        id: 1,
        title: "PETG",
        variants: [
          { id: 4100000001, title: "Teal / 1 kg", price: 2499, available: false },
          { id: 4100000002, title: "Black / 1 kg", price: 1999, available: true },
        ],
      },
      "USD",
    );
    expect(offers).toEqual([
      { ids: ["4100000001"], name: "Teal / 1 kg", priceCents: 2499, currency: "USD", available: false },
      { ids: ["4100000002"], name: "Black / 1 kg", priceCents: 1999, currency: "USD", available: true },
    ]);
    const pick = pickOffer(offers, { variantRef: "4100000002" });
    expect(pick.ok && readingOf(pick.offer, "shopify", { variantRef: "4100000002" })).toEqual({
      priceCents: 1999,
      currency: "USD",
      available: true,
      variantRef: "4100000002",
      reader: "shopify",
    });
  });

  it(".json: a decimal price string and no stock (stock stays unknown)", () => {
    const offers = offersFromShopify({ product: { variants: [{ id: 55, title: "Default Title", price: "21.50" }] } }, "EUR");
    expect(offers).toEqual([{ ids: ["55"], name: "Default Title", priceCents: 2150, currency: "EUR", available: null }]);
    expect(pickOffer(offers, {}).ok).toBe(true); // the only variant
  });

  it("no currency on the page means no reading", () => {
    const offers = offersFromShopify({ variants: [{ id: 9, price: 1999, available: true }] }, null);
    expect(pickOffer(offers, {})).toEqual({ ok: false, reason: REASON_NO_CURRENCY });
  });

  it("the picture fixture's variants parse (ids and names), whatever their prices", () => {
    expect(offersFromShopify(js, "USD").length).toBeGreaterThan(0);
  });

  it("reads the currency from the og:price meta or Shopify.currency", () => {
    expect(pageCurrency(`<meta property="og:price:currency" content="cad"><meta property="og:price:amount" content="19.99">`)).toBe("CAD");
    expect(pageCurrency(`<script>Shopify.currency = {"active":"GBP","rate":"1.0"};</script>`)).toBe("GBP");
    expect(pageCurrency("<html>nothing here</html>")).toBeNull();
  });
});

describe("plain schema.org Product offers", () => {
  it("one Product with one Offer is read", () => {
    const offers = offersFromHtml(
      ld({ "@context": "https://schema.org", "@type": "Product", name: "PLA Teal", sku: "PT-1", offers: { "@type": "Offer", price: "22.00", priceCurrency: "USD", availability: "https://schema.org/InStock" } }),
    );
    expect(offers).toEqual([{ ids: ["PT-1"], name: "PLA Teal", priceCents: 2200, currency: "USD", available: true }]);
    expect(pickOffer(offers, {}).ok).toBe(true);
  });

  it("offers that disagree on the price give no price; an @graph is flattened", () => {
    const offers = offersFromHtml(
      ld({
        "@graph": [
          {
            "@type": "Product",
            name: "Two prices",
            offers: [
              { "@type": "Offer", price: "20.00", priceCurrency: "USD" },
              { "@type": "Offer", price: "25.00", priceCurrency: "USD" },
            ],
          },
        ],
      }),
    );
    expect(offers).toHaveLength(1);
    expect(pickOffer(offers, {})).toEqual({ ok: false, reason: REASON_NO_VARIANT_PRICE });
  });

  it("an AggregateOffer range alone is not a price", () => {
    const offers = offersFromHtml(ld({ "@type": "Product", name: "Range", offers: { "@type": "AggregateOffer", lowPrice: "18.00", highPrice: "30.00", priceCurrency: "USD" } }));
    expect(pickOffer(offers, {})).toEqual({ ok: false, reason: REASON_NO_PRICE });
  });

  it("a price without a currency is not read", () => {
    const offers = offersFromJsonLd([{ "@type": "Product", name: "No currency", offers: { "@type": "Offer", price: "20.00" } }]);
    expect(pickOffer(offers, {})).toEqual({ ok: false, reason: REASON_NO_CURRENCY });
  });
});

describe("garbage pages", () => {
  it("no JSON-LD, broken JSON-LD, prices only in the text or scripts: nothing is read", () => {
    for (const html of [
      "<html><body><h1>PLA Teal</h1><p>Price: $19.99</p><p>In stock</p></body></html>",
      `<script type="application/ld+json">{ "@type": "Product", "offers": { "price": 19.99, </script>`,
      `<script>window.__DATA__ = {"price": 19.99, "currency": "USD"}</script>`,
      `<script type="application/ld+json">{"@type":"Organization","name":"Shop"}</script>`,
      "",
    ]) {
      expect(pickOffer(offersFromHtml(html), {})).toEqual({ ok: false, reason: REASON_NO_PRICE });
    }
    expect(offersFromShopify("not json", "USD")).toEqual([]);
    expect(offersFromShopify({ variants: "nope" }, "USD")).toEqual([]);
    expect(offersFromShopify({ variants: [{ id: 1, price: "19.99", available: true }] }, "USD")[0].priceCents).toBeNull(); // .js must be integer cents
  });
});
