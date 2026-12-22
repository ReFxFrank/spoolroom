/**
 * What the scan flow's Server Actions send to the client (src/app/(app)/scan/actions.ts). Pure
 * types, no directive: both sides import them. Everything is plain JSON (dates as epoch ms), so
 * the payload stays small and nothing server-side (barcode rows, settings) leaks into the sheet.
 */
import type { ActionState } from "@/components/forms/action-state";
import type { CatalogFormat, CatalogSource } from "@/lib/catalog/types";
import type { PictureRef } from "@/lib/pictures/types";
import type { ProductPickerItem } from "@/lib/inventory/product-search";

/** The product a scanned box maps to, as the confirm sheet shows it. */
export interface ScanProductView {
  id: number;
  /** "Bambu Lab PLA Basic Jade White". */
  label: string;
  brandName: string;
  line: string | null;
  material: string;
  colorName: string;
  storeHex: string | null;
  colorHexes: string[];
  netWeightG: number;
  format: "spool" | "refill" | "bulk";
  /** Archived products can't get new spools until they are unarchived in the catalog. */
  archived: boolean;
  /** Its cached picture (own photo, else official); null = the drawing in its color. */
  picture: PictureRef | null;
}

/** A spool of the scanned product that is still on order ("Mark received" leads). */
export interface OrderedSpoolView {
  id: number;
  code: string;
  /** Epoch ms. */
  orderedAt: number | null;
  pricePaidCents: number | null;
}

/** A shelf or box a new spool can go to. Printer slots are left out: load a spool from its page. */
export interface LocationChoice {
  id: number;
  /** Full path, e.g. "Garage › Dry box 2". */
  label: string;
}

/** The scanned payload, echoed so the follow-up action (learn, add) works on exactly what was read. */
export interface ScannedPayload {
  raw: string;
  /** Decoder format name, null for typed and keyboard-wedge input. */
  format: string | null;
  /** "camera" scans are learned as "learned", typed ones as "manual". */
  source: "camera" | "manual" | "wedge";
}

export interface ConfirmDefaultsView {
  quantity: number;
  /** Prefill for the price field: the last price paid, else the product's default ("24.99" or ""). */
  priceText: string;
  /** Sticky shelf when it still exists, else null. */
  locationId: number | null;
  currency: string;
  /** "$" for USD; the currency code when Intl has no symbol. */
  currencyUnit: string;
  lastPricePaidCents: number | null;
}

export interface KnownScanView {
  kind: "known";
  payload: ScannedPayload;
  /** Canonical stored code and its human form (12 digits for a UPC-A). */
  code: string;
  display: string;
  product: ScanProductView;
  barcodeId: number;
  /** Seeded mapping nobody confirmed yet: ask "Is this <product>?" first. */
  needsConfirmation: boolean;
  orderedSpools: OrderedSpoolView[];
  /** Sealed spools of this product on the shelf, before this box. */
  sealed: number;
  defaults: ConfirmDefaultsView;
  locations: LocationChoice[];
  /**
   * The code was saved for one packaging of a catalog color whose GTIN doesn't name its packaging
   * (learned once on the first scan). "It's a refill/spool" reopens that catalog color on the
   * catalog confirm sheet with the other packaging selected; its Add moves (or releases) the code.
   * Absent when the code isn't such a catalog GTIN.
   */
  packagingSwitch?: CatalogScanView & { repoint: CatalogRepoint };
}

/**
 * The catalog sheet was opened from a known code saved for the other packaging of the same catalog
 * color. Add first releases that saved barcode, then either re-points it to the packaging chosen
 * now or (`bothPackagings`, ticked by default) marks the code as on both boxes so every scan asks.
 */
export interface CatalogRepoint {
  /** The saved barcode row (re-checked by the server). */
  barcodeId: number;
  /** The product it points at now, and its packaging. */
  fromProductLabel: string;
  fromFormat: CatalogFormat;
  /** The packaging preselected on the sheet: the other one. */
  packFormat: CatalogFormat;
}

