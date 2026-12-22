/**
 * Pure logic for the cascade catalog picker and the catalog-aware product typeahead: the step
 * reducer, the debounced-search state, filtering, paging and labels. No React, no DB: safe on the
 * client and easy to test (catalog-picker-logic.test.ts).
 */

import { parseGramsText } from "@/lib/format";
import { buildProductSearchText, foldText, matchProducts, productLabel, type ProductPickerItem } from "@/lib/inventory/product-search";
import type {
  CatalogAvailability,
  CatalogBrandOption,
  CatalogFormat,
  CatalogLineOption,
  CatalogPick,
  CatalogSelection,
  CatalogSource,
} from "@/lib/catalog/types";

export type CatalogColorPick = Extract<CatalogPick, { kind: "catalog" }>;
export type ProductColorPick = Extract<CatalogPick, { kind: "product" }>;

// ---------------------------------------------------------------------------
// Steps: brand -> line/material -> color (-> spool/refill confirm)
// ---------------------------------------------------------------------------

export type BrowseStep =
  | { step: "brand" }
  | { step: "line"; brandName: string }
  | { step: "color"; brandName: string; line: string | null; material: string };

export interface ConfirmState {
  pick: CatalogColorPick;
  format: CatalogFormat;
  /** Net weight as typed (grams). */
  weight: string;
}

export interface PickerState {
  browse: BrowseStep;
  /** A catalog color waiting for Spool/Refill + weight before it is handed back. */
  confirm: ConfirmState | null;
}

export type PickerAction =
  | { type: "brand"; brandName: string }
  | { type: "line"; line: string | null; material: string }
  | { type: "confirm"; pick: CatalogColorPick }
  | { type: "format"; format: CatalogFormat }
  | { type: "weight"; weight: string }
  | { type: "back" }
  | { type: "crumb"; level: "brand" | "line" }
  | { type: "reset"; brandName?: string | null };

export function initPickerState(initialBrandName?: string | null): PickerState {
  const brandName = initialBrandName?.trim();
  return { browse: brandName ? { step: "line", brandName } : { step: "brand" }, confirm: null };
}

/** Default net weight text for a catalog color: the source's default, else 1000 g. */
export function defaultWeightText(pick: Pick<CatalogColorPick, "defaultNetWeightG">): string {
  const g = pick.defaultNetWeightG;
  return g && Number.isFinite(g) && g > 0 ? String(Math.round(g * 10) / 10) : "1000";
}

export function pickerReducer(state: PickerState, action: PickerAction): PickerState {
  switch (action.type) {
    case "brand":
      return { browse: { step: "line", brandName: action.brandName }, confirm: null };
    case "line":
      if (state.browse.step === "brand") return state;
      return {
        browse: { step: "color", brandName: state.browse.brandName, line: action.line, material: action.material },
        confirm: null,
      };
    case "confirm":
      return { ...state, confirm: { pick: action.pick, format: "spool", weight: defaultWeightText(action.pick) } };
    case "format":
      return state.confirm ? { ...state, confirm: { ...state.confirm, format: action.format } } : state;
    case "weight":
      return state.confirm ? { ...state, confirm: { ...state.confirm, weight: action.weight } } : state;
    case "back": {
      if (state.confirm) return { ...state, confirm: null };
      const b = state.browse;
      if (b.step === "color") return { browse: { step: "line", brandName: b.brandName }, confirm: null };
      if (b.step === "line") return { browse: { step: "brand" }, confirm: null };
      return state;
    }
    case "crumb": {
      const b = state.browse;
      if (action.level === "brand") return { browse: { step: "brand" }, confirm: null };
      if (b.step === "color") return { browse: { step: "line", brandName: b.brandName }, confirm: null };
      return { ...state, confirm: null };
    }
    case "reset":
      return initPickerState(action.brandName);
  }
}

