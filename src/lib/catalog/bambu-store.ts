/**
 * Bambu Lab US store links for Bambu filament (pure: no network, no DB).
 *
 * `bambu-store-data.json` is what Bambu Lab's US store pages said on the date in `checkedOn`
 * (written by `node scripts/bambu-store-links.mjs`, which reads each page's product JSON-LD): per
 * page every variant's store id (`?id=` in its offer URL), 5-digit Bambu code, color name,
 * refill/spool and net weight. Nothing in it is typed by hand or guessed.
 *
 * `BAMBU_STORE_LINES` says which page(s) sell each line of the BambuStudio color table (the
 * `catalog_items` line names). The first page is the line's own page; more pages are listed when
 * the store sells some of the line's colors elsewhere (PLA Basic's gradients). A line is listed
 * only when its page carries that line's colors (checked against the BambuStudio codes on
 * 2026-12-12); lines without a confirmed page are in BAMBU_STORE_UNMAPPED with the reason.
 *
 * The store keeps spool and refill as variants of one page, so the page is per line and the exact
 * packaging is a variant: a product gets `<page>?id=<variant>` when exactly its code (or, without
 * a code, its color name), packaging and net weight are on the page, else the page itself (the
 * picture resolver finds the color there by code or name). A color no page lists gets no link (see
 * bambuStoreLinkFor).
 */
import data from "./bambu-store-data.json";

export const BAMBU_STORE_ORIGIN = "https://us.store.bambulab.com";
/** When the store pages behind the data file were read. */
export const BAMBU_STORE_CHECKED_ON: string = data.checkedOn;

export interface BambuStoreVariant {
  id: string;
  code: string | null;
  color: string | null;
  format: "spool" | "refill" | null;
  weightG: number | null;
}

export interface BambuStorePage {
  handle: string;
  url: string;
  name: string;
  variants: BambuStoreVariant[];
}

export const BAMBU_STORE_PAGES: readonly BambuStorePage[] = data.pages as BambuStorePage[];

const PAGE_BY_HANDLE = new Map(BAMBU_STORE_PAGES.map((p) => [p.handle, p]));

/**
 * BambuStudio line name -> store page handles (first = the line's own page). Checked 2026-12-12
 * against the store's sitemap and each page's variants (docs/how-it-works.md, "Bambu store links").
 */
export const BAMBU_STORE_LINES: Readonly<Record<string, readonly string[]>> = {
  ABS: ["abs-filament"],
  "ABS-GF": ["abs-gf"],
  ASA: ["asa-filament"],
  "ASA Aero": ["asa-aero"],
  "ASA-CF": ["asa-cf"],
  "PA6-CF": ["pa6-cf"],
  "PA6-GF": ["pa6-gf"],
  "PAHT-CF": ["paht-cf"],
  PC: ["pc-filament"],
  "PC FR": ["pc-fr"],
  "PET-CF": ["pet-cf"],
  "PETG Basic": ["petg-basic"],
  "PETG HF": ["petg-hf"],
  "PETG Matte": ["petg-matte"],
  "PETG Translucent": ["petg-translucent"],
  "PETG-CF": ["petg-cf"],
  "PLA Aero": ["pla-aero"],
  "PLA Basic": ["pla-basic-filament", "pla-basic-gradient"],
  "PLA Galaxy": ["pla-galaxy"],
  "PLA Glow": ["pla-glow"],
  "PLA Marble": ["pla-marble"],
  "PLA Matte": ["pla-matte"],
  "PLA Palette": ["pla-palette"],
  "PLA Metal": ["pla-metal"],
  "PLA Pure": ["pla-pure"],
  "PLA Silk": ["pla-silk-multi-color"],
  "PLA Silk+": ["pla-silk-upgrade"],
  "PLA Sparkle": ["pla-sparkle"],
  "PLA Tough+": ["pla-tough-upgrade"],
  "PLA Translucent": ["pla-translucent"],
  "PLA Wood": ["pla-wood"],
  "PLA-CF": ["pla-cf"],
  "PPA-CF": ["ppa-cf"],
  "PPS-CF": ["pps-cf"],
  PVA: ["pva"],
  "Support for ABS": ["support-for-abs"],
  "Support for PA/PET": ["support-for-pa-pet"],
  "Support for PLA": ["support-for-pla-new"],
  "Support for PLA/PETG": ["support-for-pla-petg"],
  "TPU 75A (2.85mm)": ["tpu-75a-2-85mm"],
  "TPU 85A": ["tpu-85a-tpu-90a"],
  "TPU 90A": ["tpu-85a-tpu-90a"],
  "TPU 95A HF": ["tpu-95a-hf"],
  "TPU for AMS": ["tpu-for-ams"],
};

