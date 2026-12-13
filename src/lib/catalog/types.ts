// Phase 3 catalog contract. Pure types and constants, safe on the client and the server.
// Written before the importers and the UI so they can be built in parallel against one shape.
//
// The catalog is a local CACHE of open sources (never queried live from the UI). Its rows are not
// products: a catalog row becomes a `products` row only when the owner picks it or scans its barcode
// ("materialize"). The owner's own products, barcodes and edits always win over catalog data.

/** Catalog sources, in trust order for overlapping data (earlier wins). */
export const CATALOG_SOURCES = ["bambustudio", "ofd", "spoolmandb"] as const;
export type CatalogSource = (typeof CATALOG_SOURCES)[number];

/** products.data_source written when a catalog row is materialized into a product. */
export const CATALOG_SOURCE_TO_DATA_SOURCE = {
  bambustudio: "bambu_seed",
  ofd: "open_filament_db",
  spoolmandb: "spoolmandb",
} as const satisfies Record<CatalogSource, string>;

export const CATALOG_SOURCE_LABELS: Record<CatalogSource, string> = {
  bambustudio: "Bambu Lab (BambuStudio color table)",
  ofd: "Open Filament Database",
  spoolmandb: "SpoolmanDB",
};

/** Packaging a GTIN or a materialized product stands for. Mirrors products.format minus "bulk". */
export type CatalogFormat = "spool" | "refill";

/**
 * One normalized record produced by a source parser (src/lib/catalog/sources/*). Color level:
 * one row per brand + line + color. Sizes (weight, spool/refill, GTIN) hang off it in `sizes`.
 */
export interface CatalogRecord {
  source: CatalogSource;
  /** Stable id within the source (Bambu 5-digit code, OFD variant uuid, SpoolmanDB color key). */
  sourceRef: string;
  /** Brand display name as the source spells it ("Bambu Lab", "Polymaker"). */
  brandName: string;
  /** Product line, e.g. "PLA Basic", "PolyTerra PLA". Null when the source has none. */
  line: string | null;
  /** Base material, uppercase family word where known: "PLA", "PETG", "ABS", "TPU", ... */
  material: string;
  colorName: string;
  /** "#RRGGBB" (or "#RRGGBBAA" when translucent); first entry is the swatch. Empty = unknown. */
  hexes: string[];
  /** Maker's own color/article code (Bambu 5-digit code). */
  makerCode: string | null;
  /** Bambu filament id (tray_info_idx), e.g. "GFA00". Bambu rows only. */
  bambuFilamentId: string | null;
  /**
   * Bambu short tag color code ("W1"), BambuStudio rows only: the part after the dash in an RFID
   * tray's tray_id_name ("A00-W1"). Optional; used to find the 5-digit code of a spool in the AMS.
   */
  tagColorCode?: string | null;
  /** "solid" | "gradient" | "multi" | other source words; informational. */
  colorType: string | null;
  diameterMm: number | null;
  density: number | null;
  nozzleTempMinC: number | null;
  nozzleTempMaxC: number | null;
  bedTempMinC: number | null;
  bedTempMaxC: number | null;
  /** Empty spool weight in grams when the source knows it. */
  emptySpoolWeightG: number | null;
  /** Known sizes. May be empty (then the default net weight below applies). */
  sizes: CatalogSizeRecord[];
  /** Net grams to assume when no size is chosen (usually 1000). */
  defaultNetWeightG: number | null;
  /** Page or file the facts came from. */
  sourceUrl: string | null;
  /**
   * Earlier sourceRefs of this same color (OFD `moved_from` uuids after a rename or move). An
   * importer can re-key an existing row instead of creating a new one and staling the old.
   * (Added by the source importers; optional.)
   */
  formerRefs?: string[];
  /**
   * Fields filled in from another source than `source` during the merge (for example density
   * from SpoolmanDB on an OFD color, temps from OFD on a Bambu color). Provenance only; optional.
   */
  fieldSources?: Partial<Record<CatalogFilledField, CatalogSource>>;
}

/** Record fields the merge may fill from a lower-trust source when the record's own source has none. */
export type CatalogFilledField = "density" | "emptySpoolWeightG" | "temps" | "diameterMm" | "defaultNetWeightG";

export interface CatalogSizeRecord {
  /** Canonical code as normalizeRetailCode(...).code stores it (13 digits for EAN/UPC). */
  gtin: string | null;
  format: CatalogFormat | null;
  /**
   * True when the source lists this GTIN on both a spool and a refill size of the same color (a
   * genuine conflict: format is then null). A null format without it only means the source doesn't
   * say. Set by dedupeSizes / the store; optional (absent = false).
   */
  formatConflict?: boolean;
  netWeightG: number | null;
  emptySpoolWeightG: number | null;
  /** Source that supplied this size/GTIN when it differs from the record's own (OFD GTINs on Bambu rows). */
  source?: CatalogSource;
}