/** Stable key of the current step (focus moves to the heading when it changes). */
export function stepKey(state: PickerState): string {
  if (state.confirm) return `confirm:${state.confirm.pick.catalogItemId}`;
  const b = state.browse;
  if (b.step === "brand") return "brand";
  if (b.step === "line") return `line:${b.brandName}`;
  return `color:${b.brandName}\u0000${b.line ?? ""}\u0000${b.material}`;
}

export interface Crumb {
  level: "brand" | "line" | "color";
  label: string;
  /** False for the step being shown. */
  clickable: boolean;
}

export function breadcrumbs(browse: BrowseStep): Crumb[] {
  const out: Crumb[] = [{ level: "brand", label: "Brands", clickable: browse.step !== "brand" }];
  if (browse.step === "line" || browse.step === "color") {
    out.push({ level: "line", label: browse.brandName, clickable: browse.step === "color" });
  }
  if (browse.step === "color") out.push({ level: "color", label: lineLabel(browse.line, browse.material), clickable: false });
  return out;
}

/** What "Not listed? Enter it yourself" prefills from where the owner is in the cascade. */
export function manualPrefill(browse: BrowseStep): { brandName: string | null; line: string | null; material: string | null } {
  if (browse.step === "brand") return { brandName: null, line: null, material: null };
  if (browse.step === "line") return { brandName: browse.brandName, line: null, material: null };
  return { brandName: browse.brandName, line: browse.line, material: browse.material };
}

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------

export const MAX_NET_WEIGHT_G = 100_000;

/** Typed net weight in grams, or null when blank or invalid (0 or over 100 kg). */
export function parseNetWeight(text: string): number | null {
  const g = parseGramsText(text);
  if (g === null || !(g > 0) || g > MAX_NET_WEIGHT_G) return null;
  return Math.round(g * 10) / 10;
}

export function weightError(text: string): string | null {
  if (!text.trim()) return "Enter the net weight in grams, like 1000.";
  return parseNetWeight(text) === null ? "Enter a weight in grams between 1 and 100000." : null;
}

export function productSelection(pick: ProductColorPick): CatalogSelection {
  return { kind: "product", productId: pick.productId };
}

/** Selection for a catalog color. Without a confirm (formatPrompt off) it's a spool of the default weight. */
export function catalogSelection(pick: CatalogColorPick, confirm?: Pick<ConfirmState, "format" | "weight"> | null): CatalogSelection {
  if (!confirm) return { kind: "catalog", catalogItemId: pick.catalogItemId, format: "spool", netWeightG: pick.defaultNetWeightG ?? null };
  return { kind: "catalog", catalogItemId: pick.catalogItemId, format: confirm.format, netWeightG: parseNetWeight(confirm.weight) };
}

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

/** "PLA Basic", "PolyTerra · PLA", or the material alone when there is no line. */
export function lineLabel(line: string | null | undefined, material: string): string {
  const l = line?.trim();
  if (!l) return material;
  if (!material.trim() || foldText(l).includes(foldText(material.trim()))) return l;
  return `${l} · ${material}`;
}

export function pickTitle(pick: Pick<CatalogPick, "brandName" | "line" | "material">): string {
  return `${pick.brandName} ${lineLabel(pick.line, pick.material)}`;
}

export function pickKey(pick: CatalogPick): string {
  return pick.kind === "product" ? `p${pick.productId}` : `c${pick.catalogItemId}`;
}

/** Diameter tag for colors that aren't the usual 1.75 mm ("2.85 mm"), else null. */
export function diameterTag(pick: CatalogPick): string | null {
  if (pick.kind !== "catalog") return null;
  const d = pick.diameterMm;
  if (!d || !Number.isFinite(d) || Math.abs(d - 1.75) < 0.001) return null;
  return `${Math.round(d * 100) / 100} mm`;
}

export const SOURCE_SHORT: Readonly<Record<CatalogSource, string>> = {
  bambustudio: "Bambu Lab",
  ofd: "Open Filament DB",
  spoolmandb: "SpoolmanDB",
};

