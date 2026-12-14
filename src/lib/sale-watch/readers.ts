/**
 * Price readers for store pages (pure: strings and parsed JSON in, offers out; no network).
 *
 * Only two shapes are trusted, never page scripts or the visible text:
 * 1. Shopify product JSON: `/products/<handle>.js` (variants[].price in integer cents,
 *    variants[].available true/false) or `/products/<handle>.json` ({ product: { variants[].price
 *    "19.99" } }, no stock). Neither carries the currency, so it comes from the page itself (the
 *    JSON-LD priceCurrency, the og:price:currency / product:price:currency meta, or the
 *    `Shopify.currency.active` value); none = no reading.
 * 2. schema.org JSON-LD on the page: a Product with `offers` (Offer or a list of them), or a
 *    ProductGroup whose `hasVariant[]` Products carry their own offer. price + priceCurrency +
 *    availability. Bambu Lab's US store (a Next.js site, not Shopify: its `.js` / `.json` answer 404,
 *    docs/how-it-works.md "Pictures") lists every variant this way, each with its own offer URL `?id=<sku>`.
 *
 * The variant: the link's own `?variant=` / `?id=` must be on the page, exactly. A link without one
 * is read only when the page has a single variant, or when the 5-digit Bambu code (else the color
 * name) and the packaging narrow it to exactly one. Anything less is "can't watch", never a guess.
 */
import { jsonLdBlocks, metaContent, variantRefFromUrl } from "@/lib/pictures/resolve";

/** One variant's offer as the store states it. */
export interface Offer {
  /** Ids the variant can be named by (Shopify variant id, sku, the offer URL's ?id= / ?variant=). */
  ids: string[];
  /** The variant's own name ("PLA Matte - Charcoal (11101) / Refill / 1kg"). */
  name: string;
  /** Integer cents, or null when the store gives none (or several that disagree). */
  priceCents: number | null;
  /** ISO 4217 code, or null when not stated. */
  currency: string | null;
  /** In stock true / false; null = the store doesn't say. */
  available: boolean | null;
}

export interface ReadHints {
  /** The store link's variant id (?variant= / ?id=), if any. */
  variantRef?: string | null;
  /** Bambu 5-digit color code. */
  bambuCode?: string | null;
  colorName?: string | null;
  format?: "spool" | "refill" | "bulk" | null;
}

export interface PriceReading {
  priceCents: number;
  currency: string;
  available: boolean | null;
  variantRef: string | null;
  reader: "shopify" | "jsonld";
}

export type PickResult = { ok: true; offer: Offer } | { ok: false; reason: string };

/** Largest price taken seriously (10,000.00): anything above is a parse error, not a spool. */
export const MAX_PRICE_CENTS = 1_000_000;

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

/** "19.99", 19.99, "19" → cents. Anything else (ranges, "From $19", commas, negatives) → null. */
export function decimalToCents(v: unknown): number | null {
  let s: string;
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return null;
    s = String(v);
  } else if (typeof v === "string") s = v.trim();
  else return null;
  const m = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const cents = Number(m[1]) * 100 + Number((m[2] ?? "0").padEnd(2, "0"));
  return cents > 0 && cents <= MAX_PRICE_CENTS ? cents : null;
}

/** Shopify `.js` prices: integer cents. */
function integerCents(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) && v > 0 && v <= MAX_PRICE_CENTS ? v : null;
}

/** A 3-letter currency code, upper-cased; else null. */
export function currencyCode(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim().toUpperCase();
  return /^[A-Z]{3}$/.test(s) ? s : null;
}

const IN_STOCK = new Set(["instock", "limitedavailability", "onlineonly", "instoreonly"]);
const NOT_IN_STOCK = new Set(["outofstock", "soldout", "discontinued", "preorder", "presale", "backorder"]);

