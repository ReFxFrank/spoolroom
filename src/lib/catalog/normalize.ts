/**
 * Pure helpers shared by the catalog store, queries and materialize (no DB, client-safe).
 */
import { foldText } from "@/lib/inventory/product-search";
import { CATALOG_SOURCE_TO_DATA_SOURCE, CATALOG_SOURCES, type CatalogFormat, type CatalogSource } from "./types";

/** brand_key: lowercased, trimmed, inner whitespace collapsed. "Bambu Lab" == " bambu  lab ". */
export function brandKey(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

/** The canonical Bambu brand key (catalog rows and the owner's brand both match on it). */
export const BAMBU_BRAND_KEY = "bambu lab";
export const BAMBU_BRAND_NAME = "Bambu Lab";

/** Uppercase "#RRGGBB" / "#RRGGBBAA", or null for anything else. */
export function normalizeHex(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const t = value.trim().replace(/^#/, "").toUpperCase();
  return /^[0-9A-F]{6}([0-9A-F]{2})?$/.test(t) ? `#${t}` : null;
}

/** "#RRGGBB" without any alpha, for products.store_hex. */
export function rgbOnly(hex: string | null): string | null {
  return hex ? hex.slice(0, 7) : null;
}

/**
 * The hex a swatch can show: "#RRGGBB" or "#RRGGBBAA", but null for a fully transparent value
 * ("#RRGGBB00", e.g. Bambu's "#00000000" for clear filaments). Drawing that as solid black would
 * mislead, so it shows as "No hex" instead; the raw value stays in the catalog row's hexes.
 */
export function swatchableHex(hex: string | null | undefined): string | null {
  if (!hex) return null;
  return /^#[0-9A-Fa-f]{6}00$/.test(hex) ? null : hex;
}

/**
 * products.color_hexes from catalog hexes: "#RRGGBB" only (the product form and the swatches work
 * in RGB; translucency stays on the catalog row), fully transparent values dropped, duplicates
 * dropped, and empty for a single color (store_hex carries it, the same shape the product form
 * saves).
 */
export function productColorHexes(hexes: readonly string[] | null | undefined): string[] {
  const out: string[] = [];
  for (const h of hexes ?? []) {
    const rgb = rgbOnly(swatchableHex(h));
    if (rgb && !out.includes(rgb.toUpperCase())) out.push(rgb.toUpperCase());
  }
  return out.length > 1 ? out.slice(0, 16) : [];
}

/** Search tokens: accent-folded, lowercased, split on whitespace/commas, leading "#" dropped. */
export function searchTokens(query: string): string[] {
  return foldText(query)
    .split(/[\s,]+/)
    .map((t) => t.trim().replace(/^#/, ""))
    .filter(Boolean);
}

/** Normalized color/line text for equality matching ("Jade-White" == "jade white"). */
export function looseKey(s: string | null | undefined): string {
  return s ? foldText(s).replace(/[^a-z0-9]+/g, " ").trim() : "";
}

export interface SearchTextFields {
  brandName: string;
  line: string | null;
  material: string;
  colorName: string;
  makerCode: string | null;
  bambuFilamentId: string | null;
  hexes: readonly string[];
}

/** catalog_items.search_text: brand, line, material, color, maker code, filament id, hexes (no "#"). */
export function buildCatalogSearchText(f: SearchTextFields): string {
  const parts = [f.brandName, f.line ?? "", f.material, f.colorName, f.makerCode ?? "", f.bambuFilamentId ?? ""];
  for (const h of f.hexes) parts.push(h.replace(/^#/, ""));
  return foldText(parts.filter(Boolean).join(" ")).replace(/\s+/g, " ").trim();
}

/** products.source_ref for a materialized catalog row: "<catalog source_ref>|<format>|<net grams>". */
export function productSourceRef(catalogSourceRef: string, format: CatalogFormat | "bulk", netWeightG: number): string {
  return `${catalogSourceRef}|${format}|${Math.round(netWeightG)}`;
}

/** The catalog source_ref a product source_ref was built from (strips "|format|grams"), or null. */
export function catalogRefOfProductSourceRef(sourceRef: string): string | null {
  const m = /^(.+)\|(spool|refill|bulk)\|\d+$/.exec(sourceRef);
  return m ? m[1] : null;
}

const DATA_SOURCE_TO_CATALOG = new Map<string, CatalogSource>(
  CATALOG_SOURCES.map((s) => [CATALOG_SOURCE_TO_DATA_SOURCE[s], s]),
);

/** Catalog source behind a products.data_source value, or null for manual / other sources. */
export function catalogSourceOfDataSource(dataSource: string): CatalogSource | null {
  return DATA_SOURCE_TO_CATALOG.get(dataSource) ?? null;
}

/** Trust order index (earlier source wins). */
export function sourceRank(source: CatalogSource): number {
  return CATALOG_SOURCES.indexOf(source);
}

/** A Bambu 5-digit color code (only ever written to Bambu products). */
export function isBambuColorCode(code: string | null | undefined): code is string {
  return typeof code === "string" && /^\d{5}$/.test(code);
}