/** Provenance line shown before a catalog color is used. */
export function sourceNote(source: CatalogSource): string {
  switch (source) {
    case "bambustudio":
      return "From Bambu Lab's color table. The hex is the store color, not the AMS reading.";
    case "ofd":
      return "From the Open Filament Database. Check it matches your spool.";
    case "spoolmandb":
      return "Community data from SpoolmanDB. The color may be approximate, so check it matches your spool.";
  }
}

export function brandCountText(b: Pick<CatalogBrandOption, "catalogCount" | "productCount">): string {
  const parts: string[] = [];
  if (b.productCount > 0) parts.push(`${b.productCount} yours`);
  if (b.catalogCount > 0) parts.push(`${b.catalogCount.toLocaleString("en-US")} in catalog`);
  return parts.join(" · ") || "No colors yet";
}

export function lineCountText(l: Pick<CatalogLineOption, "catalogCount" | "productCount">): string {
  return brandCountText(l);
}

// ---------------------------------------------------------------------------
// Filtering and paging
// ---------------------------------------------------------------------------

function squash(s: string): string {
  return foldText(s).replace(/[^a-z0-9]+/g, "");
}

/** Brands whose name contains the query (spaces and punctuation ignored); name starts first. */
export function filterBrands<T extends Pick<CatalogBrandOption, "name">>(brands: readonly T[], query: string): T[] {
  const q = squash(query);
  if (!q) return [...brands];
  const starts: T[] = [];
  const contains: T[] = [];
  for (const b of brands) {
    const name = squash(b.name);
    if (name.startsWith(q)) starts.push(b);
    else if (name.includes(q)) contains.push(b);
  }
  return [...starts, ...contains];
}

/** The owner's brands (a brand row or products) first, then the catalog-only brands. */
export function splitBrands<T extends Pick<CatalogBrandOption, "brandId" | "productCount">>(
  brands: readonly T[],
): { mine: T[]; others: T[] } {
  const mine: T[] = [];
  const others: T[] = [];
  for (const b of brands) (b.brandId !== null || b.productCount > 0 ? mine : others).push(b);
  return { mine, others };
}

/** True when at least one catalog color has been imported (else the "still downloading" note shows). */
export function catalogHasData(brands: readonly Pick<CatalogBrandOption, "catalogCount">[]): boolean {
  return brands.some((b) => b.catalogCount > 0);
}

/** What the swatch of a pick shows: every hex of a multi-color / gradient color, else the one hex. */
export function pickHexes(pick: Pick<CatalogPick, "hex" | "hexes">): string | readonly string[] | null {
  return pick.hexes && pick.hexes.length > 1 ? pick.hexes : pick.hex;
}

/**
 * Why the picker has no catalog colors: still downloading, the last download failed, or the
 * automatic download is turned off. Null availability (not loaded yet) reads as downloading.
 */
export function availabilityNote(a: CatalogAvailability | null): string {
  if (a?.hasData) return "This brand has no lines in the catalog yet. Enter it yourself.";
  if (a?.refreshing || !a) return "Catalogs are still downloading. You can enter it yourself.";
  if (a.lastError) return "Catalogs couldn't be downloaded. Check Settings › Catalogs, or enter it yourself.";
  if (a.autoDisabled) return "Catalogs aren't downloaded yet. Use Update now in Settings › Catalogs, or enter it yourself.";
  return "Catalogs are still downloading. You can enter it yourself.";
}

/**
 * Search tokens: accent-folded, lowercased, split on spaces and commas; a leading "#" is dropped
 * so "#1F79E5" matches the stored hex.
 */
