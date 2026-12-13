/**
 * Client-side product typeahead. Pure (client-safe): the server sends ProductPickerItem[] once
 * (productPickerItems in products.ts) and the picker filters locally on every keystroke.
 *
 * Matching: the query is split into tokens; every token must appear in the item's search text
 * (brand, line, material, modifiers, color name, Bambu color code / filament ID, net weight).
 * "pla basic jade" matches Bambu PLA Basic Jade White; "10400" matches by color code.
 */

export interface ProductPickerItem {
  id: number;
  /** "Bambu Lab PLA Basic Jade White" (brand, then line or material, then color). */
  label: string;
  brandName: string;
  line: string | null;
  material: string;
  colorName: string;
  storeHex: string | null;
  colorHexes: string[];
  bambuColorCode: string | null;
  netWeightG: number;
  /** Lowercased, accent-folded haystack; build with buildProductSearchText. */
  searchText: string;
}

/**
 * Hexes to paint for a product: every color for multi-color filaments, else the store hex.
 * Lives here (not in the "use client" product picker) so Server Components can call it too.
 */
export function pickerSwatchHex(item: {
  storeHex: string | null;
  colorHexes: readonly string[] | null;
}): string | readonly string[] | null {
  const hexes = item.colorHexes ?? [];
  if (hexes.length > 1) return hexes;
  return item.storeHex ?? hexes[0] ?? null;
}

/** Common base materials for suggestions (datalist). Free text is always allowed. */
export const MATERIAL_SUGGESTIONS = ["PLA", "PETG", "ABS", "ASA", "TPU", "PA", "PC", "PVA", "HIPS", "PET"] as const;

export function foldText(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
}

export interface ProductSearchFields {
  brandName: string;
  line?: string | null;
  material: string;
  modifiers?: readonly string[] | null;
  colorName: string;
  bambuColorCode?: string | null;
  bambuFilamentId?: string | null;
  storeHex?: string | null;
  netWeightG?: number | null;
  format?: string | null;
}

export function productLabel(p: { brandName: string; line?: string | null; material: string; colorName: string }): string {
  const middle = p.line && p.line.trim() ? p.line.trim() : p.material;
  return `${p.brandName} ${middle} ${p.colorName}`.replace(/\s+/g, " ").trim();
}

export function buildProductSearchText(p: ProductSearchFields): string {
  const parts: string[] = [p.brandName, p.line ?? "", p.material, ...(p.modifiers ?? []), p.colorName];
  if (p.bambuColorCode) parts.push(p.bambuColorCode);
  if (p.bambuFilamentId) parts.push(p.bambuFilamentId);
  if (p.storeHex) parts.push(p.storeHex.replace(/^#/, ""));
  if (p.format) parts.push(p.format);
  if (p.netWeightG && Number.isFinite(p.netWeightG)) {
    const g = Math.round(p.netWeightG);
    parts.push(`${g}g`);
    if (g % 250 === 0) parts.push(`${g / 1000}kg`);
  }
  return foldText(parts.filter(Boolean).join(" ")).replace(/\s+/g, " ").trim();
}

function tokenize(query: string): string[] {
  return foldText(query)
    .split(/[\s,]+/)
    .map((t) => t.trim())
    .filter(Boolean);
}

/**
 * Filters and ranks items for a query. Empty query returns the items unchanged (up to `limit`).
 * Ranking: exact 5-digit color code first, then the number of tokens that start a word, then
 * shorter labels (so "PLA Basic Black" beats "PLA Basic Black Walnut" for "pla basic black").
 */
export function matchProducts<T extends Pick<ProductPickerItem, "label" | "searchText" | "bambuColorCode">>(
  items: readonly T[],
  query: string,
  limit = Infinity,
): T[] {
  const tokens = tokenize(query);
  if (tokens.length === 0) return items.slice(0, limit);

  const scored: { item: T; score: number; index: number }[] = [];
  items.forEach((item, index) => {
    const hay = item.searchText;
    let score = 0;
    for (const token of tokens) {
      const at = hay.indexOf(token);
      if (at === -1) return;
      // Word-start match scores higher than a mid-word match.
      const wordStart = at === 0 || hay[at - 1] === " " || new RegExp(`(^| )${escapeRegExp(token)}`).test(hay);
      score += wordStart ? 10 : 1;
      if (/^\d{5}$/.test(token) && item.bambuColorCode === token) score += 1000;
    }
    scored.push({ item, score, index });
  });
  scored.sort((a, b) => b.score - a.score || a.item.label.length - b.item.label.length || a.index - b.index);
  return scored.slice(0, limit).map((s) => s.item);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