/** A catalog row as the app reads it (one per color). */
export interface CatalogItem {
  id: number;
  source: CatalogSource;
  sourceRef: string;
  brandName: string;
  line: string | null;
  material: string;
  colorName: string;
  /** Swatch hex, "#RRGGBB" or "#RRGGBBAA", or null when no source gives one. */
  hex: string | null;
  hexes: string[];
  makerCode: string | null;
  bambuFilamentId: string | null;
  defaultNetWeightG: number | null;
  diameterMm: number | null;
  emptySpoolWeightG: number | null;
  /** Set when this color is already one of the owner's products (any format). */
  productIds: number[];
}

/** A barcode hit in the catalog: the color plus what the GTIN says about packaging. */
export interface CatalogGtinMatch {
  item: CatalogItem;
  gtin: string;
  format: CatalogFormat | null;
  /**
   * The GTIN is listed on both a spool and a refill of this color (format is null). Such a code is
   * never saved as the owner's barcode: every scan asks for the packaging. False when the packaging is
   * known, or merely unknown (then the owner's choice on the first scan is saved with the barcode).
   */
  formatConflict: boolean;
  /**
   * The owner marked this GTIN as printed on both a spool box and a refill box (app setting
   * catalog_both_packaging_gtins) while the catalog doesn't say: formatConflict is then true too.
   */
  markedBoth?: boolean;
  netWeightG: number | null;
  /** Which source supplied the GTIN (OFD today). The color data may come from another source. */
  gtinSource: CatalogSource;
}

/** Brand step of the cascade picker. The owner's own brands come first. */
export interface CatalogBrandOption {
  name: string;
  /** The owner's brand row, when the owner has one with this name (case-insensitive). */
  brandId: number | null;
  /** Catalog colors under this brand. */
  catalogCount: number;
  /** The owner's own (non-archived) products under this brand. */
  productCount: number;
}

/** Line/material step of the cascade picker. */
export interface CatalogLineOption {
  /** Null when the colors have no line (shown as the material alone). */
  line: string | null;
  material: string;
  catalogCount: number;
  productCount: number;
}

/**
 * Color step and search results: either one of the owner's products or a catalog color. A catalog
 * color that is already materialized is returned as the product (catalog row hidden).
 */
export type CatalogPick =
  | {
      kind: "product";
      productId: number;
      brandName: string;
      line: string | null;
      material: string;
      colorName: string;
      hex: string | null;
      /**
       * Every hex of a multi-color product (swatch sectors), empty for a single color.
       * (Added by the Phase 3 fixer; optional.)
       */
      hexes?: string[];
      makerCode: string | null;
      format: string;
      netWeightG: number;
    }
  | {
      kind: "catalog";
      catalogItemId: number;
      source: CatalogSource;
      brandName: string;
      line: string | null;
      material: string;
      colorName: string;
      /** Swatch hex; null also for a fully transparent source value ("#00000000", clear filament). */
      hex: string | null;
      /**
       * Every hex of a gradient or multi-color catalog color (swatch sectors), empty or one entry
       * for a single color. (Added by the Phase 3 fixer; optional.)
       */
      hexes?: string[];
      makerCode: string | null;
      defaultNetWeightG: number | null;
      /**
       * Filament diameter when the source knows it. The picker shows it when it isn't 1.75 so two
       * same-named colors (1.75 and 2.85 mm records) can be told apart. (Added by the picker; optional.)
       */
      diameterMm?: number | null;
    };

/** What the picker hands back to a form. */
export type CatalogSelection =
  | { kind: "product"; productId: number }
  | { kind: "catalog"; catalogItemId: number; format: CatalogFormat; netWeightG: number | null };

export interface CatalogSourceStatus {
  source: CatalogSource;
  label: string;
  url: string;
  license: string;
  attribution: string;
  /** Upstream version/commit/ETag of the last successful import, when known. */
  version: string | null;
  importedAt: number | null;
  checkedAt: number | null;
  itemCount: number;
  gtinCount: number;
  lastError: string | null;
}

/**
 * Bambu Lab GTIN company-prefix blocks seen in open data (OFD + community sheet; not GS1-verified).
 * A scanned code starting with one of these sets brand = Bambu Lab before the color is known.
 */
export const BAMBU_GTIN_PREFIXES = ["697533703", "697725242", "693728550", "693728551"] as const;

/**
 * Whether the picker has catalog data, and why not (Settings > Catalogs has the details).
 * (Added by the Phase 3 fixer.)
 */
export interface CatalogAvailability {
  /** Visible catalog colors exist. */
  hasData: boolean;
  /** A refresh is running in this process right now. */
  refreshing: boolean;
  /** The last refresh error of any source, or null. */
  lastError: string | null;
  /** SPOOLROOM_CATALOG_AUTO=0: nothing downloads until the owner taps Update now. */
  autoDisabled: boolean;
}
