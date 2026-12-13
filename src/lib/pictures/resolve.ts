/**
 * Finds the picture on an official product page (pure: strings in, URL out; no network).
 *
 * Order, first hit wins:
 * 1. Shopify product JSON (`<page>.js` or `<page>.json`, fetched by the caller for Shopify stores):
 *    the variant named by `?variant=` in the page URL, else one matching the color, its image; else
 *    the product's featured image.
 * 2. Product JSON-LD on the page (`<script type="application/ld+json">`, schema.org Product or
 *    ProductGroup with hasVariant). Bambu Lab's US store (a Next.js site, not Shopify: `.js`/`.json`
 *    answer 404, checked 2026-12-12) lists every variant there with its own image, sku and offer URL
 *    (`?id=<sku>`), and names like "PLA Basic - Jade White (10100) / Refill / 1kg". The variant is
 *    picked by the page URL's `?id=`, else the 5-digit Bambu code, else the color name, and the
 *    packaging (Refill vs "with spool") breaks ties.
 * 3. `og:image`, then `twitter:image`.
 * Image addresses must end up https ("//cdn..." becomes https:); anything else is ignored.
 */

export interface VariantHints {
  /** Variant id from the page URL (`?id=` / `?variant=`) or the catalog row. */
  variantRef?: string | null;
  /** Bambu 5-digit color code ("10100"). */
  bambuCode?: string | null;
  colorName?: string | null;
  format?: "spool" | "refill" | "bulk" | null;
}

export type ResolveHow = "shopify_variant" | "shopify_product" | "jsonld_variant" | "jsonld_product" | "og_image";

export interface ResolvedImage {
  imageUrl: string;
  how: ResolveHow;
}

/** The variant id carried by a product URL (`?id=` on Bambu Lab's store, `?variant=` on Shopify). */
export function variantRefFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    const v = u.searchParams.get("variant") ?? u.searchParams.get("id");
    return v && /^[A-Za-z0-9_-]{1,40}$/.test(v) ? v : null;
  } catch {
    return null;
  }
}

/** An absolute https URL for `raw` relative to `base`, or null (http, data:, javascript: ... are refused). */
export function absoluteHttpsUrl(raw: unknown, base: string): string | null {
  if (typeof raw !== "string") return null;
  const t = decodeEntities(raw.trim());
  if (!t || t.length > 2048) return null;
  try {
    const u = new URL(t.startsWith("//") ? `https:${t}` : t, base);
    if (u.protocol !== "https:" || u.username || u.password) return null;
    return u.toString();
  } catch {
    return null;
  }
}

const ENTITIES: Record<string, string> = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", "#39": "'", "#x27": "'", "#x2F": "/", "#47": "/" };

function decodeEntities(s: string): string {
  return s.replace(/&(amp|quot|apos|lt|gt|#39|#x27|#x2F|#47);/gi, (m, e: string) => ENTITIES[e] ?? ENTITIES[e.toLowerCase()] ?? m);
}

/** Attributes of a tag's opening text (`<meta property="og:image" content="...">`). */
function attributes(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([a-zA-Z:-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) out[m[1].toLowerCase()] = m[3] ?? m[4] ?? "";
  return out;
}

/** The content of the first `<meta property|name="<name>">` (og:image, twitter:image). */
export function metaContent(html: string, name: string): string | null {
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const a = attributes(m[0]);
    if ((a.property ?? a.name ?? "").toLowerCase() === name && a.content) return a.content;
  }
  return null;
}

/** Every parsed JSON-LD block (at most 20, each up to 2 MB), `@graph` arrays flattened. */
export function jsonLdBlocks(html: string): unknown[] {
  const out: unknown[] = [];
  let n = 0;
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    if (++n > 20) break;
    const text = m[1].trim();
    if (!text || text.length > 2_000_000) continue;
    try {
      const parsed = JSON.parse(text) as unknown;
      const list = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of list) {
        const graph = (item as { "@graph"?: unknown })?.["@graph"];
        if (Array.isArray(graph)) out.push(...graph);
        else out.push(item);
      }
    } catch {
      // a broken block is skipped; the next source may still answer
    }
  }
  return out;
}

