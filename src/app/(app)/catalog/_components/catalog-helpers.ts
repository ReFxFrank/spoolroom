/**
 * Pure helpers for the catalog screens (products and brands). No server-only imports, so the
 * client forms and the Server Actions share them, and they are unit tested in
 * catalog-helpers.test.ts.
 */
import { PRODUCT_FORMATS, type DataSource, type Product, type ProductFormat } from "@/db/schema/inventory";
import { MATERIAL_SUGGESTIONS } from "@/lib/inventory/product-search";

// ---------------------------------------------------------------------------
// Constants for the forms
// ---------------------------------------------------------------------------

/** Quick-pick materials on the product form. Free text is always allowed. */
export const COMMON_MATERIALS = ["PLA", "PETG", "ABS", "ASA", "TPU", "PA", "PC", "PLA-CF", "PETG-CF"] as const;

/** Quick-pick net weights (grams) on the product form. */
export const NET_WEIGHT_CHIPS = [
  { value: "250", label: "250 g" },
  { value: "500", label: "500 g" },
  { value: "750", label: "750 g" },
  { value: "1000", label: "1 kg" },
  { value: "3000", label: "3 kg" },
] as const;

/** Suggested modifier tags (UI suggestions only, not catalog data). */
export const MODIFIER_SUGGESTIONS = ["matte", "silk", "translucent", "glow", "marble", "sparkle", "metal", "wood", "cf", "hf"] as const;

export const DIAMETER_OPTIONS = [
  { value: "1.75", label: "1.75 mm" },
  { value: "2.85", label: "2.85 mm" },
] as const;

export const FORMAT_LABEL: Readonly<Record<ProductFormat, string>> = {
  spool: "Spool",
  refill: "Refill",
  bulk: "Bulk",
};

export const DATA_SOURCE_LABEL: Readonly<Record<DataSource, string>> = {
  manual: "Added by hand",
  bambu_seed: "Bambu Lab catalog",
  open_filament_db: "Open Filament Database",
  spoolmandb: "SpoolmanDB",
  label_photo: "Label photo",
  order_import: "Order import",
};

/** Short source badge for imported products in lists; null for products added by hand. */
export const DATA_SOURCE_BADGE: Readonly<Record<DataSource, string | null>> = {
  manual: null,
  bambu_seed: "Bambu catalog",
  open_filament_db: "Open Filament DB",
  spoolmandb: "SpoolmanDB",
  label_photo: "Label photo",
  order_import: "Order import",
};

/** Every field under "More details". Used to open the disclosure when one has a value or an error. */
export const DETAIL_FIELDS = [
  "line",
  "modifiers",
  "extraHexes",
  "bambuColorCode",
  "bambuFilamentId",
  "diameterMm",
  "format",
  "emptySpoolWeightG",
  "density",
  "nozzleTempMinC",
  "nozzleTempMaxC",
  "bedTempMinC",
  "bedTempMaxC",
  "storeUrl",
  "defaultPriceCents",
  "notes",
] as const;

/** Materials for the suggestion list: the ones in use first, then common ones, no duplicates. */
export function materialOptions(inUse: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of [...inUse, ...COMMON_MATERIALS, ...MATERIAL_SUGGESTIONS]) {
    const key = m.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(m.trim());
  }
  return out;
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

/** A positive integer id from a form value or URL param, else null. */
export function parsePositiveId(value: unknown): number | null {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw === "number") return Number.isSafeInteger(raw) && raw > 0 ? raw : null;
  if (typeof raw !== "string" || !/^\d{1,12}$/.test(raw.trim())) return null;
  const n = Number(raw.trim());
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** First value of a search param, trimmed; undefined when blank. */
export function firstParam(value: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  const t = raw?.trim();
  return t ? t : undefined;
}

/** Splits "#AABBCC, ddeeff  #112233" into its parts (uppercased, # added). Does not validate. */
export function splitHexList(text: string | null | undefined): string[] {
  if (!text) return [];
  return text
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => (s.startsWith("#") ? s : `#${s}`).toUpperCase());
}