/** BambuStudio lines left without a store link, and why (docs/how-it-works.md lists them too). */
export const BAMBU_STORE_UNMAPPED: Readonly<Record<string, string>> = {
  "PLA Tough": "Not on the US store (its sitemap lists PLA Tough+ only).",
  "PLA Lite": "Not on the US store's sitemap.",
  "PLA Dynamic": "Not on the US store's sitemap.",
  "TPU 95A": "Not on the US store (its sitemap lists TPU 95A HF only).",
};

/** Brand names that mean Bambu Lab here ("Bambu" on the owner's install, "Bambu Lab" in catalogs). */
export function isBambuBrandName(name: string | null | undefined): boolean {
  const k = (name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  return k === "bambu" || k === "bambulab";
}

/**
 * A line name for lookups: case and punctuation folded, "+" kept as "plus" (so "PLA Silk+" and
 * "PLA Silk" stay apart, and "PLA Silk Plus" finds "PLA Silk+"), "-" and spaces alike ("PLA-CF" ==
 * "PLA CF"), a leading "Bambu" / "Bambu Lab" dropped.
 */
export function storeLineKey(line: string | null | undefined): string {
  return (line ?? "")
    .toLowerCase()
    .replace(/\+/g, " plus ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/^bambu( lab)? /, "");
}

const LINE_BY_KEY = new Map(Object.entries(BAMBU_STORE_LINES).map(([line, handles]) => [storeLineKey(line), handles]));

/** Store pages a code appears on. */
const HANDLES_BY_CODE = new Map<string, string[]>();
for (const p of BAMBU_STORE_PAGES) {
  for (const v of p.variants) {
    if (!v.code) continue;
    const list = HANDLES_BY_CODE.get(v.code) ?? [];
    if (!list.includes(p.handle)) list.push(p.handle);
    HANDLES_BY_CODE.set(v.code, list);
  }
}

/** The store pages for a line, or null when the line isn't mapped. */
export function storePagesForLine(line: string | null | undefined): BambuStorePage[] | null {
  const handles = LINE_BY_KEY.get(storeLineKey(line));
  if (!handles) return null;
  return handles.map((h) => PAGE_BY_HANDLE.get(h)).filter((p): p is BambuStorePage => !!p);
}

function colorKey(s: string | null | undefined): string {
  return (s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

export interface StoreLinkProduct {
  line: string | null;
  bambuColorCode: string | null;
  colorName: string | null;
  format: "spool" | "refill" | "bulk";
  netWeightG: number;
}

export interface BambuStoreLink {
  url: string;
  handle: string;
  /** The store's variant id when the URL names the exact color, packaging and weight. */
  variantId: string | null;
}

function codeOf(p: StoreLinkProduct): string | null {
  return p.bambuColorCode && /^\d{5}$/.test(p.bambuColorCode) ? p.bambuColorCode : null;
}

/**
 * The link on one page for a color's variants: the variant with the product's packaging (or one
 * the store doesn't split by packaging: TPU 85A / 90A names no refill or spool) and net weight,
 * else the page itself.
 */
function linkOnPage(page: BambuStorePage, colors: readonly BambuStoreVariant[], p: StoreLinkProduct): BambuStoreLink {
  const exact = colors.find(
    (v) => (v.format === p.format || v.format === null) && v.weightG !== null && Math.abs(v.weightG - p.netWeightG) < 1,
  );
  return exact ? { url: `${page.url}?id=${exact.id}`, handle: page.handle, variantId: exact.id } : { url: page.url, handle: page.handle, variantId: null };
}

/**
 * The US store link for a Bambu product, or null when no page is known to sell it.
 * - With a 5-digit code: the line's page that lists the code, else the one page anywhere that does
 *   (the code is more specific than a typed line). A code no page lists gets nothing: the store
 *   doesn't sell that color (PLA Silk's single colors, the PETG Matte colors missing from the US
 *   store), and the line's page would show the wrong color.
 * - Without a code: the line's page listing the exact color name. An unknown name gets nothing
 *   either (the owner's own spelling, or a color the store doesn't sell): the page would show another
 *   color; someone can paste the link.
 * The URL names the exact variant (`?id=`) when the packaging and net weight match one.
 */
export function bambuStoreLinkFor(p: StoreLinkProduct): BambuStoreLink | null {
  const linePages = storePagesForLine(p.line) ?? [];
  const code = codeOf(p);
  if (code) {
    for (const page of linePages) {
      const colors = page.variants.filter((v) => v.code === code);
      if (colors.length) return linkOnPage(page, colors, p);
    }
    const handles = HANDLES_BY_CODE.get(code);
    if (!handles || handles.length !== 1) return null;
    const page = PAGE_BY_HANDLE.get(handles[0])!;
    return linkOnPage(page, page.variants.filter((v) => v.code === code), p);
  }
  const name = colorKey(p.colorName);
  if (!name) return null;
  for (const page of linePages) {
    const colors = page.variants.filter((v) => colorKey(v.color) === name);
    if (colors.length) return linkOnPage(page, colors, p);
  }
  return null;
}
