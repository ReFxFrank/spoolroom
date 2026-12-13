/**
 * Phase 3 catalog cache (SQLite via Drizzle).
 *
 * These tables are a rebuildable CACHE of open sources (BambuStudio's color table, the Open
 * Filament Database, SpoolmanDB). They are not products: a catalog row becomes a `products` row
 * only when the owner picks it or scans its barcode (src/lib/catalog/materialize.ts). Nothing here
 * references products or brands, so a refresh can never touch the owner's data, and the tables are
 * not part of the JSON backup (BACKUP_TABLES): a refresh rebuilds them.
 *
 * Conventions match inventory.ts: integer epoch-ms timestamps, grams as REAL, uppercase hex,
 * JSON arrays as TEXT with a CHECK, enum CHECKs built from the exported `as const` arrays.
 * Migrations for these tables must stay additive (CREATE TABLE / CREATE INDEX only).
 */
import { sql, type SQL } from "drizzle-orm";
import {
  check,
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from "drizzle-orm/sqlite-core";
import { CATALOG_SOURCES, type CatalogFormat } from "../../lib/catalog/types";

export const CATALOG_FORMATS = ["spool", "refill"] as const satisfies readonly CatalogFormat[];

const nowMs = sql`(cast(unixepoch('subsec') * 1000 as integer))`;

/** Unqualified column reference for CHECKs (see inventory.ts `c`). */
function c(column: AnySQLiteColumn): SQL {
  return sql`${sql.identifier(column.name)}`;
}

function inList(column: AnySQLiteColumn, values: readonly string[]): SQL {
  const literals = values.map((v) => {
    if (!/^[A-Za-z0-9 _-]+$/.test(v)) throw new Error(`Unsafe enum literal: ${v}`);
    return `'${v}'`;
  });
  return sql`${c(column)} in (${sql.raw(literals.join(", "))})`;
}

const timestamps = {
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .default(nowMs)
    .$onUpdate(() => new Date()),
};

// ---------------------------------------------------------------------------
// One row per source: what was imported, when, and the last failure
// ---------------------------------------------------------------------------

export const catalogSources = sqliteTable(
  "catalog_sources",
  {
    source: text("source", { enum: CATALOG_SOURCES }).primaryKey(),
    /** Upstream version / commit of the last successful import, when the source states one. */
    version: text("version"),
    /** HTTP validators of the last successful download (conditional requests). */
    etag: text("etag"),
    lastModified: text("last_modified"),
    /** Last successful download (200). */
    fetchedAt: integer("fetched_at", { mode: "timestamp_ms" }),
    /** Last successful rebuild that included this source. */
    importedAt: integer("imported_at", { mode: "timestamp_ms" }),
    /** Last time the source was asked for changes without an error (200 or 304). */
    checkedAt: integer("checked_at", { mode: "timestamp_ms" }),
    itemCount: integer("item_count").notNull().default(0),
    gtinCount: integer("gtin_count").notNull().default(0),
    /** Last failure, without secrets; cleared by the next success. */
    lastError: text("last_error"),
    /** CATALOG_PARSER_VERSION of the last import (null = 1, before Phase 5): older ones download in full once. */
    parserVersion: integer("parser_version"),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs)
      .$onUpdate(() => new Date()),
  },
  (t) => [
    check("catalog_sources_source_chk", inList(t.source, CATALOG_SOURCES)),
    check("catalog_sources_counts_chk", sql`${c(t.itemCount)} >= 0 and ${c(t.gtinCount)} >= 0`),
  ],
);

// ---------------------------------------------------------------------------
// Catalog colors (one row per source + brand + line + color)
// ---------------------------------------------------------------------------