/** Splits comma text into unique, trimmed tags (case-insensitive dedupe, first spelling kept). */
export function splitTags(text: string | null | undefined): string[] {
  if (!text) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of text.split(",")) {
    const t = part.trim();
    if (!t || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push(t);
  }
  return out;
}

/** Adds the tag when missing, removes it when present (case-insensitive). Returns comma text. */
export function toggleTag(text: string, tag: string): string {
  const tags = splitTags(text);
  const at = tags.findIndex((t) => t.toLowerCase() === tag.toLowerCase());
  if (at >= 0) tags.splice(at, 1);
  else tags.push(tag);
  return tags.join(", ");
}

export function hasTag(text: string, tag: string): boolean {
  return splitTags(text).some((t) => t.toLowerCase() === tag.toLowerCase());
}

// ---------------------------------------------------------------------------
// Product form <-> service input
// ---------------------------------------------------------------------------

export interface NewProductPrefill {
  brandId?: number | null;
  brandName?: string | null;
  line?: string | null;
  material?: string | null;
  /** The rest comes from a label photo's "Enter it yourself" (what the owner confirmed in the review). */
  colorName?: string | null;
  /** Only a "#RRGGBB" (printed on the label); anything else is dropped. */
  storeHex?: string | null;
  netWeightG?: string | number | null;
  diameterMm?: string | number | null;
  format?: string | null;
  /** Bambu 5-digit color code. */
  bambuColorCode?: string | null;
}

function prefillNumber(v: string | number | null | undefined): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).trim().replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

/**
 * Form defaults for a new product. Only brand, material, color name and net weight matter. Every
 * prefill is checked with the form's own rules (uppercase #RRGGBB, a plausible weight, 1.75 or
 * 2.85 mm, a known format, a 5-digit Bambu code); anything else falls back to the usual default,
 * so a hand-edited URL can't put junk in the form.
 */
export function newProductFormValues(opts: NewProductPrefill = {}): Record<string, string> {
  const hexRaw = opts.storeHex?.trim() ?? "";
  const hex = /^#?[0-9A-Fa-f]{6}$/.test(hexRaw) ? `#${hexRaw.replace(/^#/, "").toUpperCase()}` : "";
  const weight = prefillNumber(opts.netWeightG);
  const diameter = prefillNumber(opts.diameterMm);
  const format = opts.format && (PRODUCT_FORMATS as readonly string[]).includes(opts.format) ? opts.format : "spool";
  const code = opts.bambuColorCode?.trim() ?? "";
  return {
    brandId: opts.brandId ? String(opts.brandId) : "",
    // A typed (new) brand only counts when no existing brand was matched.
    brandName: opts.brandId ? "" : (opts.brandName?.trim().slice(0, 120) ?? ""),
    ...(opts.line?.trim() ? { line: opts.line.trim().slice(0, 120) } : {}),
    material: opts.material?.trim().slice(0, 60) ?? "",
    colorName: opts.colorName?.trim().replace(/\s+/g, " ").slice(0, 120) ?? "",
    storeHex: hex,
    netWeightG: weight !== null && weight >= 50 && weight <= 50_000 ? String(Math.round(weight * 100) / 100) : "1000",
    diameterMm: diameter === 2.85 ? "2.85" : "1.75",
    format,
    ...(/^\d{5}$/.test(code) ? { bambuColorCode: code } : {}),
  };
}

function num(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "";
  return String(Math.round(n * 1000) / 1000);
}

function centsToInput(cents: number | null | undefined): string {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) return "";
  return (cents / 100).toFixed(2);
}

/**
 * Extra colors of a multi-color product: every hex except the swatch hex in first place. Compared
 * and returned as "#RRGGBB" (the form's hex fields take no alpha), so a stored "#RRGGBBAA" never
 * blocks saving the form; fully transparent values ("#RRGGBB00") and repeats are dropped.
 */