export function queryTokens(query: string): string[] {
  return foldText(query)
    .split(/[\s,]+/)
    .map((t) => t.replace(/^#/, "").trim())
    .filter(Boolean);
}

function pickHaystack(pick: CatalogPick): string {
  return foldText(
    [pick.brandName, pick.line ?? "", pick.material, pick.colorName, pick.makerCode ?? "", pick.hex?.replace(/^#/, "") ?? ""].join(
      " ",
    ),
  );
}

/** Colors where every token appears (name, line, material, maker code or hex). */
export function filterPicks<T extends CatalogPick>(picks: readonly T[], query: string): T[] {
  const tokens = queryTokens(query);
  if (!tokens.length) return [...picks];
  return picks.filter((p) => {
    const hay = pickHaystack(p);
    return tokens.every((t) => hay.includes(t));
  });
}

/** Colors rendered per page in a long color list ("Show more" adds the next page). */
export const COLOR_PAGE_SIZE = 60;
/** Brands rendered before "Show all brands". */
export const BRAND_PAGE_SIZE = 40;
/** A color list longer than this gets its own filter box. */
export const COLOR_FILTER_THRESHOLD = 24;

export function pageOf<T>(list: readonly T[], shown: number): { visible: T[]; remaining: number } {
  const n = Math.max(0, Math.min(list.length, shown));
  return { visible: list.slice(0, n), remaining: list.length - n };
}

// ---------------------------------------------------------------------------
// Debounced search
// ---------------------------------------------------------------------------

export const SEARCH_DEBOUNCE_MS = 150;

/** A 5-digit maker code or a full hex is searched at once; free text waits for typing to pause. */
export function searchDelay(query: string): number {
  const q = query.trim();
  if (!q) return 0;
  if (/^\d{5}$/.test(q) || /^#?[0-9a-f]{6}$/i.test(q)) return 0;
  return SEARCH_DEBOUNCE_MS;
}

export interface SearchState {
  query: string;
  /** Sequence number of the newest request; older responses are dropped. */
  latest: number;
  results: CatalogPick[];
  /** Trimmed query the results belong to, or null. */
  resultsFor: string | null;
  failed: boolean;
}

export type SearchAction =
  | { type: "input"; query: string }
  | { type: "start"; seq: number }
  | { type: "done"; seq: number; query: string; results: CatalogPick[] }
  | { type: "fail"; seq: number };

export function initSearchState(query = ""): SearchState {
  return { query, latest: 0, results: [], resultsFor: null, failed: false };
}

export function searchReducer(state: SearchState, action: SearchAction): SearchState {
  switch (action.type) {
    case "input":
      if (!action.query.trim()) return { ...state, query: action.query, results: [], resultsFor: null, failed: false };
      return { ...state, query: action.query };
    case "start":
      return { ...state, latest: Math.max(state.latest, action.seq), failed: false };
    case "done":
      if (action.seq !== state.latest || !state.query.trim()) return state;
      return { ...state, results: action.results, resultsFor: action.query, failed: false };
    case "fail":
      if (action.seq !== state.latest) return state;
      return { ...state, failed: true };
  }
}

/** Search view status derived from the state: idle (no query), searching, or ready. */
export function searchStatus(state: SearchState): "idle" | "searching" | "failed" | "ready" {
  const q = state.query.trim();
  if (!q) return "idle";
  if (state.failed) return "failed";
  return state.resultsFor === q ? "ready" : "searching";
}

/** Brands to offer above the color results ("polyterra" also lists the Polymaker brand). */
export function brandMatches<T extends Pick<CatalogBrandOption, "name">>(brands: readonly T[], query: string, limit = 4): T[] {
  const q = squash(query);
  if (q.length < 2) return [];
  return filterBrands(brands, query).slice(0, limit);
}

// ---------------------------------------------------------------------------
// Product typeahead with catalog results
// ---------------------------------------------------------------------------

export type TypeaheadEntry =
  | { kind: "product"; key: string; item: ProductPickerItem }
  | { kind: "catalog"; key: string; pick: CatalogColorPick };

export const TYPEAHEAD_PRODUCT_LIMIT = 40;
export const TYPEAHEAD_CATALOG_LIMIT = 10;

export function productEntry(item: ProductPickerItem): TypeaheadEntry {
  return { kind: "product", key: String(item.id), item };
}

export function catalogEntry(pick: CatalogColorPick): TypeaheadEntry {
  return { kind: "catalog", key: `catalog-${pick.catalogItemId}`, pick };
}

/** The owner's products plus any locally added ones (server list wins on the same id). */
export function mergeProductItems(server: readonly ProductPickerItem[], extra: readonly ProductPickerItem[]): ProductPickerItem[] {
  const ids = new Set(server.map((i) => i.id));
  return [...server, ...extra.filter((i) => !ids.has(i.id))];
}

/** Entries for the combobox: products first, then catalog colors from the server search. */
export function typeaheadEntries(products: readonly ProductPickerItem[], catalog: readonly CatalogPick[]): TypeaheadEntry[] {
  const out = products.map(productEntry);
  for (const p of catalog) if (p.kind === "catalog") out.push(catalogEntry(p));
  return out;
}

/**
 * Typeahead filter: products ranked by matchProducts; catalog colors only while there is a query
 * and every token matches (so stale server results for an older query drop out at once).
 */
export function filterTypeahead(entries: readonly TypeaheadEntry[], query: string): TypeaheadEntry[] {
  const products = entries.filter((e): e is Extract<TypeaheadEntry, { kind: "product" }> => e.kind === "product");
  const byItem = new Map(products.map((e) => [e.item, e]));
  if (!query.trim()) return products;
  const matched = matchProducts(
    products.map((e) => e.item),
    query,
    TYPEAHEAD_PRODUCT_LIMIT,
  ).map((it) => byItem.get(it)!);
  const catalog = entries.filter((e): e is Extract<TypeaheadEntry, { kind: "catalog" }> => e.kind === "catalog");
  const kept = filterPicks(
    catalog.map((e) => e.pick),
    query,
  );
  const keptSet = new Set(kept);
  return [...matched, ...catalog.filter((e) => keptSet.has(e.pick)).slice(0, TYPEAHEAD_CATALOG_LIMIT)];
}

/** RGB part of a hex ("#RRGGBBAA" -> "#RRGGBB"), uppercase, or null. */
export function rgbHex(hex: string | null | undefined): string | null {
  const m = /^#?([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(hex?.trim() ?? "");
  return m ? `#${m[1].toUpperCase()}` : null;
}

/**
 * Picker item for a product just materialized from a catalog color, so it can be selected before
 * the server list refreshes. The server's own item replaces it once it arrives.
 */
export function pickerItemFromCatalog(
  productId: number,
  pick: CatalogColorPick,
  netWeightG: number | null,
): ProductPickerItem {
  const storeHex = rgbHex(pick.hex);
  const bambuColorCode = pick.makerCode && /^\d{5}$/.test(pick.makerCode) ? pick.makerCode : null;
  const grams = netWeightG ?? pick.defaultNetWeightG ?? 1000;
  return {
    id: productId,
    label: productLabel(pick),
    brandName: pick.brandName,
    line: pick.line,
    material: pick.material,
    colorName: pick.colorName,
    storeHex,
    colorHexes: storeHex ? [storeHex] : [],
    bambuColorCode,
    netWeightG: grams,
    searchText: buildProductSearchText({ ...pick, bambuColorCode, storeHex, netWeightG: grams }),
  };
}

/** URL of the quick product form prefilled from the cascade ("Not listed? Enter it yourself"). */
export function manualProductHref(
  prefill: { brandName: string | null; line: string | null; material: string | null },
  returnTo?: string | null,
): string {
  const params = new URLSearchParams();
  if (prefill.brandName) params.set("brandName", prefill.brandName);
  if (prefill.line) params.set("line", prefill.line);
  if (prefill.material) params.set("material", prefill.material);
  if (returnTo) params.set("returnTo", returnTo);
  const qs = params.toString();
  return qs ? `/catalog/new?${qs}` : "/catalog/new";
}
