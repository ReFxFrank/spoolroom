/**
 * Reorder links (pure: no DB, no network, client-safe).
 *
 * Turns a list of "this product, this many" lines (each with the product's own store link, or none)
 * into per-store groups with the best link that is KNOWN to work. Nothing here is invented:
 *
 * - Bambu Lab US store (`us.store.bambulab.com`, a Next.js store, not Shopify). Checked 2026-12-12:
 *   the product pages take `?id=<variant>` (what the store's own offer URLs use), but the store has
 *   no cart link: its cart page reads only `id`, `variant` and `p` from the address and keeps the
 *   cart in the signed-in session through its API. So no multi-item link exists; every line gets
 *   its own product page link (the exact color and packaging when the saved link has `?id=`), with
 *   the quantity shown beside it.
 * - Shopify stores: Shopify documents cart permalinks, `https://<store>/cart/<variant>:<qty>,...`
 *   (https://shopify.dev/docs/apps/build/checkout/create-cart-permalinks). Shopify product pages
 *   name the variant with `?variant=<id>`, so a saved link of the shape `/products/<handle>` plus a
 *   numeric `?variant=` becomes a cart link for the whole group. The shape is the only test (the
 *   app never fetches the store while planning): lines also keep their own page link, so a store
 *   that turns out not to be Shopify still works line by line.
 * - Everything else: the saved product page, one line at a time.
 * - No saved link: "no store link", never a guess.
 */
import { isHttpUrl } from "@/lib/safe-url";

export const BAMBU_US_HOST = "us.store.bambulab.com";
export const MAX_REORDER_QUANTITY = 999;

export type StoreKind = "bambu-us" | "shopify" | "page";

export interface ParsedStoreUrl {
  /** The link as saved, normalized by URL(). */
  url: string;
  host: string;
  origin: string;
  kind: StoreKind;
  /** Bambu `?id=` or Shopify `?variant=` when numeric, else null. */
  variantId: string | null;
}

const VARIANT = /^\d{6,20}$/;
const SHOPIFY_PRODUCT_PATH = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?products\/[^/]+\/?$/i;

/** Reads a saved store link. Null when it isn't a usable http(s) address. */
export function parseStoreUrl(raw: string | null | undefined): ParsedStoreUrl | null {
  const text = (raw ?? "").trim();
  if (!isHttpUrl(text)) return null;
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return null;
  }
  if (u.username || u.password) return null;
  const host = u.hostname.toLowerCase();
  if (host === BAMBU_US_HOST && u.protocol === "https:") {
    const id = u.searchParams.get("id");
    return { url: u.toString(), host, origin: u.origin, kind: "bambu-us", variantId: id && VARIANT.test(id) ? id : null };
  }
  if (u.protocol === "https:" && SHOPIFY_PRODUCT_PATH.test(u.pathname)) {
    const v = u.searchParams.get("variant");
    if (v && VARIANT.test(v)) return { url: u.toString(), host, origin: u.origin, kind: "shopify", variantId: v };
  }
  return { url: u.toString(), host, origin: u.origin, kind: "page", variantId: null };
}

export interface ReorderLineInput {
  key: string;
  label: string;
  quantity: number;
  storeUrl: string | null;
}

export interface PlannedLine {
  key: string;
  label: string;
  quantity: number;
  /** The product page (the exact variant when the saved link names one). */
  pageUrl: string;
  /** True when the group's cart link includes this line. */
  inCart: boolean;
}

export interface StoreGroup {
  /** The host: one group per store. */
  id: string;
  /** "Bambu Lab US store" or the host without "www.". */
  label: string;
  kind: StoreKind;
  lines: PlannedLine[];
  /** A Shopify cart permalink with every line that names a variant; null otherwise. */
  cartUrl: string | null;
  /** One sentence on what opening does here. */
  howItWorks: string;
}

export interface ReorderPlan {
  groups: StoreGroup[];
  /** Lines with no usable store link. */
  noLink: { key: string; label: string; quantity: number }[];
}

export function clampQuantity(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(MAX_REORDER_QUANTITY, Math.floor(n)));
}

function storeLabel(p: ParsedStoreUrl): string {
  return p.kind === "bambu-us" ? "Bambu Lab US store" : p.host.replace(/^www\./, "");
}

const HOW: Record<StoreKind, (cart: boolean) => string> = {
  "bambu-us": () => "Bambu's store has no multi-item cart link, so open each page and add the amount shown.",
  shopify: (cart) =>
    cart ? "One link puts every item below in this store's cart with its quantity." : "Open each page and add the amount shown.",
  page: () => "Open each page and add the amount shown.",
};

/** Cart permalink for the Shopify lines of one store (same variant twice is summed). */
export function shopifyCartUrl(origin: string, items: readonly { variantId: string; quantity: number }[]): string | null {
  const sums = new Map<string, number>();
  for (const i of items) {
    const q = clampQuantity(i.quantity);
    if (q > 0) sums.set(i.variantId, Math.min(MAX_REORDER_QUANTITY, (sums.get(i.variantId) ?? 0) + q));
  }
  if (sums.size === 0) return null;
  return `${origin}/cart/${[...sums].map(([v, q]) => `${v}:${q}`).join(",")}`;
}

/**
 * Groups lines by store and builds the links. A line with quantity 0 (or less) is dropped (that is
 * how the screen removes a line). Order: stores in first-seen order, lines in input order.
 */
export function planReorder(lines: readonly ReorderLineInput[]): ReorderPlan {
  const groups = new Map<string, { parsedFirst: ParsedStoreUrl; lines: { line: PlannedLine; variantId: string | null }[] }>();
  const noLink: ReorderPlan["noLink"] = [];
  for (const l of lines) {
    const quantity = clampQuantity(l.quantity);
    if (quantity === 0) continue;
    const parsed = parseStoreUrl(l.storeUrl);
    if (!parsed) {
      noLink.push({ key: l.key, label: l.label, quantity });
      continue;
    }
    let g = groups.get(parsed.host);
    if (!g) groups.set(parsed.host, (g = { parsedFirst: parsed, lines: [] }));
    else if (parsed.kind === "shopify" && g.parsedFirst.kind !== "shopify") g.parsedFirst = parsed;
    g.lines.push({ line: { key: l.key, label: l.label, quantity, pageUrl: parsed.url, inCart: false }, variantId: parsed.kind === "shopify" ? parsed.variantId : null });
  }
  const out: StoreGroup[] = [];
  for (const [host, g] of groups) {
    const p = g.parsedFirst;
    let cartUrl: string | null = null;
    if (p.kind === "shopify") {
      const inCart = g.lines.filter((x) => x.variantId !== null);
      cartUrl = shopifyCartUrl(p.origin, inCart.map((x) => ({ variantId: x.variantId!, quantity: x.line.quantity })));
      if (cartUrl) for (const x of inCart) x.line.inCart = true;
    }
    out.push({ id: host, label: storeLabel(p), kind: p.kind, lines: g.lines.map((x) => x.line), cartUrl, howItWorks: HOW[p.kind](cartUrl !== null) });
  }
  return { groups: out, noLink };
}

/** "Copy as text" for one store: quantities and links, one line each. */
export function groupText(group: StoreGroup): string {
  const rows = group.lines.map((l) => `- ${l.quantity} × ${l.label}: ${l.pageUrl}`);
  return [group.label, ...(group.cartUrl ? [`Cart: ${group.cartUrl}`] : []), ...rows].join("\n");
}