export function extraHexesOf(storeHex: string | null, colorHexes: readonly string[]): string[] {
  const rgb = (h: string) => h.slice(0, 7).toUpperCase();
  const list: string[] = [];
  for (const h of colorHexes) {
    if (/^#[0-9A-Fa-f]{6}00$/.test(h)) continue;
    if (!list.includes(rgb(h))) list.push(rgb(h));
  }
  const store = storeHex ? rgb(storeHex) : null;
  if (store && list[0] === store) list.shift();
  else if (store) return list.filter((h) => h !== store);
  return list;
}

/** A stored product as form strings (the edit form's starting values). */
export function productToFormValues(p: Product): Record<string, string> {
  return {
    brandId: String(p.brandId),
    brandName: "",
    material: p.material,
    colorName: p.colorName,
    storeHex: (p.storeHex ?? p.colorHexes[0] ?? "").slice(0, 7),
    netWeightG: num(p.netWeightG),
    line: p.line ?? "",
    modifiers: p.modifiers.join(", "),
    extraHexes: extraHexesOf(p.storeHex ?? p.colorHexes[0] ?? null, p.colorHexes).join(", "),
    bambuColorCode: p.bambuColorCode ?? "",
    bambuFilamentId: p.bambuFilamentId ?? "",
    diameterMm: num(p.diameterMm) || "1.75",
    format: p.format,
    emptySpoolWeightG: num(p.emptySpoolWeightG),
    density: num(p.density),
    nozzleTempMinC: num(p.nozzleTempMinC),
    nozzleTempMaxC: num(p.nozzleTempMaxC),
    bedTempMinC: num(p.bedTempMinC),
    bedTempMaxC: num(p.bedTempMaxC),
    storeUrl: p.storeUrl ?? "",
    defaultPriceCents: centsToInput(p.defaultPriceCents),
    notes: p.notes ?? "",
  };
}

/** True when any "More details" field has a value worth showing (the edit form opens it). */
export function hasDetailValues(values: Record<string, string>): boolean {
  return DETAIL_FIELDS.some((key) => {
    const v = values[key]?.trim();
    if (!v) return false;
    if (key === "diameterMm") return v !== "1.75";
    if (key === "format") return v !== "spool";
    return true;
  });
}

export function hasDetailErrors(fieldErrors: Record<string, string> | undefined): boolean {
  if (!fieldErrors) return false;
  return DETAIL_FIELDS.some((key) => key in fieldErrors);
}

type FormObject = Record<string, string | string[]>;

function str(obj: FormObject, key: string): string {
  const v = obj[key];
  return (Array.isArray(v) ? v[v.length - 1] : v)?.trim() ?? "";
}

/**
 * Turns the product form into a service input. The brand comes from `brandId` (picked) or
 * `brandName` (typed: matched case-insensitively or created). Extra hexes are appended after the
 * swatch hex into colorHexes. Returns a brand error when neither is given.
 */
export function productFormToInput(obj: FormObject): { input: Record<string, unknown>; brandError: string | null } {
  const brandId = parsePositiveId(str(obj, "brandId"));
  const brandName = str(obj, "brandName");
  const storeHex = str(obj, "storeHex");
  const extras = splitHexList(str(obj, "extraHexes"));
  const colorHexes = extras.length ? [...(storeHex ? [storeHex] : []), ...extras] : [];

  const input: Record<string, unknown> = {
    line: str(obj, "line"),
    material: str(obj, "material"),
    modifiers: splitTags(str(obj, "modifiers")),
    colorName: str(obj, "colorName"),
    storeHex,
    colorHexes,
    bambuColorCode: str(obj, "bambuColorCode"),
    bambuFilamentId: str(obj, "bambuFilamentId"),
    diameterMm: str(obj, "diameterMm"),
    netWeightG: str(obj, "netWeightG"),
    format: str(obj, "format"),
    emptySpoolWeightG: str(obj, "emptySpoolWeightG"),
    density: str(obj, "density"),
    nozzleTempMinC: str(obj, "nozzleTempMinC"),
    nozzleTempMaxC: str(obj, "nozzleTempMaxC"),
    bedTempMinC: str(obj, "bedTempMinC"),
    bedTempMaxC: str(obj, "bedTempMaxC"),
    storeUrl: str(obj, "storeUrl"),
    defaultPriceCents: str(obj, "defaultPriceCents"),
    notes: str(obj, "notes"),
  };
  if (brandId) input.brandId = brandId;
  else if (brandName) input.brandName = brandName;
  const brandError = brandId || brandName ? null : "Pick a brand or type a new one.";
  return { input, brandError };
}

/** Service field names -> form field names (errors land under the field the user sees). */
export function productFormFieldErrors(fieldErrors: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!fieldErrors) return undefined;
  const out: Record<string, string> = {};
  for (const [key, message] of Object.entries(fieldErrors)) {
    const target = key === "colorHexes" ? "extraHexes" : key === "brandName" ? "brandId" : key;
    if (!(target in out)) out[target] = message;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------

const RETURN_TO_PATH = /^\/(inventory|purchases|catalog)(\/[A-Za-z0-9_-]+)*$/;

/**
 * Where to go after creating a product from another flow (e.g. /catalog/new?returnTo=/inventory/new).
 * Only same-site inventory, purchases and catalog paths are allowed; the new product id is set as
 * `product`. Returns null for anything else (the caller falls back to the product page).
 */
export function returnToWithProduct(returnTo: unknown, productId: number): string | null {
  if (typeof returnTo !== "string" || returnTo.length === 0 || returnTo.length > 500) return null;
  if (!returnTo.startsWith("/") || returnTo.startsWith("//") || /[\u0000-\u001f\u007f\\]/.test(returnTo)) return null;
  let url: URL;
  try {
    url = new URL(returnTo, "http://spoolroom.invalid");
  } catch {
    return null;
  }
  if (url.origin !== "http://spoolroom.invalid" || !RETURN_TO_PATH.test(url.pathname)) return null;
  url.searchParams.set("product", String(productId));
  return `${url.pathname}?${url.searchParams.toString()}`;
}

/** Same check as returnToWithProduct, for passing the value through a form unchanged. */
export function safeReturnTo(returnTo: unknown): string | null {
  return returnToWithProduct(returnTo, 1) ? (returnTo as string) : null;
}

// ---------------------------------------------------------------------------
// Display
// ---------------------------------------------------------------------------

/** "200–230 °C", "≥ 200 °C", "≤ 230 °C" or null. */
export function formatTempRange(min: number | null | undefined, max: number | null | undefined): string | null {
  const hasMin = typeof min === "number" && Number.isFinite(min);
  const hasMax = typeof max === "number" && Number.isFinite(max);
  if (hasMin && hasMax) return min === max ? `${min} °C` : `${min}–${max} °C`;
  if (hasMin) return `${min} °C or more`;
  if (hasMax) return `Up to ${max} °C`;
  return null;
}

/** "PLA Basic · matte" or "Silk+ · PLA · silk" (line, then material unless the line names it, then modifiers). */
export function productSubtitle(p: { line: string | null; material: string; modifiers: readonly string[] }): string {
  const parts: string[] = [];
  const line = p.line?.trim();
  const material = p.material.trim();
  if (line) parts.push(line);
  if (!line || !line.toLowerCase().includes(material.toLowerCase())) parts.push(material);
  if (p.modifiers.length) parts.push(p.modifiers.join(", "));
  return parts.join(" · ");
}

/** "2 sealed · 1 open · 1 loaded", or "None in stock". Ordered spools are listed last. */
export function stockLine(counts: { sealed: number; open: number; loaded: number; ordered: number }): string {
  const parts: string[] = [];
  if (counts.sealed) parts.push(`${counts.sealed} sealed`);
  if (counts.open) parts.push(`${counts.open} open`);
  if (counts.loaded) parts.push(`${counts.loaded} loaded`);
  if (counts.ordered) parts.push(`${counts.ordered} ordered`);
  return parts.length ? parts.join(" · ") : "None in stock";
}

/** Hexes for a product swatch: all colors when known, else the swatch hex. */
export function swatchHexes(p: { storeHex: string | null; colorHexes: readonly string[] }): string[] {
  if (p.colorHexes.length > 1) return [...p.colorHexes];
  if (p.storeHex) return [p.storeHex];
  return [...p.colorHexes];
}
