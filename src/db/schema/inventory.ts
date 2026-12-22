/**
 * SPOOLROOM domain schema (SQLite via Drizzle).
 *
 * Core split (see the build brief, "Data model"):
 *   product = a buyable filament SKU (Bambu PLA Basic, Jade White, 1 kg refill)
 *   spool   = one physical unit the owner owns
 * Barcodes point at products; spools carry purchase, location and remaining weight.
 *
 * Conventions
 * - Primary keys: integer rowid aliases (`id`).
 * - Money: integer cents. Weights: grams as REAL. Timestamps: integer epoch ms
 *   (`timestamp_ms` mode -> JS Date), defaulted in SQL so raw inserts get them too.
 * - Text enums are enforced with CHECK constraints built from the exported
 *   `as const` arrays, so TS types and DB constraints cannot drift apart.
 * - JSON columns are TEXT with a json_valid / json_type CHECK.
 * - Hex colors are stored uppercase with a leading '#': "#RRGGBB" (AMS hex may
 *   also be "#RRGGBBAA", exactly as the AMS reports it).
 * - Spools are never hard-deleted (archive instead); product -> spool is
 *   ON DELETE RESTRICT so a product with spools cannot be removed.
 */
import { relations, sql, type SQL } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from "drizzle-orm/sqlite-core";

// ---------------------------------------------------------------------------
// Enum values (single source of truth for TS unions, zod schemas and CHECKs)
// ---------------------------------------------------------------------------

export const PRODUCT_FORMATS = ["spool", "refill", "bulk"] as const;
export type ProductFormat = (typeof PRODUCT_FORMATS)[number];

/** Where a catalog row came from. Every product/brand row carries one. */
export const DATA_SOURCES = [
  "manual",
  "bambu_seed",
  "open_filament_db",
  "spoolmandb",
  "label_photo",
  "order_import",
] as const;
export type DataSource = (typeof DATA_SOURCES)[number];

export const BARCODE_SYMBOLOGIES = ["ean13", "upca", "qr", "code128", "datamatrix", "other"] as const;
export type BarcodeSymbology = (typeof BARCODE_SYMBOLOGIES)[number];

export const BARCODE_SOURCES = ["seeded-unverified", "seeded", "learned", "manual"] as const;
export type BarcodeSource = (typeof BARCODE_SOURCES)[number];

/** Spool lifecycle: ordered -> sealed (in stock) -> open -> loaded -> empty -> archived. */
export const SPOOL_STATUSES = ["ordered", "sealed", "open", "loaded", "empty", "archived"] as const;
export type SpoolStatus = (typeof SPOOL_STATUSES)[number];

export const REMAINING_SOURCES = ["weigh_in", "ams", "manual", "estimate"] as const;
export type RemainingSource = (typeof REMAINING_SOURCES)[number];

export const LOCATION_TYPES = ["shelf", "dry_box", "ams_slot", "external_holder", "other"] as const;
export type LocationType = (typeof LOCATION_TYPES)[number];

export const AMS_UNIT_KINDS = ["ams", "ams2_pro", "ams_lite", "ams_ht", "external"] as const;
export type AmsUnitKind = (typeof AMS_UNIT_KINDS)[number];

export const USAGE_EVENT_KINDS = ["weigh_in", "ams_sync", "manual", "initial"] as const;
export type UsageEventKind = (typeof USAGE_EVENT_KINDS)[number];

/**
 * Known printer models, for UI pickers. Deliberately NOT a CHECK constraint:
 * Bambu ships new models often and adding one should not need a migration.
 */
export const PRINTER_MODELS = ["P1S", "P2S", "A1 mini", "other"] as const;
export type KnownPrinterModel = (typeof PRINTER_MODELS)[number];
/** Known model names autocomplete; any other non-empty string is accepted. */
export type PrinterModel = KnownPrinterModel | (string & {});

// ---------------------------------------------------------------------------
// SQL helpers
// ---------------------------------------------------------------------------

/** Current time as integer epoch milliseconds, evaluated by SQLite. */
const nowMs = sql`(cast(unixepoch('subsec') * 1000 as integer))`;

/**
 * Unqualified column reference (`"status"`) for CHECK constraints and partial
 * index predicates. Interpolating the column directly renders `"spools"."status"`,
 * which breaks when drizzle-kit later rebuilds a table via `__new_<table>`.
 */
function c(column: AnySQLiteColumn): SQL {
  return sql`${sql.identifier(column.name)}`;
}

/** `<column> IN ('a', 'b', ...)` with inlined literals (CHECKs cannot bind params). */
function inList(column: AnySQLiteColumn, values: readonly string[]): SQL {
  const literals = values.map((v) => {
    if (!/^[A-Za-z0-9 _-]+$/.test(v)) throw new Error(`Unsafe enum literal: ${v}`);
    return `'${v}'`;
  });
  return sql`${c(column)} in (${sql.raw(literals.join(", "))})`;
}