/** One catalog color a scanned GTIN may be (catalog confirm sheet). */
export interface CatalogCandidateView {
  catalogItemId: number;
  /** Where the color facts come from. */
  source: CatalogSource;
  /** Where the barcode match comes from (Open Filament Database today). */
  gtinSource: CatalogSource;
  brandName: string;
  line: string | null;
  material: string;
  colorName: string;
  /** Swatch hex ("#RRGGBB" or "#RRGGBBAA"), null when no source gives one. */
  hex: string | null;
  hexes: string[];
  /** Maker's color code (Bambu 5-digit code). */
  makerCode: string | null;
  /** What the GTIN says about the packaging; null = unknown (the sheet asks, default Spool). */
  format: CatalogFormat | null;
  /**
   * The GTIN is listed on both a spool and a refill (format is null): Add doesn't save the barcode
   * and every scan asks. Absent/false with a null format: the owner's choice is saved with the barcode.
   */
  formatConflict?: boolean;
  /**
   * The owner marked this GTIN as on both a spool box and a refill box (formatConflict is true too):
   * the hint says so instead of "listed for both".
   */
  markedBoth?: boolean;
  /** Net grams the product gets: the GTIN's size, else the color's default, else 1000. */
  netWeightG: number;
  diameterMm: number | null;
  /** This color is already one of the owner's products (any packaging). */
  inCatalog: boolean;
  /**
   * The owner's product this color becomes in each packaging (made from it before, or their single
   * hand-made product of that color), with its spools on order. Add re-uses it, and ordered
   * spools lead with "Mark received". Missing on views built without the database.
   */
  owned?: { spool: OwnedCatalogProductView | null; refill: OwnedCatalogProductView | null };
}

/** One of the owner's products a catalog color already stands for. */
export interface OwnedCatalogProductView {
  productId: number;
  archived: boolean;
  orderedSpools: OrderedSpoolView[];
  /** Sealed spools of it on the shelf, and its cached picture (scan sheet only). */
  sealed?: number;
  picture?: PictureRef | null;
}

export interface CatalogScanView {
  kind: "catalog";
  payload: ScannedPayload;
  code: string;
  display: string;
  /** At least one, best source first. Several: the owner picks before Add. */
  candidates: CatalogCandidateView[];
  defaults: ConfirmDefaultsView;
  locations: LocationChoice[];
  /** Opened from the known sheet to switch the code's packaging (see KnownScanView.packagingSwitch). */
  repoint?: CatalogRepoint;
}

/**
 * Brands and materials for the learn sheet's manual form, sent with the unknown result so it opens
 * in one round trip. Products and catalog colors are searched by the cascade picker on demand.
 */
export interface LearnPickerData {
  brands: { id: number; name: string }[];
  materials: string[];
}

export interface UnknownScanView {
  kind: "unknown";
  payload: ScannedPayload;
  code: string;
  display: string;
  /** Looked like a GTIN but the check digit is wrong: probably misread. */
  invalidCheckDigit: boolean;
  /** From the owner's brand prefixes, else Bambu Lab's GTIN blocks (id null: no Bambu Lab brand yet). */
  brandGuess: { id: number | null; name: string } | null;
  /** First 7 digits the learn sheet may offer to remember as the chosen brand's prefix. */
  prefixCandidate: string | null;
  /** Up to 5 products of the guessed brand, most recently used first. */
  suggestions: ProductPickerItem[];
  picker: LearnPickerData;
}

export type ScanView =
  | { kind: "spool"; code: string }
  | { kind: "spool_not_found"; code: string }
  | KnownScanView
  | CatalogScanView
  | UnknownScanView
  | { kind: "not_a_product"; type: "url" | "text"; value: string };

/** resolveScanAction / learnScanAction result. */
export type ScanResolveState = ActionState & {
  view?: ScanView;
  /** Learn conflict: the code is saved for another product. Offer "Replace". */
  conflict?: { productLabel: string; productId: number };
  /** A product created by the learn form before a conflict, so "Replace" re-uses it. */
  createdProductId?: number;
};

/** addScannedSpoolsAction / receiveScannedSpoolsAction result. */
export type ScanSaveState = ActionState & {
  spoolIds?: number[];
  codes?: string[];
};

/** loadLearnPickerAction result. */
export type LearnPickerState = ActionState & { picker?: LearnPickerData };

/** confirmMappingAction result. */
export type ScanConfirmState = ActionState;
