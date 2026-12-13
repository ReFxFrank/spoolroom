/**
 * Accessories (hotends / nozzles and build plates) and maintenance reminders (the owner, 2026-12-12).
 *
 * - accessories: one row per physical hotend or build plate, so each can carry its own print hours.
 *   It is either in stock (location_id, may be null = "no place set") or installed on a printer
 *   (installed_printer_id; at most one hotend and one build plate per printer), never both.
 *   Archived = retired, kept on record (never hard-deleted while it has history).
 * - accessory_installs: install periods (installed_at .. removed_at). An accessory's print hours are
 *   its start_hours plus the printer's recorded print time inside those periods.
 * - accessory_stock_rules: "tell me when I have fewer than N spare 0.4 mm hardened steel hotends".
 *   spec_key is the kind plus its spec ("hotend:0.4:hardened_steel", "build_plate:textured_pei").
 * - printer_maintenance: per printer, hours it had printed before SPOOLROOM recorded its prints.
 * - maintenance_tasks: a job with an interval in print hours, on a printer or on one accessory.
 *   SPOOLROOM's suggested jobs carry suggestion_key (idempotent) and source "suggested".
 * - maintenance_log: who did which job when ("by <name>"), with the hours since it was last done.
 * - printer_nozzle_reports: the nozzle each printer reports over MQTT (print.nozzle_diameter /
 *   nozzle_type, device.nozzle.info[]), per serial and extruder. Printer sync state, keyed by serial
 *   like the printer_sync_* tables, so it stays out of the JSON backup.
 *
 * Timestamps here are plain epoch-ms integers (they are compared with printer_sync_print_jobs
 * start/end times). Hours are REAL. Enums come from the `as const` arrays below (TS, zod, CHECK).
 * Migrations stay additive (CREATE TABLE / CREATE INDEX only).
 */
