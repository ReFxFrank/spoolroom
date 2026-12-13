/**
 * Pictures (the owner, 2026-12-12: "build in pictures") and the build plate / hotend catalog.
 *
 * - item_pictures: the picture state of one product (filament; a spool shows its product's), one
 *   accessory (hotend / build plate) or one accessory catalog row. Two slots per subject: "official"
 *   (resolved from the item's official store page) and "own" (the owner's upload or a pasted link).
 *   Shown: own (ready) > official (ready) > the drawn fallback (generated in code, never stored).
 *   The image itself lives on disk under <data dir>/images/<official|own>/<file_key>/ as small WebP
 *   files; file_key is content-addressed (sha256 of the source bytes), so rows may share a key.
 *   Rows for products and accessories cascade with them; catalog rows are keyed by catalog_ref.
 * - accessory_catalog_items: the seeded, sourced catalog of build plates and hotends
 *   (src/lib/accessories/catalog-data.ts). Every row carries the official page it came from.
 *   A rebuildable seed, never in the JSON backup; accessories point at it by `ref` (text, no FK).
 *
 * Timestamps are plain epoch-ms integers. Enums come from the `as const` arrays below (TS, zod and
 * the SQL CHECKs). Migrations stay additive (CREATE TABLE / CREATE INDEX / nullable ADD COLUMN).
 */