export const catalogItems = sqliteTable(
  "catalog_items",
  {
    id: integer("id").primaryKey(),
    source: text("source", { enum: CATALOG_SOURCES }).notNull(),
    /** Stable id within the source (Bambu 5-digit code, OFD variant uuid, SpoolmanDB color key). */
    sourceRef: text("source_ref").notNull(),
    brandName: text("brand_name").notNull(),
    /** lower(trim(brand_name)): matches the owner's brands case-insensitively. */
    brandKey: text("brand_key").notNull(),
    line: text("line"),
    material: text("material").notNull(),
    colorName: text("color_name").notNull(),
    /** Every hex of the color, uppercase "#RRGGBB" or "#RRGGBBAA"; first = swatch. */
    hexes: text("hexes", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
    /** Swatch hex (hexes[0]) or null when no source gives one. */
    hex: text("hex"),
    /** Maker's own color / article code (Bambu 5-digit code). */
    makerCode: text("maker_code"),
    bambuFilamentId: text("bambu_filament_id"),
    /**
     * Bambu's short tag color code ("W1", "Y0"; BambuStudio `color_code`), BambuStudio rows only.
     * An RFID tray's tray_id_name is "<filament id minus GF>-<this code>", so (bambu_filament_id,
     * tag_color_code) finds the 5-digit code of a spool in the AMS (Phase 5 claim matching).
     */
    tagColorCode: text("tag_color_code"),
    colorType: text("color_type"),
    diameterMm: real("diameter_mm"),
    density: real("density"),
    nozzleTempMinC: integer("nozzle_temp_min_c"),
    nozzleTempMaxC: integer("nozzle_temp_max_c"),
    bedTempMinC: integer("bed_temp_min_c"),
    bedTempMaxC: integer("bed_temp_max_c"),
    emptySpoolWeightG: real("empty_spool_weight_g"),
    defaultNetWeightG: real("default_net_weight_g"),
    sourceUrl: text("source_url"),
    /** Lowercased, accent-folded haystack (brand, line, material, color, code, hexes) for typeahead. */
    searchText: text("search_text").notNull(),
    /** Set when the last import of this source no longer had the row (kept, hidden from pickers). */
    staleAt: integer("stale_at", { mode: "timestamp_ms" }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("catalog_items_source_ref_uq").on(t.source, t.sourceRef),
    index("catalog_items_brand_idx").on(t.brandKey, t.material, t.line),
    index("catalog_items_maker_code_idx").on(t.makerCode),
    index("catalog_items_tag_color_idx").on(t.bambuFilamentId, t.tagColorCode),
    index("catalog_items_hex_idx").on(t.hex),
    check("catalog_items_source_chk", inList(t.source, CATALOG_SOURCES)),
    check("catalog_items_source_ref_not_blank", sql`length(trim(${c(t.sourceRef)})) > 0`),
    check("catalog_items_brand_not_blank", sql`length(trim(${c(t.brandName)})) > 0`),
    check("catalog_items_material_not_blank", sql`length(trim(${c(t.material)})) > 0`),
    check("catalog_items_color_not_blank", sql`length(trim(${c(t.colorName)})) > 0`),
    check("catalog_items_hexes_json", sql`json_valid(${c(t.hexes)}) and json_type(${c(t.hexes)}) = 'array'`),
    check(
      "catalog_items_hex_chk",
      sql`${c(t.hex)} is null or ${c(t.hex)} glob ${sql.raw(`'#${"[0-9A-F]".repeat(6)}'`)} or ${c(t.hex)} glob ${sql.raw(`'#${"[0-9A-F]".repeat(8)}'`)}`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Catalog GTINs (barcode -> catalog color, with packaging)
// ---------------------------------------------------------------------------

export const catalogGtins = sqliteTable(
  "catalog_gtins",
  {
    id: integer("id").primaryKey(),
    /** Canonical code as normalizeRetailCode(...).code stores it (13 digits for EAN/UPC). */
    gtin: text("gtin").notNull(),
    catalogItemId: integer("catalog_item_id")
      .notNull()
      .references(() => catalogItems.id, { onDelete: "cascade" }),
    /** Spool or refill; null when the source doesn't say or is ambiguous (see format_conflict). */
    format: text("format", { enum: CATALOG_FORMATS }),
    /**
     * 1 when the source lists this GTIN on both a spool and a refill of the color (format is null):
     * the code is never saved as the owner's barcode and every scan asks. 0 when the packaging is known
     * or merely unknown (the owner's choice on the first scan is saved with the barcode).
     */
    formatConflict: integer("format_conflict", { mode: "boolean" }).notNull().default(false),
    netWeightG: real("net_weight_g"),
    emptySpoolWeightG: real("empty_spool_weight_g"),
    /** Source that supplied the GTIN (may differ from the item's source: OFD GTINs on Bambu rows). */
    source: text("source", { enum: CATALOG_SOURCES }).notNull(),
  },
  (t) => [
    uniqueIndex("catalog_gtins_gtin_item_uq").on(t.gtin, t.catalogItemId),
    index("catalog_gtins_gtin_idx").on(t.gtin),
    index("catalog_gtins_item_idx").on(t.catalogItemId),
    check("catalog_gtins_gtin_digits", sql`length(${c(t.gtin)}) between 8 and 14 and ${c(t.gtin)} not glob '*[^0-9]*'`),
    check("catalog_gtins_format_chk", sql`${c(t.format)} is null or ${inList(t.format, CATALOG_FORMATS)}`),
    check("catalog_gtins_format_conflict_chk", sql`${c(t.formatConflict)} in (0, 1) and (${c(t.formatConflict)} = 0 or ${c(t.format)} is null)`),
    check("catalog_gtins_source_chk", inList(t.source, CATALOG_SOURCES)),
  ],
);

export type CatalogSourceRow = typeof catalogSources.$inferSelect;
export type CatalogItemRow = typeof catalogItems.$inferSelect;
export type NewCatalogItemRow = typeof catalogItems.$inferInsert;
export type CatalogGtinRow = typeof catalogGtins.$inferSelect;