function typeIs(node: unknown, ...types: string[]): boolean {
  const t = (node as { "@type"?: unknown })?.["@type"];
  const list = Array.isArray(t) ? t : [t];
  return list.some((x) => typeof x === "string" && types.includes(x));
}

/** The first image of a schema.org `image` value (string, array, or ImageObject). */
function firstImage(v: unknown): string | null {
  if (typeof v === "string") return v;
  if (Array.isArray(v)) {
    for (const x of v) {
      const s = firstImage(x);
      if (s) return s;
    }
    return null;
  }
  if (v && typeof v === "object") {
    const o = v as { url?: unknown; contentUrl?: unknown };
    if (typeof o.url === "string") return o.url;
    if (typeof o.contentUrl === "string") return o.contentUrl;
  }
  return null;
}

interface VariantLike {
  ids: string[];
  name: string;
  image: unknown;
}

function norm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/** A word-boundary match of `needle` in `hay` (both normalized). */
function containsWords(hay: string, needle: string): boolean {
  const n = norm(needle);
  if (!n) return false;
  return ` ${norm(hay)} `.includes(` ${n} `);
}

function packagingScore(name: string, format: VariantHints["format"]): number {
  if (!format) return 0;
  const isRefill = /\brefill\b/i.test(name);
  const isSpool = /\bspool\b/i.test(name);
  if (format === "refill") return isRefill ? 1 : 0;
  if (format === "spool") return isSpool && !isRefill ? 1 : 0;
  return 0;
}

/** Picks the variant matching the hints: exact id first, then Bambu code, then color name. */
export function pickVariant<T extends VariantLike>(variants: readonly T[], hints: VariantHints): T | null {
  if (variants.length === 0) return null;
  const ref = hints.variantRef?.trim();
  if (ref) {
    const exact = variants.find((v) => v.ids.some((id) => id === ref));
    if (exact) return exact;
  }
  let pool: T[] = [];
  const code = hints.bambuCode?.trim();
  if (code && /^\d{5}$/.test(code)) pool = variants.filter((v) => new RegExp(`(^|\\D)${code}(\\D|$)`).test(v.name));
  if (pool.length === 0 && hints.colorName?.trim()) pool = variants.filter((v) => containsWords(v.name, hints.colorName!));
  if (pool.length === 0) return null;
  return [...pool].sort((a, b) => packagingScore(b.name, hints.format) - packagingScore(a.name, hints.format))[0];
}

/** Ids a JSON-LD variant can be named by: sku, productID, @id, and the offer URL's ?id= / ?variant=. */
function jsonLdVariantIds(v: Record<string, unknown>): string[] {
  const ids: string[] = [];
  for (const k of ["sku", "productID", "@id", "gtin13", "gtin"]) {
    const x = v[k];
    if (typeof x === "string" || typeof x === "number") ids.push(String(x));
  }
  const offers = Array.isArray(v.offers) ? v.offers : v.offers ? [v.offers] : [];
  for (const o of offers) {
    const url = (o as { url?: unknown })?.url;
    const ref = typeof url === "string" ? variantRefFromUrl(url) : null;
    if (ref) ids.push(ref);
  }
  const id = typeof v["@id"] === "string" ? variantRefFromUrl(v["@id"] as string) : null;
  if (id) ids.push(id);
  return ids;
}

/** The picture from the page's product JSON-LD, or null. */
export function imageFromJsonLd(blocks: readonly unknown[], pageUrl: string, hints: VariantHints): ResolvedImage | null {
  const products = blocks.filter((b) => typeIs(b, "Product", "ProductGroup")) as Record<string, unknown>[];
  for (const p of products) {
    const variants = (Array.isArray(p.hasVariant) ? p.hasVariant : [])
      .filter((v): v is Record<string, unknown> => !!v && typeof v === "object")
      .map((v) => ({ ids: jsonLdVariantIds(v), name: typeof v.name === "string" ? v.name : "", image: v.image }));
    const picked = pickVariant(variants, hints);
    const fromVariant = picked ? absoluteHttpsUrl(firstImage(picked.image), pageUrl) : null;
    if (fromVariant) return { imageUrl: fromVariant, how: "jsonld_variant" };
  }
  for (const p of products) {
    const own = absoluteHttpsUrl(firstImage(p.image), pageUrl);
    if (own) return { imageUrl: own, how: "jsonld_product" };
  }
  return null;
}