/** schema.org availability ("https://schema.org/InStock", "InStock", "http://schema.org/OutOfStock") → yes / no / unknown. */
export function availabilityOf(v: unknown): boolean | null {
  if (typeof v !== "string") return null;
  const key = v.trim().replace(/^https?:\/\/schema\.org\//i, "").toLowerCase();
  if (IN_STOCK.has(key)) return true;
  if (NOT_IN_STOCK.has(key)) return false;
  return null;
}

// ---------------------------------------------------------------------------
// JSON-LD
// ---------------------------------------------------------------------------

function typeIs(node: unknown, ...types: string[]): boolean {
  const t = (node as { "@type"?: unknown })?.["@type"];
  const list = Array.isArray(t) ? t : [t];
  return list.some((x) => typeof x === "string" && types.includes(x));
}

function asList(v: unknown): unknown[] {
  return Array.isArray(v) ? v : v === undefined || v === null ? [] : [v];
}

/** The selling price of one Offer: `price`, else a priceSpecification that isn't a strikethrough / list price. */
function offerPrice(o: Record<string, unknown>): number | null {
  const direct = decimalToCents(o.price);
  if (direct !== null) return direct;
  for (const spec of asList(o.priceSpecification)) {
    if (!spec || typeof spec !== "object") continue;
    const s = spec as Record<string, unknown>;
    const kind = typeof s.priceType === "string" ? s.priceType.toLowerCase() : "";
    if (kind.includes("strikethrough") || kind.includes("listprice") || kind.includes("msrp")) continue;
    const p = decimalToCents(s.price);
    if (p !== null) return p;
  }
  return null;
}

function offerCurrency(o: Record<string, unknown>): string | null {
  const direct = currencyCode(o.priceCurrency);
  if (direct) return direct;
  for (const spec of asList(o.priceSpecification)) {
    const c = spec && typeof spec === "object" ? currencyCode((spec as Record<string, unknown>).priceCurrency) : null;
    if (c) return c;
  }
  return null;
}

/** All of a node's offers folded into one: values that disagree between offers become null. */
function foldOffers(offers: unknown): { priceCents: number | null; currency: string | null; available: boolean | null; ids: string[] } {
  // An AggregateOffer counts only through the Offers it lists (its low/high range is not a price).
  const flat = asList(offers).flatMap((o) => (o && typeof o === "object" && typeIs(o, "AggregateOffer") ? asList((o as Record<string, unknown>).offers) : [o]));
  const list = flat.filter(
    (o): o is Record<string, unknown> => !!o && typeof o === "object" && (typeIs(o, "Offer") || (o as Record<string, unknown>)["@type"] === undefined),
  );
  const prices = new Set<number | null>();
  const currencies = new Set<string | null>();
  const stock = new Set<boolean | null>();
  const ids: string[] = [];
  for (const o of list) {
    prices.add(offerPrice(o));
    currencies.add(offerCurrency(o));
    stock.add(availabilityOf(o.availability));
    const ref = typeof o.url === "string" ? variantRefFromUrl(o.url) : null;
    if (ref) ids.push(ref);
    for (const k of ["sku", "gtin13", "gtin"]) if (typeof o[k] === "string" || typeof o[k] === "number") ids.push(String(o[k]));
  }
  const one = <T>(s: Set<T | null>): T | null => (s.size === 1 ? ([...s][0] ?? null) : null);
  return { priceCents: one(prices), currency: one(currencies), available: one(stock), ids };
}

function nodeIds(v: Record<string, unknown>): string[] {
  const ids: string[] = [];
  for (const k of ["sku", "productID", "@id", "gtin13", "gtin"]) {
    const x = v[k];
    if (typeof x === "string" || typeof x === "number") ids.push(String(x));
  }
  const fromId = typeof v["@id"] === "string" ? variantRefFromUrl(v["@id"]) : null;
  if (fromId) ids.push(fromId);
  const fromUrl = typeof v.url === "string" ? variantRefFromUrl(v.url) : null;
  if (fromUrl) ids.push(fromUrl);
  return ids;
}

function offerOfNode(v: Record<string, unknown>, fallbackName = ""): Offer | null {
  if (v.offers === undefined) return null;
  const folded = foldOffers(v.offers);
  if (folded.priceCents === null && folded.currency === null && folded.available === null) return null;
  return {
    ids: [...new Set([...nodeIds(v), ...folded.ids])],
    name: typeof v.name === "string" ? v.name : fallbackName,
    priceCents: folded.priceCents,
    currency: folded.currency,
    available: folded.available,
  };
}

/** Every variant offer in the page's JSON-LD: ProductGroup.hasVariant[] first, then plain Products. */
export function offersFromJsonLd(blocks: readonly unknown[]): Offer[] {
  const out: Offer[] = [];
  const nodes = blocks.filter((b): b is Record<string, unknown> => !!b && typeof b === "object");
  for (const g of nodes.filter((n) => typeIs(n, "ProductGroup"))) {
    for (const v of asList(g.hasVariant)) {
      if (!v || typeof v !== "object") continue;
      const offer = offerOfNode(v as Record<string, unknown>, typeof g.name === "string" ? g.name : "");
      if (offer) out.push(offer);
    }
  }
  for (const p of nodes.filter((n) => typeIs(n, "Product"))) {
    const offer = offerOfNode(p);
    if (offer) out.push(offer);
  }
  return out;
}

/** The page's JSON-LD offers (blocks parsed by the picture resolver's jsonLdBlocks). */
export function offersFromHtml(html: string): Offer[] {
  return offersFromJsonLd(jsonLdBlocks(html));
}

// ---------------------------------------------------------------------------
// Shopify
// ---------------------------------------------------------------------------

/**
 * Variants of Shopify product JSON with the page's currency: `.js` (integer cents, `available`) or
 * `.json` ({ product: { variants: [{ price: "19.99" }] } }, stock not given).
 */
export function offersFromShopify(json: unknown, currency: string | null): Offer[] {
  if (!json || typeof json !== "object") return [];
  const wrapped = (json as { product?: unknown }).product;
  const isJson = !!wrapped && typeof wrapped === "object";
  const root = (isJson ? wrapped : json) as Record<string, unknown>;
  const out: Offer[] = [];
  for (const raw of asList(root.variants)) {
    if (!raw || typeof raw !== "object") continue;
    const v = raw as Record<string, unknown>;
    const ids = [v.id, v.sku].filter((x) => typeof x === "string" || typeof x === "number").map(String);
    if (ids.length === 0) continue;
    out.push({
      ids,
      name: [v.title, v.name, v.public_title].filter((x): x is string => typeof x === "string").join(" "),
      priceCents: isJson ? decimalToCents(v.price) : integerCents(v.price),
      currency,
      available: typeof v.available === "boolean" ? v.available : null,
    });
  }
  return out;
}

/**
 * The currency a page states: its JSON-LD offers (when they all agree), the og:price:currency /
 * product:price:currency meta, or Shopify's `Shopify.currency = {"active":"USD"...}`. Null when none.
 */
export function pageCurrency(html: string, offers: readonly Offer[] = offersFromHtml(html)): string | null {
  const fromLd = new Set(offers.map((o) => o.currency).filter((c): c is string => c !== null));
  if (fromLd.size === 1) return [...fromLd][0];
  if (fromLd.size > 1) return null;
  for (const name of ["og:price:currency", "product:price:currency"]) {
    const c = currencyCode(metaContent(html, name));
    if (c) return c;
  }
  const m = /Shopify\.currency\s*=\s*\{[^}]{0,200}?["']active["']\s*:\s*["']([A-Za-z]{3})["']/.exec(html.slice(0, 2_000_000));
  return m ? currencyCode(m[1]) : null;
}

// ---------------------------------------------------------------------------
// Which variant
// ---------------------------------------------------------------------------

function norm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function containsWords(hay: string, needle: string): boolean {
  const n = norm(needle);
  return n !== "" && ` ${norm(hay)} `.includes(` ${n} `);
}

function packagingFits(name: string, format: ReadHints["format"]): boolean {
  if (format === "refill") return /\brefill\b/i.test(name);
  if (format === "spool") return !/\brefill\b/i.test(name);
  return true;
}

export const REASON_NO_PRICE = "The store page has no price SPOOLROOM can read.";
export const REASON_VARIANT_GONE = "The store page doesn't list the color or size in your store link any more.";
export const REASON_AMBIGUOUS = "The store page lists several colors or sizes and the store link doesn't say which one. Open the exact one on the store and save that link.";
export const REASON_NO_VARIANT_PRICE = "The store page shows no single price for this color or size.";
export const REASON_NO_CURRENCY = "The store page doesn't say which currency its price is in.";

/**
 * Picks the offer the product's link means (see the file comment). Never a guess: the link's own
 * variant id exactly, else the only offer, else exactly one by Bambu code / color name + packaging.
 */
export function pickOffer(offers: readonly Offer[], hints: ReadHints): PickResult {
  if (offers.length === 0) return { ok: false, reason: REASON_NO_PRICE };
  const ref = hints.variantRef?.trim();
  let picked: Offer | undefined;
  if (ref) {
    const exact = offers.filter((o) => o.ids.includes(ref));
    if (exact.length !== 1) return { ok: false, reason: exact.length === 0 ? REASON_VARIANT_GONE : REASON_AMBIGUOUS };
    picked = exact[0];
  } else if (offers.length === 1) {
    picked = offers[0];
  } else {
    let pool: Offer[] = [];
    const code = hints.bambuCode?.trim();
    if (code && /^\d{5}$/.test(code)) pool = offers.filter((o) => new RegExp(`(^|\\D)${code}(\\D|$)`).test(o.name));
    if (pool.length === 0 && hints.colorName?.trim()) pool = offers.filter((o) => containsWords(o.name, hints.colorName!));
    if (pool.length > 1 && hints.format) pool = pool.filter((o) => packagingFits(o.name, hints.format));
    if (pool.length !== 1) return { ok: false, reason: REASON_AMBIGUOUS };
    picked = pool[0];
  }
  if (picked.priceCents === null) return { ok: false, reason: REASON_NO_VARIANT_PRICE };
  if (picked.currency === null) return { ok: false, reason: REASON_NO_CURRENCY };
  return { ok: true, offer: picked };
}

/** A reading from a picked offer. */
export function readingOf(offer: Offer, reader: PriceReading["reader"], hints: ReadHints): PriceReading {
  return {
    priceCents: offer.priceCents!,
    currency: offer.currency!,
    available: offer.available,
    variantRef: hints.variantRef?.trim() || offer.ids[0] || null,
    reader,
  };
}