import { sql, type SQL } from "drizzle-orm";
import {
  check,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from "drizzle-orm/sqlite-core";
import { locations, printers } from "./inventory";

export const ACCESSORY_KINDS = ["hotend", "build_plate"] as const;
export type AccessoryKind = (typeof ACCESSORY_KINDS)[number];

/** Nozzle sizes the owner uses (mm). */
export const NOZZLE_DIAMETERS = [0.2, 0.4, 0.6, 0.8] as const;
export type NozzleDiameter = (typeof NOZZLE_DIAMETERS)[number];

export const NOZZLE_MATERIALS = ["stainless_steel", "hardened_steel", "other"] as const;
export type NozzleMaterial = (typeof NOZZLE_MATERIALS)[number];

/** Cool plate includes Bambu's Cool Plate SuperTack. */
export const PLATE_TYPES = ["textured_pei", "smooth_pei", "cool_plate", "engineering_plate", "other"] as const;
export type PlateType = (typeof PLATE_TYPES)[number];

export const MAINTENANCE_TASK_SOURCES = ["suggested", "custom"] as const;
export type MaintenanceTaskSource = (typeof MAINTENANCE_TASK_SOURCES)[number];

/** Upper bound for any hours figure (about 11 years of printing around the clock). */
export const MAX_HOURS = 100_000;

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

function inNumbers(column: AnySQLiteColumn, values: readonly number[]): SQL {
  for (const v of values) if (!Number.isFinite(v)) throw new Error(`Unsafe number literal: ${v}`);
  return sql`${c(column)} in (${sql.raw(values.join(", "))})`;
}

function hoursCheck(column: AnySQLiteColumn): SQL {
  return sql`${c(column)} >= 0 and ${c(column)} <= ${sql.raw(String(MAX_HOURS))}`;
}

// ---------------------------------------------------------------------------
// Accessories
// ---------------------------------------------------------------------------

export const accessories = sqliteTable(
  "accessories",
  {
    id: integer("id").primaryKey(),
    kind: text("kind", { enum: ACCESSORY_KINDS }).notNull(),
    /** Optional name to tell identical items apart ("Spare 1", "The one from the P1S box"). */
    label: text("label"),
    /** Hotends only: 0.2 / 0.4 / 0.6 / 0.8. */
    nozzleDiameterMm: real("nozzle_diameter_mm"),
    /** Hotends only. */
    nozzleMaterial: text("nozzle_material", { enum: NOZZLE_MATERIALS }),
    /** Build plates only. */
    plateType: text("plate_type", { enum: PLATE_TYPES }),
    /** Printer models it fits ("P1S", "P2S"); empty = not set. */
    fitsModels: text("fits_models", { mode: "json" }).$type<string[]>().notNull().default(sql`'[]'`),
    /** Where it is stored while not installed. */
    locationId: integer("location_id").references(() => locations.id, { onDelete: "set null" }),
    /** The printer it is installed on (mirrors the open accessory_installs row). */
    installedPrinterId: integer("installed_printer_id").references(() => printers.id, { onDelete: "set null" }),
    /** Print hours it had before SPOOLROOM tracked it (the owner's rough guess). */
    startHours: real("start_hours").notNull().default(0),
    notes: text("notes"),
    /**
     * The build plate / hotend catalog row it was picked from (accessory_catalog_items.ref; text, no
     * FK, so a rebuilt seed or a restored backup keeps the link). Null = entered by hand.
     */
    catalogRef: text("catalog_ref"),
    archivedAt: integer("archived_at"),
    /** Household member who added it; null = the owner. */
    createdByMemberId: integer("created_by_member_id"),
    createdAt: integer("created_at").notNull().default(nowMs),
    updatedAt: integer("updated_at").notNull().default(nowMs),
  },
  (t) => [
    uniqueIndex("accessories_installed_uq").on(t.installedPrinterId, t.kind).where(sql`${c(t.installedPrinterId)} is not null`),
    index("accessories_kind_idx").on(t.kind, t.archivedAt),
    index("accessories_location_idx").on(t.locationId),
    check("accessories_kind_chk", inList(t.kind, ACCESSORY_KINDS)),
    check(
      "accessories_hotend_chk",
      sql`${c(t.kind)} <> 'hotend' or (${c(t.nozzleDiameterMm)} is not null and ${c(t.nozzleMaterial)} is not null and ${inNumbers(t.nozzleDiameterMm, NOZZLE_DIAMETERS)} and ${inList(t.nozzleMaterial, NOZZLE_MATERIALS)} and ${c(t.plateType)} is null)`,
    ),
    check(
      "accessories_plate_chk",
      sql`${c(t.kind)} <> 'build_plate' or (${c(t.plateType)} is not null and ${inList(t.plateType, PLATE_TYPES)} and ${c(t.nozzleDiameterMm)} is null and ${c(t.nozzleMaterial)} is null)`,
    ),
    check("accessories_label_chk", sql`${c(t.label)} is null or length(trim(${c(t.label)})) between 1 and 80`),
    check("accessories_fits_json", sql`json_valid(${c(t.fitsModels)}) and json_type(${c(t.fitsModels)}) = 'array'`),
    check("accessories_start_hours_chk", hoursCheck(t.startHours)),
    check("accessories_installed_or_stored", sql`${c(t.installedPrinterId)} is null or ${c(t.locationId)} is null`),
    check("accessories_archived_not_installed", sql`${c(t.archivedAt)} is null or ${c(t.installedPrinterId)} is null`),
  ],
);

export const accessoryInstalls = sqliteTable(
  "accessory_installs",
  {
    id: integer("id").primaryKey(),
    accessoryId: integer("accessory_id")
      .notNull()
      .references(() => accessories.id, { onDelete: "cascade" }),
    printerId: integer("printer_id")
      .notNull()
      .references(() => printers.id, { onDelete: "cascade" }),
    installedAt: integer("installed_at").notNull(),
    removedAt: integer("removed_at"),
    installedByMemberId: integer("installed_by_member_id"),
    removedByMemberId: integer("removed_by_member_id"),
    createdAt: integer("created_at").notNull().default(nowMs),
  },
  (t) => [
    uniqueIndex("accessory_installs_open_uq").on(t.accessoryId).where(sql`${c(t.removedAt)} is null`),
    index("accessory_installs_accessory_idx").on(t.accessoryId, t.installedAt),
    index("accessory_installs_printer_idx").on(t.printerId, t.installedAt),
    check("accessory_installs_period_chk", sql`${c(t.removedAt)} is null or ${c(t.removedAt)} >= ${c(t.installedAt)}`),
  ],
);

export const accessoryStockRules = sqliteTable(
  "accessory_stock_rules",
  {
    id: integer("id").primaryKey(),
    /** "hotend:0.4:hardened_steel" or "build_plate:textured_pei" (src/lib/accessories/spec.ts). */
    specKey: text("spec_key").notNull(),
    kind: text("kind", { enum: ACCESSORY_KINDS }).notNull(),
    nozzleDiameterMm: real("nozzle_diameter_mm"),
    nozzleMaterial: text("nozzle_material", { enum: NOZZLE_MATERIALS }),
    plateType: text("plate_type", { enum: PLATE_TYPES }),
    /** Alert when fewer spares than this are in stock (not installed, not archived). */
    minInStock: integer("min_in_stock").notNull().default(1),
    createdAt: integer("created_at").notNull().default(nowMs),
    updatedAt: integer("updated_at").notNull().default(nowMs),
  },
  (t) => [
    uniqueIndex("accessory_stock_rules_spec_uq").on(t.specKey),
    check("accessory_stock_rules_kind_chk", inList(t.kind, ACCESSORY_KINDS)),
    check("accessory_stock_rules_min_chk", sql`${c(t.minInStock)} between 0 and 999`),
    check("accessory_stock_rules_spec_chk", sql`length(${c(t.specKey)}) between 3 and 80`),
  ],
);

// ---------------------------------------------------------------------------
// Maintenance
// ---------------------------------------------------------------------------

export const printerMaintenance = sqliteTable(
  "printer_maintenance",
  {
    printerId: integer("printer_id")
      .primaryKey()
      .references(() => printers.id, { onDelete: "cascade" }),
    /** Print hours before SPOOLROOM recorded this printer's prints (the owner's rough figure). */
    startHours: real("start_hours").notNull().default(0),
    updatedAt: integer("updated_at").notNull().default(nowMs),
  },
  (t) => [check("printer_maintenance_start_hours_chk", hoursCheck(t.startHours))],
);

export const maintenanceTasks = sqliteTable(
  "maintenance_tasks",
  {
    id: integer("id").primaryKey(),
    printerId: integer("printer_id").references(() => printers.id, { onDelete: "cascade" }),
    accessoryId: integer("accessory_id").references(() => accessories.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    /** Every this many print hours. */
    intervalHours: real("interval_hours").notNull(),
    /** Hours already used toward the job at baseline_at (the owner's figure; 0 = just done). */
    hoursAtBaseline: real("hours_at_baseline").notNull().default(0),
    /** When counting started (creation, or when the owner last corrected "hours since last done"). */
    baselineAt: integer("baseline_at").notNull(),
    source: text("source", { enum: MAINTENANCE_TASK_SOURCES }).notNull().default("custom"),
    /** Which SPOOLROOM suggestion this came from (one per printer), else null. */
    suggestionKey: text("suggestion_key"),
    notes: text("notes"),
    archivedAt: integer("archived_at"),
    createdByMemberId: integer("created_by_member_id"),
    createdAt: integer("created_at").notNull().default(nowMs),
    updatedAt: integer("updated_at").notNull().default(nowMs),
  },
  (t) => [
    uniqueIndex("maintenance_tasks_suggestion_uq")
      .on(t.printerId, t.suggestionKey)
      .where(sql`${c(t.printerId)} is not null and ${c(t.suggestionKey)} is not null`),
    index("maintenance_tasks_printer_idx").on(t.printerId),
    index("maintenance_tasks_accessory_idx").on(t.accessoryId),
    check("maintenance_tasks_one_target", sql`(${c(t.printerId)} is null) <> (${c(t.accessoryId)} is null)`),
    check("maintenance_tasks_title_chk", sql`length(trim(${c(t.title)})) between 1 and 120`),
    check("maintenance_tasks_interval_chk", sql`${c(t.intervalHours)} > 0 and ${c(t.intervalHours)} <= ${sql.raw(String(MAX_HOURS))}`),
    check("maintenance_tasks_baseline_chk", hoursCheck(t.hoursAtBaseline)),
    check("maintenance_tasks_source_chk", inList(t.source, MAINTENANCE_TASK_SOURCES)),
  ],
);

export const maintenanceLog = sqliteTable(
  "maintenance_log",
  {
    id: integer("id").primaryKey(),
    taskId: integer("task_id").references(() => maintenanceTasks.id, { onDelete: "set null" }),
    printerId: integer("printer_id").references(() => printers.id, { onDelete: "set null" }),
    accessoryId: integer("accessory_id").references(() => accessories.id, { onDelete: "set null" }),
    /** The job's title when it was done (kept if the job is renamed or archived). */
    title: text("title").notNull(),
    doneAt: integer("done_at").notNull(),
    /** Print hours since it was last done, at the time it was done. */
    hoursSinceLast: real("hours_since_last"),
    note: text("note"),
    /** Household member who did it; null = the owner. */
    createdByMemberId: integer("created_by_member_id"),
    createdAt: integer("created_at").notNull().default(nowMs),
  },
  (t) => [
    index("maintenance_log_task_idx").on(t.taskId, t.doneAt),
    index("maintenance_log_done_idx").on(t.doneAt),
    check("maintenance_log_title_chk", sql`length(trim(${c(t.title)})) between 1 and 120`),
    check("maintenance_log_hours_chk", sql`${c(t.hoursSinceLast)} is null or ${hoursCheck(t.hoursSinceLast)}`),
  ],
);

// ---------------------------------------------------------------------------
// Nozzle reported by the printer (printer sync)
// ---------------------------------------------------------------------------

export const printerNozzleReports = sqliteTable(
  "printer_nozzle_reports",
  {
    serial: text("serial").notNull(),
    /** Extruder / nozzle id (0 on single-nozzle printers). */
    extruder: integer("extruder").notNull(),
    diameterMm: real("diameter_mm"),
    /** Normalized material (NOZZLE_MATERIALS), null when the printer didn't say or it isn't known. */
    material: text("material", { enum: NOZZLE_MATERIALS }),
    /** The type exactly as reported ("hardened_steel", "HS01"), for display and later parsing. */
    rawType: text("raw_type"),
    reportedAt: integer("reported_at").notNull(),
    /** The report + installed hotend combination the owner said "keep as is" to. */
    dismissedSignature: text("dismissed_signature"),
  },
  (t) => [
    primaryKey({ columns: [t.serial, t.extruder] }),
    check("printer_nozzle_reports_extruder_chk", sql`${c(t.extruder)} between 0 and 15`),
    check("printer_nozzle_reports_material_chk", sql`${c(t.material)} is null or ${inList(t.material, NOZZLE_MATERIALS)}`),
    check("printer_nozzle_reports_diameter_chk", sql`${c(t.diameterMm)} is null or (${c(t.diameterMm)} > 0 and ${c(t.diameterMm)} < 5)`),
    check("printer_nozzle_reports_raw_type_chk", sql`${c(t.rawType)} is null or length(${c(t.rawType)}) <= 40`),
  ],
);

export type AccessoryRow = typeof accessories.$inferSelect;
export type AccessoryInstallRow = typeof accessoryInstalls.$inferSelect;
export type AccessoryStockRuleRow = typeof accessoryStockRules.$inferSelect;
export type MaintenanceTaskRow = typeof maintenanceTasks.$inferSelect;
export type MaintenanceLogRow = typeof maintenanceLog.$inferSelect;
export type PrinterNozzleReportRow = typeof printerNozzleReports.$inferSelect;