/** The picture of an HTML product page: JSON-LD variant/product, then og:image / twitter:image. */
export function resolveFromHtml(html: string, pageUrl: string, hints: VariantHints): ResolvedImage | null {
  const ld = imageFromJsonLd(jsonLdBlocks(html), pageUrl, { ...hints, variantRef: hints.variantRef ?? variantRefFromUrl(pageUrl) });
  if (ld) return ld;
  for (const name of ["og:image", "og:image:secure_url", "og:image:url", "twitter:image"]) {
    const url = absoluteHttpsUrl(metaContent(html, name), pageUrl);
    if (url) return { imageUrl: url, how: "og_image" };
  }
  return null;
}

/** True for a page served by a Shopify store (its product JSON is then worth asking for). */
export function looksLikeShopify(html: string, headers?: Record<string, string | undefined>): boolean {
  if (headers && (headers["x-shopid"] || headers["x-shopify-stage"] || /shopify/i.test(headers["powered-by"] ?? ""))) return true;
  return /cdn\.shopify\.com|Shopify\.shop\s*=|shopify-features/i.test(html.slice(0, 400_000));
}

/** `<origin><path>.js` for a Shopify product page URL (`/products/<handle>`), else null. */
export function shopifyProductJsUrl(pageUrl: string): string | null {
  try {
    const u = new URL(pageUrl);
    const m = /^(.*\/products\/[A-Za-z0-9_%.-]+?)(\.js|\.json)?\/?$/.exec(u.pathname);
    if (!m) return null;
    return `${u.origin}${m[1]}.js`;
  } catch {
    return null;
  }
}

type ShopifyVariant = { id?: unknown; title?: unknown; name?: unknown; featured_image?: unknown; image_id?: unknown };

/**
 * The picture from Shopify product JSON: `/products/<handle>.js` (variants[].featured_image.src,
 * featured_image) or `/products/<handle>.json` ({ product: { variants[].image_id, images[], image } }).
 */
export function imageFromShopifyProduct(json: unknown, pageUrl: string, hints: VariantHints): ResolvedImage | null {
  if (!json || typeof json !== "object") return null;
  const root = (json as { product?: unknown }).product && typeof (json as { product?: unknown }).product === "object"
    ? ((json as { product: Record<string, unknown> }).product)
    : (json as Record<string, unknown>);
  const images = Array.isArray(root.images) ? (root.images as unknown[]) : [];
  const imageById = new Map<string, string>();
  for (const img of images) {
    if (img && typeof img === "object") {
      const o = img as { id?: unknown; src?: unknown };
      if ((typeof o.id === "number" || typeof o.id === "string") && typeof o.src === "string") imageById.set(String(o.id), o.src);
    }
  }
  const variants = (Array.isArray(root.variants) ? (root.variants as ShopifyVariant[]) : []).map((v) => {
    const featured = v.featured_image as { src?: unknown } | string | null | undefined;
    const src =
      typeof featured === "string" ? featured : typeof featured?.src === "string" ? featured.src : v.image_id != null ? (imageById.get(String(v.image_id)) ?? null) : null;
    return { ids: v.id != null ? [String(v.id)] : [], name: [v.title, v.name].filter((x) => typeof x === "string").join(" "), image: src };
  });
  const picked = pickVariant(variants, { ...hints, variantRef: hints.variantRef ?? variantRefFromUrl(pageUrl) });
  const fromVariant = picked ? absoluteHttpsUrl(picked.image, pageUrl) : null;
  if (fromVariant) return { imageUrl: fromVariant, how: "shopify_variant" };
  const featured = root.featured_image ?? (root.image as { src?: unknown } | undefined)?.src ?? images[0];
  const src = typeof featured === "string" ? featured : typeof (featured as { src?: unknown })?.src === "string" ? (featured as { src: string }).src : null;
  const product = absoluteHttpsUrl(src, pageUrl);
  return product ? { imageUrl: product, how: "shopify_product" } : null;
}