/** Nullable "#RRGGBB" (and optionally "#RRGGBBAA") uppercase hex check. */
function hexColor(column: AnySQLiteColumn, allowAlpha = false): SQL {
  const h = "[0-9A-F]";
  const rgb = `#${h.repeat(6)}`;
  const rgba = `#${h.repeat(8)}`;
  return allowAlpha
    ? sql`${c(column)} is null or ${c(column)} glob ${sql.raw(`'${rgb}'`)} or ${c(column)} glob ${sql.raw(`'${rgba}'`)}`
    : sql`${c(column)} is null or ${c(column)} glob ${sql.raw(`'${rgb}'`)}`;
}

/** JSON array column check. */
function jsonArray(column: AnySQLiteColumn): SQL {
  return sql`json_valid(${c(column)}) and json_type(${c(column)}) = 'array'`;
}

const timestamps = {
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .default(nowMs)
    .$onUpdate(() => new Date()),
};

// ---------------------------------------------------------------------------
// Brands
// ---------------------------------------------------------------------------

export const brands = sqliteTable(
  "brands",
  {
    id: integer("id").primaryKey(),
    /** Unique, case-insensitive ("Bambu Lab" == "bambu lab"). */
    name: text("name", { length: 120 }).notNull(),
    website: text("website"),
    /** Path under the data dir or an https URL to the brand logo. */
    logoPath: text("logo_path"),
    /** Brand-wide empty spool weight; products may override. Lets weigh-ins work for any brand. */
    defaultEmptySpoolWeightG: real("default_empty_spool_weight_g"),
    /** GTIN prefixes that identify this brand before the exact product is known, e.g. ["6975337"]. */
    barcodePrefixes: text("barcode_prefixes", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
    dataSource: text("data_source", { enum: DATA_SOURCES }).notNull().default("manual"),
    sourceRef: text("source_ref"),
    sourceUrl: text("source_url"),
    notes: text("notes"),
    archivedAt: integer("archived_at", { mode: "timestamp_ms" }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("brands_name_nocase_uq").on(sql`${c(t.name)} collate nocase`),
    uniqueIndex("brands_source_uq").on(t.dataSource, t.sourceRef).where(sql`${c(t.sourceRef)} is not null`),
    check("brands_name_not_blank", sql`length(trim(${c(t.name)})) > 0`),
    check("brands_data_source_chk", inList(t.dataSource, DATA_SOURCES)),
    check("brands_barcode_prefixes_json", jsonArray(t.barcodePrefixes)),
    check(
      "brands_empty_spool_weight_chk",
      sql`${c(t.defaultEmptySpoolWeightG)} is null or ${c(t.defaultEmptySpoolWeightG)} >= 0`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Products (buyable SKUs)
// ---------------------------------------------------------------------------

export const products = sqliteTable(
  "products",
  {
    id: integer("id").primaryKey(),
    brandId: integer("brand_id")
      .notNull()
      .references(() => brands.id, { onDelete: "restrict" }),
    /** Product line, e.g. "PLA Basic", "PETG HF". Optional for quick custom products. */
    line: text("line"),
    /** Base material, e.g. "PLA", "PETG", "TPU". Free text (new materials appear constantly). */
    material: text("material").notNull(),
    /** e.g. ["matte"], ["silk"], ["cf"]. */
    modifiers: text("modifiers", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
    colorName: text("color_name").notNull(),
    /** All colors of the filament, "#RRGGBB" each; more than one for multi-color/gradient. */
    colorHexes: text("color_hexes", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
    /** Store / marketing hex ("#RRGGBB"). Used for swatches. */
    storeHex: text("store_hex"),
    /** Hex the AMS reports in tray_color ("#RRGGBB" or "#RRGGBBAA"). Used for AMS matching. */
    amsHex: text("ams_hex"),
    /** Bambu 5-digit color code, e.g. "10400" (PLA Basic Yellow). Text to keep leading zeros. */
    bambuColorCode: text("bambu_color_code"),
    /** Bambu filament ID as reported in tray_info_idx, e.g. "GFA00". */
    bambuFilamentId: text("bambu_filament_id"),
    diameterMm: real("diameter_mm").notNull().default(1.75),
    netWeightG: real("net_weight_g").notNull(),
    format: text("format", { enum: PRODUCT_FORMATS }).notNull().default("spool"),
    /** Overrides brand default. Null for refills is fine (the reusable spool is weighed separately). */
    emptySpoolWeightG: real("empty_spool_weight_g"),
    /** g/cm3. */
    density: real("density"),
    nozzleTempMinC: integer("nozzle_temp_min_c"),
    nozzleTempMaxC: integer("nozzle_temp_max_c"),
    bedTempMinC: integer("bed_temp_min_c"),
    bedTempMaxC: integer("bed_temp_max_c"),
    /** US store product URL, ideally the exact color variant. Used for reorder links. */
    storeUrl: text("store_url"),
    defaultPriceCents: integer("default_price_cents"),
    dataSource: text("data_source", { enum: DATA_SOURCES }).notNull().default("manual"),
    /** Stable ID in the source catalog (seed key, OFD variant id, SpoolmanDB id). */
    sourceRef: text("source_ref"),
    sourceUrl: text("source_url"),
    /** Set when the owner edits an imported row; re-imports must not overwrite it ("local edits win"). */
    locallyEditedAt: integer("locally_edited_at", { mode: "timestamp_ms" }),
    notes: text("notes"),
    archivedAt: integer("archived_at", { mode: "timestamp_ms" }),
    ...timestamps,
  },
  (t) => [
    index("products_brand_idx").on(t.brandId),
    index("products_material_idx").on(t.material),
    index("products_bambu_filament_idx").on(t.bambuFilamentId),
    index("products_bambu_color_code_idx").on(t.bambuColorCode),
    index("products_ams_hex_idx").on(t.amsHex),
    uniqueIndex("products_source_uq").on(t.dataSource, t.sourceRef).where(sql`${c(t.sourceRef)} is not null`),
    check("products_material_not_blank", sql`length(trim(${c(t.material)})) > 0`),
    check("products_color_name_not_blank", sql`length(trim(${c(t.colorName)})) > 0`),
    check("products_modifiers_json", jsonArray(t.modifiers)),
    check("products_color_hexes_json", jsonArray(t.colorHexes)),
    check("products_store_hex_chk", hexColor(t.storeHex)),
    check("products_ams_hex_chk", hexColor(t.amsHex, true)),
    check(
      "products_bambu_color_code_chk",
      sql`${c(t.bambuColorCode)} is null or ${c(t.bambuColorCode)} glob '[0-9][0-9][0-9][0-9][0-9]'`,
    ),
    check("products_format_chk", inList(t.format, PRODUCT_FORMATS)),
    check("products_data_source_chk", inList(t.dataSource, DATA_SOURCES)),
    check("products_diameter_chk", sql`${c(t.diameterMm)} > 0`),
    check("products_net_weight_chk", sql`${c(t.netWeightG)} > 0`),
    check("products_empty_spool_weight_chk", sql`${c(t.emptySpoolWeightG)} is null or ${c(t.emptySpoolWeightG)} >= 0`),
    check("products_density_chk", sql`${c(t.density)} is null or ${c(t.density)} > 0`),
    check("products_default_price_chk", sql`${c(t.defaultPriceCents)} is null or ${c(t.defaultPriceCents)} >= 0`),
    check(
      "products_nozzle_temp_chk",
      sql`${c(t.nozzleTempMinC)} is null or ${c(t.nozzleTempMaxC)} is null or ${c(t.nozzleTempMinC)} <= ${c(t.nozzleTempMaxC)}`,
    ),
    check(
      "products_bed_temp_chk",
      sql`${c(t.bedTempMinC)} is null or ${c(t.bedTempMaxC)} is null or ${c(t.bedTempMinC)} <= ${c(t.bedTempMaxC)}`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Barcodes (scanned code -> product)
// ---------------------------------------------------------------------------

export const barcodes = sqliteTable(
  "barcodes",
  {
    id: integer("id").primaryKey(),
    /** The decoded payload, digits only for EAN/UPC. */
    code: text("code").notNull(),
    symbology: text("symbology", { enum: BARCODE_SYMBOLOGIES }).notNull(),
    productId: integer("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    source: text("source", { enum: BARCODE_SOURCES }).notNull().default("manual"),
    /** Set when a real scan confirms the mapping (upgrades seeded-unverified). */
    verifiedAt: integer("verified_at", { mode: "timestamp_ms" }),
    firstSeenAt: integer("first_seen_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
    lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("barcodes_symbology_code_uq").on(t.symbology, t.code),
    index("barcodes_code_idx").on(t.code),
    index("barcodes_product_idx").on(t.productId),
    check("barcodes_code_not_blank", sql`length(trim(${c(t.code)})) > 0`),
    check("barcodes_symbology_chk", inList(t.symbology, BARCODE_SYMBOLOGIES)),
    check("barcodes_source_chk", inList(t.source, BARCODE_SOURCES)),
  ],
);

// ---------------------------------------------------------------------------
// Purchases (orders / receipts)
// ---------------------------------------------------------------------------

export const purchases = sqliteTable(
  "purchases",
  {
    id: integer("id").primaryKey(),
    vendor: text("vendor").notNull(),
    orderNumber: text("order_number"),
    orderedAt: integer("ordered_at", { mode: "timestamp_ms" }),
    receivedAt: integer("received_at", { mode: "timestamp_ms" }),
    subtotalCents: integer("subtotal_cents"),
    shippingCents: integer("shipping_cents").notNull().default(0),
    taxCents: integer("tax_cents").notNull().default(0),
    discountCents: integer("discount_cents").notNull().default(0),
    totalCents: integer("total_cents"),
    /** ISO 4217, uppercase. */
    currency: text("currency", { length: 3 }).notNull().default("USD"),
    /** Relative path of the receipt/screenshot/PDF under the data dir. */
    attachmentPath: text("attachment_path"),
    notes: text("notes"),
    /** Household member who made this row (household_members.id); null = the owner or the system. No FK: additive column. */
    createdByMemberId: integer("created_by_member_id"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("purchases_vendor_order_uq").on(t.vendor, t.orderNumber).where(sql`${c(t.orderNumber)} is not null`),
    index("purchases_ordered_at_idx").on(t.orderedAt),
    check("purchases_vendor_not_blank", sql`length(trim(${c(t.vendor)})) > 0`),
    check("purchases_currency_chk", sql`${c(t.currency)} glob '[A-Z][A-Z][A-Z]'`),
    check(
      "purchases_amounts_chk",
      sql`(${c(t.subtotalCents)} is null or ${c(t.subtotalCents)} >= 0)
        and ${c(t.shippingCents)} >= 0 and ${c(t.taxCents)} >= 0 and ${c(t.discountCents)} >= 0
        and (${c(t.totalCents)} is null or ${c(t.totalCents)} >= 0)`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Printers and AMS units
// ---------------------------------------------------------------------------

export const printers = sqliteTable(
  "printers",
  {
    id: integer("id").primaryKey(),
    name: text("name").notNull(),
    model: text("model").$type<PrinterModel>().notNull().default("other"),
    serial: text("serial"),
    /** Bambu Cloud device id used by the sync worker's MQTT topic. */
    cloudDeviceId: text("cloud_device_id"),
    notes: text("notes"),
    archivedAt: integer("archived_at", { mode: "timestamp_ms" }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("printers_serial_uq").on(t.serial),
    uniqueIndex("printers_cloud_device_uq").on(t.cloudDeviceId),
    check("printers_name_not_blank", sql`length(trim(${c(t.name)})) > 0`),
    check("printers_model_not_blank", sql`length(trim(${c(t.model)})) > 0`),
  ],
);

/** One AMS / AMS 2 Pro / AMS lite / AMS HT / external holder attached to a printer. */
export const amsUnits = sqliteTable(
  "ams_units",
  {
    id: integer("id").primaryKey(),
    printerId: integer("printer_id")
      .notNull()
      .references(() => printers.id, { onDelete: "cascade" }),
    /** Unit index as the printer reports it (AMS ids 0..n; the external holder uses its own id). */
    unitIndex: integer("unit_index").notNull(),
    kind: text("kind", { enum: AMS_UNIT_KINDS }).notNull(),
    /** Number of trays: 4 for AMS / AMS 2 Pro / AMS lite, 1 for AMS HT and external. */
    trayCount: integer("tray_count").notNull(),
    name: text("name"),
    serial: text("serial"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("ams_units_printer_unit_uq").on(t.printerId, t.unitIndex),
    // Parent key for the composite FK from locations (keeps location.printer_id consistent).
    uniqueIndex("ams_units_id_printer_uq").on(t.id, t.printerId),
    check("ams_units_kind_chk", inList(t.kind, AMS_UNIT_KINDS)),
    check("ams_units_unit_index_chk", sql`${c(t.unitIndex)} >= 0`),
    check("ams_units_tray_count_chk", sql`${c(t.trayCount)} between 1 and 16`),
  ],
);

// ---------------------------------------------------------------------------
// Locations (shelves, dry boxes, AMS slots, ...)
// ---------------------------------------------------------------------------

export const locations = sqliteTable(
  "locations",
  {
    id: integer("id").primaryKey(),
    name: text("name").notNull(),
    type: text("type", { enum: LOCATION_TYPES }).notNull(),
    parentId: integer("parent_id").references((): AnySQLiteColumn => locations.id, { onDelete: "set null" }),
    /** Set for printer-attached slots (denormalized from ams_units for cheap filtering). */
    printerId: integer("printer_id").references(() => printers.id, { onDelete: "cascade" }),
    amsUnitId: integer("ams_unit_id").references(() => amsUnits.id, { onDelete: "cascade" }),
    /** 0-based tray index within the AMS unit. */
    trayIndex: integer("tray_index"),
    /** Manual sort order within a parent. */
    sortOrder: integer("sort_order").notNull().default(0),
    notes: text("notes"),
    archivedAt: integer("archived_at", { mode: "timestamp_ms" }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("locations_ams_tray_uq").on(t.amsUnitId, t.trayIndex),
    index("locations_parent_idx").on(t.parentId),
    index("locations_printer_idx").on(t.printerId),
    index("locations_type_idx").on(t.type),
    foreignKey({
      name: "locations_ams_unit_printer_fk",
      columns: [t.amsUnitId, t.printerId],
      foreignColumns: [amsUnits.id, amsUnits.printerId],
    }).onDelete("cascade"),
    check("locations_name_not_blank", sql`length(trim(${c(t.name)})) > 0`),
    check("locations_type_chk", inList(t.type, LOCATION_TYPES)),
    check("locations_not_own_parent", sql`${c(t.parentId)} is null or ${c(t.parentId)} <> ${c(t.id)}`),
    // A slot is (ams unit, tray index): both or neither.
    check("locations_slot_pair_chk", sql`(${c(t.amsUnitId)} is null) = (${c(t.trayIndex)} is null)`),
    check("locations_tray_index_chk", sql`${c(t.trayIndex)} is null or ${c(t.trayIndex)} >= 0`),
    check("locations_slot_printer_chk", sql`${c(t.amsUnitId)} is null or ${c(t.printerId)} is not null`),
    check("locations_ams_slot_requires_unit", sql`${c(t.type)} <> 'ams_slot' or ${c(t.amsUnitId)} is not null`),
    check(
      "locations_unit_only_for_slots",
      sql`${c(t.amsUnitId)} is null or ${c(t.type)} in ('ams_slot', 'external_holder')`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Spools (physical units)
// ---------------------------------------------------------------------------

export const spools = sqliteTable(
  "spools",
  {
    id: integer("id").primaryKey(),
    /** Human sequence number; S-0042 has seq 42. Allocate with max(seq)+1 inside the insert transaction. */
    seq: integer("seq").notNull(),
    /** "S-0042". Always equals formatSpoolCode(seq) (enforced by CHECK). */
    code: text("code").notNull(),
    productId: integer("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "restrict" }),
    status: text("status", { enum: SPOOL_STATUSES }).notNull().default("sealed"),
    purchaseId: integer("purchase_id").references(() => purchases.id, { onDelete: "set null" }),
    /** What this spool cost, in cents of purchases.currency (or the app currency without a purchase). */
    pricePaidCents: integer("price_paid_cents"),
    orderedAt: integer("ordered_at", { mode: "timestamp_ms" }),
    receivedAt: integer("received_at", { mode: "timestamp_ms" }),
    openedAt: integer("opened_at", { mode: "timestamp_ms" }),
    emptiedAt: integer("emptied_at", { mode: "timestamp_ms" }),
    archivedAt: integer("archived_at", { mode: "timestamp_ms" }),
    /** Net filament grams when new (copied from the product so later product edits don't rewrite history). */
    initialNetG: real("initial_net_g").notNull(),
    remainingG: real("remaining_g").notNull(),
    remainingSource: text("remaining_source", { enum: REMAINING_SOURCES }).notNull().default("estimate"),
    remainingUpdatedAt: integer("remaining_updated_at", { mode: "timestamp_ms" }),
    locationId: integer("location_id").references(() => locations.id, { onDelete: "set null" }),
    /** Last AMS/external slot this spool sat in; kept after it leaves so the app can ask where it went. */
    lastSlotLocationId: integer("last_slot_location_id").references(() => locations.id, { onDelete: "set null" }),
    /** Manufacturer batch / serial number from the label (Bambu support asks for it). */
    batchNumber: text("batch_number"),
    /** RFID tray_uuid from the AMS. Never all zeros (that means "no tag": store null). */
    bambuTrayUuid: text("bambu_tray_uuid"),
    /** RFID chip UID, secondary identifier. */
    tagUid: text("tag_uid"),
    driedAt: integer("dried_at", { mode: "timestamp_ms" }),
    notes: text("notes"),
    labelPrintedAt: integer("label_printed_at", { mode: "timestamp_ms" }),
    /** Household member who made this row (household_members.id); null = the owner or the system. No FK: additive column. */
    createdByMemberId: integer("created_by_member_id"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("spools_seq_uq").on(t.seq),
    uniqueIndex("spools_code_uq").on(t.code),
    uniqueIndex("spools_bambu_tray_uuid_uq").on(t.bambuTrayUuid).where(sql`${c(t.bambuTrayUuid)} is not null`),
    index("spools_status_idx").on(t.status),
    index("spools_product_status_idx").on(t.productId, t.status),
    index("spools_location_idx").on(t.locationId),
    index("spools_last_slot_idx").on(t.lastSlotLocationId),
    index("spools_purchase_idx").on(t.purchaseId),
    index("spools_tag_uid_idx").on(t.tagUid),
    index("spools_unlabeled_idx").on(t.labelPrintedAt),
    check("spools_seq_chk", sql`${c(t.seq)} >= 1`),
    check("spools_code_matches_seq", sql`${c(t.code)} = 'S-' || printf('%04d', ${c(t.seq)})`),
    check("spools_status_chk", inList(t.status, SPOOL_STATUSES)),
    check("spools_remaining_source_chk", inList(t.remainingSource, REMAINING_SOURCES)),
    check("spools_price_chk", sql`${c(t.pricePaidCents)} is null or ${c(t.pricePaidCents)} >= 0`),
    check("spools_initial_net_chk", sql`${c(t.initialNetG)} > 0`),
    check("spools_remaining_chk", sql`${c(t.remainingG)} >= 0`),
    check("spools_archived_has_date", sql`${c(t.status)} <> 'archived' or ${c(t.archivedAt)} is not null`),
    check(
      "spools_tray_uuid_chk",
      sql`${c(t.bambuTrayUuid)} is null or (length(${c(t.bambuTrayUuid)}) > 0 and ${c(t.bambuTrayUuid)} glob '*[^0]*')`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Usage events (every change in remaining weight)
// ---------------------------------------------------------------------------

export const usageEvents = sqliteTable(
  "usage_events",
  {
    id: integer("id").primaryKey(),
    spoolId: integer("spool_id")
      .notNull()
      .references(() => spools.id, { onDelete: "cascade" }),
    occurredAt: integer("occurred_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
    kind: text("kind", { enum: USAGE_EVENT_KINDS }).notNull(),
    /** Change in grams (negative = consumed). */
    gramsDelta: real("grams_delta"),
    /** Absolute remaining grams after this event. */
    remainingG: real("remaining_g"),
    /** Weigh-ins: gross weight on the scale (filament + empty spool). */
    grossG: real("gross_g"),
    /** AMS sync: the tray's `remain` percent (0..100). */
    amsPercent: integer("ams_percent"),
    note: text("note"),
    /** Household member who made this row (household_members.id); null = the owner or the system. No FK: additive column. */
    createdByMemberId: integer("created_by_member_id"),
    /**
     * Phase 5: Bambu task id of the print this event books (slicer-estimate grams from Bambu Cloud,
     * kind "manual", spool remaining_source "estimate"). Null for every other event.
     */
    printTaskId: text("print_task_id"),
    /**
     * Phase 5: true when printer sync wrote this event on its own (a print's grams booked from Bambu
     * Cloud, an "empty" spool the printer reported back in a slot), with nobody pressing anything.
     * created_by_member_id is then null but means "nobody", not the owner, and history reads "from
     * the printer". Null for every event a person made. Nullable on purpose: additive column.
     */
    byPrinter: integer("by_printer", { mode: "boolean" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
  },
  (t) => [
    index("usage_events_spool_time_idx").on(t.spoolId, t.occurredAt),
    index("usage_events_time_idx").on(t.occurredAt),
    check("usage_events_kind_chk", inList(t.kind, USAGE_EVENT_KINDS)),
    check("usage_events_has_amount", sql`${c(t.gramsDelta)} is not null or ${c(t.remainingG)} is not null`),
    check("usage_events_weigh_in_gross", sql`${c(t.kind)} <> 'weigh_in' or ${c(t.grossG)} is not null`),
    check("usage_events_ams_percent_present", sql`${c(t.kind)} <> 'ams_sync' or ${c(t.amsPercent)} is not null`),
    check("usage_events_ams_percent_range", sql`${c(t.amsPercent)} is null or ${c(t.amsPercent)} between 0 and 100`),
    check("usage_events_remaining_chk", sql`${c(t.remainingG)} is null or ${c(t.remainingG)} >= 0`),
    check("usage_events_gross_chk", sql`${c(t.grossG)} is null or ${c(t.grossG)} >= 0`),
  ],
);

// ---------------------------------------------------------------------------
// Reorder rules
// ---------------------------------------------------------------------------

export const reorderRules = sqliteTable(
  "reorder_rules",
  {
    id: integer("id").primaryKey(),
    productId: integer("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    /** Staples fire an alert when sealed stock drops below minSealed or on-hand grams below minGrams. */
    staple: integer("staple", { mode: "boolean" }).notNull().default(true),
    /** Keep at least this many sealed spools; 0 = no sealed-count limit (a grams-only rule). */
    minSealed: integer("min_sealed").notNull().default(1),
    /**
     * Remind me under this many grams on hand (remaining on sealed + open + loaded spools; ordered
     * spools don't count). Null = no grams limit. Validated by setStaple (1 g to 100 kg); no CHECK,
     * so the column is a plain nullable ADD COLUMN without a table rebuild (migration 0010).
     */
    minGrams: real("min_grams"),
    /**
     * Remind me when less than this many days are left at the recent pace (runs-out forecast,
     * src/lib/forecast). Null = off. Validated by setStaple (1 to 365); no CHECK, so the column is a
     * plain nullable ADD COLUMN without a table rebuild.
     */
    minDays: integer("min_days"),
    notes: text("notes"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("reorder_rules_product_uq").on(t.productId),
    index("reorder_rules_staple_idx").on(t.staple),
    check("reorder_rules_min_sealed_chk", sql`${c(t.minSealed)} >= 0`),
  ],
);

// ---------------------------------------------------------------------------
// Staple groups: a rule per filament type + color, whichever brand (migration 0011)
// ---------------------------------------------------------------------------

/**
 * "Any PLA Matte Charcoal, whichever brand: keep 2 sealed / remind me under 500 g." Stock is summed
 * over every non-archived product whose filament type (`filamentType(material, line)`, PLA Matte
 * apart from PLA) and color name match, both folded (`foldText`: case and accents ignored). Colors
 * match by name, never by hex: brands' hexes for the same color differ. Keys are what matching
 * compares; labels are how it reads ("PLA Matte", "Charcoal"), taken from the product it was made
 * from. Independent of `reorder_rules`: a product can have its own rule and be in a group too (two
 * subjects, `product:<id>` and `group:<id>`). Logic: src/lib/inventory/staple-groups.ts.
 */
export const stapleGroups = sqliteTable(
  "staple_groups",
  {
    id: integer("id").primaryKey(),
    /** filamentTypeKey(filamentType(material, line)): "pla matte". */
    typeKey: text("type_key").notNull(),
    /** As shown: "PLA Matte". */
    typeLabel: text("type_label").notNull(),
    /** Folded color name: "charcoal". */
    colorKey: text("color_key").notNull(),
    /** As shown: "Charcoal". */
    colorLabel: text("color_label").notNull(),
    /** Keep at least this many sealed spools across the group; 0 = no sealed-count limit. */
    minSealed: integer("min_sealed").notNull().default(1),
    /** Remind me under this many grams on hand across the group; null = no grams limit. */
    minGrams: real("min_grams"),
    /** Remind me with fewer than this many days left at the group's pace; null = off (no CHECK: plain ADD COLUMN). */
    minDays: integer("min_days"),
    notes: text("notes"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("staple_groups_type_color_uq").on(t.typeKey, t.colorKey),
    check("staple_groups_min_sealed_chk", sql`${c(t.minSealed)} between 0 and 100`),
    check("staple_groups_min_grams_chk", sql`${c(t.minGrams)} is null or (${c(t.minGrams)} >= 1 and ${c(t.minGrams)} <= 100000)`),
    check("staple_groups_keys_chk", sql`length(${c(t.typeKey)}) between 1 and 200 and length(${c(t.colorKey)}) between 1 and 200`),
  ],
);

// ---------------------------------------------------------------------------
// App settings (key / JSON value)
// ---------------------------------------------------------------------------

export const appSettings = sqliteTable(
  "app_settings",
  {
    key: text("key").primaryKey(),
    value: text("value", { mode: "json" }).$type<unknown>().notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs)
      .$onUpdate(() => new Date()),
  },
  (t) => [
    check("app_settings_key_not_blank", sql`length(trim(${c(t.key)})) > 0`),
    check("app_settings_value_json", sql`json_valid(${c(t.value)})`),
  ],
);

/** Known settings and their value shapes. Missing rows fall back to DEFAULT_APP_SETTINGS. */
export interface AppSettingValues {
  /** ISO 4217 code for prices. */
  currency: string;
  /** Sticky default vendor on the confirm sheet. */
  default_vendor: string;
  /** Selected letter-size label sheet layout id (src/lib/labels/templates.ts); null = the default (Avery 5160). */
  label_template: string | null;
  /** Last-used values the confirm sheet pre-fills. */
  sticky_defaults: { locationId?: number; vendor?: string };
  /** Label printer calibration in mm (x: + moves right, y: + moves down), clamped to ±6 in 0.25 steps. */
  label_nudge_mm: { x: number; y: number };
  /** Next free cell (0-based) on a partly used sheet of this template; null = start a new sheet. */
  label_next_cell: { templateId: string; index: number } | null;
  /**
   * Catalog GTINs (canonical, as stored in catalog_gtins) the owner found on both a spool box and a
   * refill box although the catalog doesn't say so. Treated like a catalog format conflict: never
   * pinned to one packaging, every scan asks Spool or Refill.
   */
  catalog_both_packaging_gtins: string[];
  /**
   * How the owner is named in attribution ("by the owner") and on invite pages. Owner-only to change
   * (Settings > People). Default "Owner".
   */
  owner_display_name: string;
  /** Label photo parsing (Phase 4) on/off. Off = the photo button explains it is turned off. */
  label_photo_enabled: boolean;
  /** Translate print names in other languages to English (shares the label photo key, cap and log). */
  translate_enabled: boolean;
  /**
   * Hard monthly cap on the estimated Claude spend for label photos, integer US cents (default
   * 5000 = $50, the owner 2026-12-12). Month = calendar month in UTC. 100..50000.
   */
  label_photo_monthly_cap_cents: number;
  /**
   * Which alert groups go to web push and to Discord (Phase 6; owner-only in Settings › Alerts). The
   * in-app list and badge always show every alert. Default: everything on, except print-done
   * notifications, run-out warnings, the weekly summary and sale alerts on Discord (off).
   */
  alert_routes: AlertRoutes;
  /**
   * Weekly summary (src/lib/weekly-summary): the day (0 = Sunday ... 6 = Saturday) and hour (0-23)
   * it is sent, in the server's local time (TZ). Default Sunday 18:00. Owner-only (Settings › Alerts).
   */
  weekly_summary: WeeklySummarySchedule;
  /**
   * Drying log: days an open or loaded spool may go without drying before it is flagged "Open N days,
   * not dried". SPOOLROOM's own default for every type (30), plus optional per-type overrides keyed
   * by the filament type's display name ("PETG HF"; matched case- and accent-insensitively). No
   * manufacturer figures. Owner-only to change (Settings › Drying).
   */
  drying_open_days: DryingOpenDays;
}

export interface WeeklySummarySchedule {
  day: number;
  hour: number;
}

export interface DryingOpenDays {
  defaultDays: number;
  byType: Record<string, number>;
}

/**
 * Alert groups: stock (staples, hotends / plates), sync (Bambu sign-in, the sync worker), spend
 * (label-photo cap), drying (time is up), and the print-done notifications (src/lib/print-notify:
 * a print finished / failed or was cancelled; notifications only, never an alert row or a badge), the
 * run-out warning (src/lib/print-notify/runout*.ts: a running print may need more than its spool has
 * left; a notification only), the weekly summary (src/lib/weekly-summary; a notification only as well) and
 * sale alerts (src/lib/sale-watch: a watched staple dropped in price or came back in stock; a notification only).
 */
export const ALERT_GROUPS = ["stock", "sync", "spend", "drying", "print_done", "print_failed", "print_runout", "weekly", "sale"] as const;
export type AlertGroup = (typeof ALERT_GROUPS)[number];
/** Outside channels the owner can switch per group (the in-app badge is always on). */
export const ALERT_CHANNELS = ["push", "discord"] as const;
export type AlertChannel = (typeof ALERT_CHANNELS)[number];
export type AlertRoutes = Record<AlertChannel, Record<AlertGroup, boolean>>;
export type AppSettingKey = keyof AppSettingValues;

export const DEFAULT_APP_SETTINGS: AppSettingValues = {
  currency: "USD",
  default_vendor: "Bambu Lab store",
  label_template: null,
  sticky_defaults: {},
  label_nudge_mm: { x: 0, y: 0 },
  label_next_cell: null,
  catalog_both_packaging_gtins: [],
  label_photo_enabled: true,
  translate_enabled: true,
  label_photo_monthly_cap_cents: 5000,
  owner_display_name: "Owner",
  alert_routes: {
    // Print-done notifications: push on, Discord off until the owner turns it on.
    // Run-out warnings, the weekly summary and sale alerts: push on, Discord off as well.
    push: { stock: true, sync: true, spend: true, drying: true, print_done: true, print_failed: true, print_runout: true, weekly: true, sale: true },
    discord: { stock: true, sync: true, spend: true, drying: true, print_done: false, print_failed: false, print_runout: false, weekly: false, sale: false },
  },
  drying_open_days: { defaultDays: 30, byType: {} },
  weekly_summary: { day: 0, hour: 18 },
};

// ---------------------------------------------------------------------------
// Relations
// ---------------------------------------------------------------------------

export const brandsRelations = relations(brands, ({ many }) => ({
  products: many(products),
}));

export const productsRelations = relations(products, ({ one, many }) => ({
  brand: one(brands, { fields: [products.brandId], references: [brands.id] }),
  barcodes: many(barcodes),
  spools: many(spools),
  reorderRule: one(reorderRules, { fields: [products.id], references: [reorderRules.productId] }),
}));

export const barcodesRelations = relations(barcodes, ({ one }) => ({
  product: one(products, { fields: [barcodes.productId], references: [products.id] }),
}));

export const purchasesRelations = relations(purchases, ({ many }) => ({
  spools: many(spools),
}));

export const printersRelations = relations(printers, ({ many }) => ({
  amsUnits: many(amsUnits),
  locations: many(locations),
}));

export const amsUnitsRelations = relations(amsUnits, ({ one, many }) => ({
  printer: one(printers, { fields: [amsUnits.printerId], references: [printers.id] }),
  slots: many(locations),
}));

export const locationsRelations = relations(locations, ({ one, many }) => ({
  parent: one(locations, {
    fields: [locations.parentId],
    references: [locations.id],
    relationName: "location_parent",
  }),
  children: many(locations, { relationName: "location_parent" }),
  printer: one(printers, { fields: [locations.printerId], references: [printers.id] }),
  amsUnit: one(amsUnits, { fields: [locations.amsUnitId], references: [amsUnits.id] }),
  spools: many(spools, { relationName: "spool_location" }),
  lastSlotSpools: many(spools, { relationName: "spool_last_slot" }),
}));

export const spoolsRelations = relations(spools, ({ one, many }) => ({
  product: one(products, { fields: [spools.productId], references: [products.id] }),
  purchase: one(purchases, { fields: [spools.purchaseId], references: [purchases.id] }),
  location: one(locations, {
    fields: [spools.locationId],
    references: [locations.id],
    relationName: "spool_location",
  }),
  lastSlotLocation: one(locations, {
    fields: [spools.lastSlotLocationId],
    references: [locations.id],
    relationName: "spool_last_slot",
  }),
  usageEvents: many(usageEvents),
}));

export const usageEventsRelations = relations(usageEvents, ({ one }) => ({
  spool: one(spools, { fields: [usageEvents.spoolId], references: [spools.id] }),
}));

export const reorderRulesRelations = relations(reorderRules, ({ one }) => ({
  product: one(products, { fields: [reorderRules.productId], references: [products.id] }),
}));

// ---------------------------------------------------------------------------
// Inferred row types
// ---------------------------------------------------------------------------

export type Brand = typeof brands.$inferSelect;
export type NewBrand = typeof brands.$inferInsert;
export type Product = typeof products.$inferSelect;
export type NewProduct = typeof products.$inferInsert;
export type Barcode = typeof barcodes.$inferSelect;
export type NewBarcode = typeof barcodes.$inferInsert;
export type Purchase = typeof purchases.$inferSelect;
export type NewPurchase = typeof purchases.$inferInsert;
export type Printer = typeof printers.$inferSelect;
export type NewPrinter = typeof printers.$inferInsert;
export type AmsUnit = typeof amsUnits.$inferSelect;
export type NewAmsUnit = typeof amsUnits.$inferInsert;
export type Location = typeof locations.$inferSelect;
export type NewLocation = typeof locations.$inferInsert;
export type Spool = typeof spools.$inferSelect;
export type NewSpool = typeof spools.$inferInsert;
export type UsageEvent = typeof usageEvents.$inferSelect;
export type NewUsageEvent = typeof usageEvents.$inferInsert;
export type ReorderRule = typeof reorderRules.$inferSelect;
export type NewReorderRule = typeof reorderRules.$inferInsert;
export type StapleGroup = typeof stapleGroups.$inferSelect;
export type NewStapleGroup = typeof stapleGroups.$inferInsert;
export type AppSetting = typeof appSettings.$inferSelect;
export type NewAppSetting = typeof appSettings.$inferInsert;