import { sql, type SQL } from "drizzle-orm";
import { check, index, integer, real, sqliteTable, text, uniqueIndex, type AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import { ACCESSORY_KINDS, NOZZLE_MATERIALS, PLATE_TYPES, accessories } from "./accessories";
import { products } from "./inventory";

/** Which slot: resolved from the official store page, or the owner's own (upload or pasted link). */
export const PICTURE_SOURCES = ["official", "own"] as const;
export type PictureSource = (typeof PICTURE_SOURCES)[number];

/** How an own picture arrived. */
export const PICTURE_OWN_KINDS = ["upload", "link"] as const;
export type PictureOwnKind = (typeof PICTURE_OWN_KINDS)[number];

/** pending = queued for the background fetch; none = the page has no picture; failed = gave up. */
export const PICTURE_STATUSES = ["pending", "ready", "failed", "none"] as const;
export type PictureStatus = (typeof PICTURE_STATUSES)[number];

/**
 * Build plate surfaces the catalog and the drawings know. Finer than PLATE_TYPES (which drives stock
 * rules): a catalog row keeps its exact surface, an accessory without one maps its plate type.
 */
export const PLATE_SURFACES = [
  "textured_pei",
  "dual_texture_pei",
  "textured_smooth_pei",
  "smooth_pei",
  "cool_plate",
  "supertack",
  "cryogrip",
  "engineering",
  "pex",
  "carbon_fiber",
  "other",
] as const;
export type PlateSurface = (typeof PLATE_SURFACES)[number];

const nowMs = sql`(cast(unixepoch('subsec') * 1000 as integer))`;

function c(column: AnySQLiteColumn): SQL {
  return sql`${sql.identifier(column.name)}`;
}

function inList(column: AnySQLiteColumn, values: readonly string[]): SQL {
  const literals = values.map((v) => {
    if (!/^[a-z_]+$/.test(v)) throw new Error(`Unsafe enum literal: ${v}`);
    return `'${v}'`;
  });
  return sql`${c(column)} in (${sql.raw(literals.join(", "))})`;
}

function httpsUrl(column: AnySQLiteColumn): SQL {
  return sql`${c(column)} like 'https://%' and length(${c(column)}) <= 2048`;
}

// ---------------------------------------------------------------------------
// Build plate and hotend catalog (seeded)
// ---------------------------------------------------------------------------

export const accessoryCatalogItems = sqliteTable(
  "accessory_catalog_items",
  {
    id: integer("id").primaryKey(),
    /** Stable key ("bambu-lab:textured-pei:p1-series"). Accessories store it in catalog_ref. */
    ref: text("ref").notNull(),
    kind: text("kind", { enum: ACCESSORY_KINDS }).notNull(),
    brand: text("brand").notNull(),
    /** Product name without the brand ("Textured PEI Plate", "Hotend - P1 Series"). */
    line: text("line").notNull(),
    /** The variant as the maker lists it ("P1 Series", "0.4mm Hardened Steel / Hotend"). */
    variant: text("variant"),
    /** Plates: exact surface. */
    plateSurface: text("plate_surface", { enum: PLATE_SURFACES }),
    /** Plates: the stock-rule plate type it counts as. */
    plateType: text("plate_type", { enum: PLATE_TYPES }),
    nozzleDiameterMm: real("nozzle_diameter_mm"),
    nozzleMaterial: text("nozzle_material", { enum: NOZZLE_MATERIALS }),
    /** Hotends: 1 = the maker's high-flow variant. */
    highFlow: integer("high_flow").notNull().default(0),
    /** Printer models as the maker lists them ("P1S", "P1P"). */
    fitsModels: text("fits_models", { mode: "json" }).$type<string[]>().notNull().default(sql`'[]'`),
    /** "257 x 257 mm" when the maker states it. */
    sizeLabel: text("size_label"),
    /** The official product page this row was confirmed from (always https). */
    sourceUrl: text("source_url").notNull(),
    /** The maker's variant id on that page (Bambu `?id=`, Shopify `?variant=`), for the right picture. */
    variantRef: text("variant_ref"),
    sort: integer("sort").notNull().default(0),
    /** Set when a seed no longer lists the row (kept, hidden from the picker). */
    staleAt: integer("stale_at"),
    updatedAt: integer("updated_at").notNull().default(nowMs),
  },
  (t) => [
    uniqueIndex("accessory_catalog_items_ref_uq").on(t.ref),
    index("accessory_catalog_items_kind_idx").on(t.kind, t.brand),
    check("accessory_catalog_items_kind_chk", inList(t.kind, ACCESSORY_KINDS)),
    check("accessory_catalog_items_surface_chk", sql`${c(t.plateSurface)} is null or ${inList(t.plateSurface, PLATE_SURFACES)}`),
    check("accessory_catalog_items_plate_type_chk", sql`${c(t.plateType)} is null or ${inList(t.plateType, PLATE_TYPES)}`),
    check("accessory_catalog_items_material_chk", sql`${c(t.nozzleMaterial)} is null or ${inList(t.nozzleMaterial, NOZZLE_MATERIALS)}`),
    check("accessory_catalog_items_source_chk", httpsUrl(t.sourceUrl)),
    check("accessory_catalog_items_fits_json", sql`json_valid(${c(t.fitsModels)}) and json_type(${c(t.fitsModels)}) = 'array'`),
    check("accessory_catalog_items_high_flow_chk", sql`${c(t.highFlow)} in (0, 1)`),
  ],
);

// ---------------------------------------------------------------------------
// Pictures
// ---------------------------------------------------------------------------

export const itemPictures = sqliteTable(
  "item_pictures",
  {
    id: integer("id").primaryKey(),
    productId: integer("product_id").references(() => products.id, { onDelete: "cascade" }),
    accessoryId: integer("accessory_id").references(() => accessories.id, { onDelete: "cascade" }),
    /** accessory_catalog_items.ref (text, so a rebuilt seed keeps its pictures). */
    catalogRef: text("catalog_ref"),
    source: text("source", { enum: PICTURE_SOURCES }).notNull(),
    ownKind: text("own_kind", { enum: PICTURE_OWN_KINDS }),
    /** The page the picture was resolved from (official: the store page; link: what the owner pasted). */
    pageUrl: text("page_url"),
    /** The image file's own address (null for an upload). */
    imageUrl: text("image_url"),
    status: text("status", { enum: PICTURE_STATUSES }).notNull().default("pending"),
    /** Folder name of the cached files (32 hex, content-addressed). Null until ready. */
    fileKey: text("file_key"),
    width: integer("width"),
    height: integer("height"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: integer("next_attempt_at"),
    lastError: text("last_error"),
    fetchedAt: integer("fetched_at"),
    /** Household member who set an own picture; null = the owner or SPOOLROOM itself. */
    createdByMemberId: integer("created_by_member_id"),
    createdAt: integer("created_at").notNull().default(nowMs),
    updatedAt: integer("updated_at").notNull().default(nowMs),
  },
  (t) => [
    uniqueIndex("item_pictures_product_uq").on(t.productId, t.source).where(sql`${c(t.productId)} is not null`),
    uniqueIndex("item_pictures_accessory_uq").on(t.accessoryId, t.source).where(sql`${c(t.accessoryId)} is not null`),
    uniqueIndex("item_pictures_catalog_uq").on(t.catalogRef, t.source).where(sql`${c(t.catalogRef)} is not null`),
    index("item_pictures_queue_idx").on(t.status, t.nextAttemptAt),
    index("item_pictures_file_idx").on(t.fileKey),
    check(
      "item_pictures_one_subject",
      sql`((${c(t.productId)} is not null) + (${c(t.accessoryId)} is not null) + (${c(t.catalogRef)} is not null)) = 1`,
    ),
    check("item_pictures_source_chk", inList(t.source, PICTURE_SOURCES)),
    check("item_pictures_status_chk", inList(t.status, PICTURE_STATUSES)),
    check(
      "item_pictures_own_kind_chk",
      sql`(${c(t.source)} = 'own' and ${c(t.ownKind)} is not null and ${inList(t.ownKind, PICTURE_OWN_KINDS)}) or (${c(t.source)} = 'official' and ${c(t.ownKind)} is null)`,
    ),
    check("item_pictures_file_key_chk", sql`${c(t.fileKey)} is null or (length(${c(t.fileKey)}) = 32 and ${c(t.fileKey)} not glob '*[^0-9a-f]*')`),
    check("item_pictures_ready_chk", sql`${c(t.status)} <> 'ready' or ${c(t.fileKey)} is not null`),
    check("item_pictures_page_url_chk", sql`${c(t.pageUrl)} is null or ${httpsUrl(t.pageUrl)}`),
    check("item_pictures_image_url_chk", sql`${c(t.imageUrl)} is null or ${httpsUrl(t.imageUrl)}`),
    check("item_pictures_error_chk", sql`${c(t.lastError)} is null or length(${c(t.lastError)}) <= 300`),
  ],
);

export type AccessoryCatalogItemRow = typeof accessoryCatalogItems.$inferSelect;
export type ItemPictureRow = typeof itemPictures.$inferSelect;
