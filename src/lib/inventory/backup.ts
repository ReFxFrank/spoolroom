/**
 * JSON backup and restore of the inventory tables.
 *
 * Format (BACKUP_FORMAT / BACKUP_VERSION): every column of every row of every inventory table,
 * as raw database values (integers for timestamps and booleans, REAL grams, JSON columns parsed),
 * ordered by primary key. Auth tables are never exported or touched.
 *
 * Restore runs in one IMMEDIATE transaction: delete every inventory table (children first), insert
 * every row with its original id (FK checks deferred to the end), then PRAGMA foreign_key_check;
 * any problem throws and rolls back, leaving the data as it was.
 */
import "server-only";
import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import { getTableConfig, type SQLiteColumn, type SQLiteTable } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import {
  amsUnits,
  appSettings,
  barcodes,
  brands,
  locations,
  printers,
  products,
  purchases,
  reorderRules,
  spools,
  stapleGroups,
  usageEvents,
} from "@/db/schema/inventory";
import {
  accessories,
  accessoryInstalls,
  accessoryStockRules,
  maintenanceLog,
  maintenanceTasks,
  printerMaintenance,
} from "@/db/schema/accessories";
import { shoppingItems } from "@/db/schema/shopping";
import { itemPictures } from "@/db/schema/pictures";
import { dryingSessions, dryingSessionSpools } from "@/db/schema/drying";
import { printQueueItems } from "@/db/schema/print-queue";
import type { Db } from "./db";
import { InventoryError } from "./errors";
import { isHttpUrl } from "@/lib/safe-url";
import { detachPrinterSyncFromInventory } from "@/lib/printer-sync/restore";

export const BACKUP_FORMAT = "spoolroom-backup";
export const BACKUP_VERSION = 1;

/** Inventory tables in parent-before-child order (insert order; deletes run in reverse). */
export const BACKUP_TABLES = [
  "brands",
  "products",
  "barcodes",
  "purchases",
  "printers",
  "ams_units",
  "locations",
  "spools",
  "usage_events",
  "reorder_rules",
  "app_settings",
  // Accessories and maintenance (0006). Older backups don't have them: they restore as empty.
  "accessories",
  "accessory_installs",
  "accessory_stock_rules",
  "printer_maintenance",
  "maintenance_tasks",
  "maintenance_log",
  // Shopping list (0007, Phase 6). Older backups don't have it: it restores as empty. Alerts, push
  // devices and the Discord webhook (alert_config) are never in the JSON backup.
  "shopping_items",
  // Pictures (0008): which picture each product / hotend / plate has, the owner's own included. The
  // image files are not in the JSON backup (the ops photos archive keeps the own ones; official
  // ones are fetched again). The catalog table (accessory_catalog_items) is seeded, not backed up.
  "item_pictures",
  // Drying log (0011): the owner's own history of drying sessions and the spools in each. Older backups
  // don't have them: they restore as empty (the spools' dried_at dates come back with the spools).
  "drying_sessions",
  "drying_session_spools",
  // Any-brand staples (0014): a rule per filament type + color. Older backups restore it as empty.
  "staple_groups",
  // Print queue (0021): the owner's plan of models to print next (a model key, no link to print jobs).
  // Older backups restore it as empty.
  "print_queue_items",
] as const;
export type BackupTableName = (typeof BACKUP_TABLES)[number];

const TABLES: Record<BackupTableName, SQLiteTable> = {
  brands,
  products,
  barcodes,
  purchases,
  printers,
  ams_units: amsUnits,
  locations,
  spools,
  usage_events: usageEvents,
  reorder_rules: reorderRules,
  app_settings: appSettings,
  accessories,
  accessory_installs: accessoryInstalls,
  accessory_stock_rules: accessoryStockRules,
  printer_maintenance: printerMaintenance,
  maintenance_tasks: maintenanceTasks,
  maintenance_log: maintenanceLog,
  shopping_items: shoppingItems,
  item_pictures: itemPictures,
  drying_sessions: dryingSessions,
  drying_session_spools: dryingSessionSpools,
  staple_groups: stapleGroups,
  print_queue_items: printQueueItems,
};

/** Tables added after backup format v1 shipped: a backup without them restores them as empty. */
const LATER_TABLES: ReadonlySet<BackupTableName> = new Set([
  "accessories",
  "accessory_installs",
  "accessory_stock_rules",
  "printer_maintenance",
  "maintenance_tasks",
  "maintenance_log",
  "shopping_items",
  "item_pictures",
  "drying_sessions",
  "drying_session_spools",
  "staple_groups",
  "print_queue_items",
]);

/** Hard limits for an uploaded backup (well above any real collection). */
export const BACKUP_LIMITS = {
  rowsPerTable: 200_000,
  textLength: 100_000,
  jsonLength: 100_000,
} as const;

export type BackupRow = Record<string, string | number | null | unknown[] | Record<string, unknown>>;

export interface Backup {
  format: typeof BACKUP_FORMAT;
  version: typeof BACKUP_VERSION;
  /** ISO 8601. */
  exportedAt: string;
  app: "SPOOLROOM";
  /** Latest applied drizzle migration (tag when known, else its hash), or null. */
  migration: string | null;
  tables: Record<BackupTableName, BackupRow[]>;
}

export type BackupCounts = Record<BackupTableName, number>;

// ---------------------------------------------------------------------------
// Column metadata (derived from the Drizzle schema so it can't drift)
// ---------------------------------------------------------------------------

type ColumnKind = "integer" | "real" | "text" | "json";

interface ColumnMeta {
  name: string;
  kind: ColumnKind;
  notNull: boolean;
  hasDefault: boolean;
  primary: boolean;
}

interface TableMeta {
  name: BackupTableName;
  columns: ColumnMeta[];
  primaryKey: string;
}

function columnKind(col: SQLiteColumn): ColumnKind {
  if (col.columnType === "SQLiteTextJson") return "json";
  const sqlType = col.getSQLType().toLowerCase();
  if (sqlType.startsWith("integer")) return "integer";
  if (sqlType.startsWith("real")) return "real";
  return "text";
}

let metaCache: Record<BackupTableName, TableMeta> | null = null;

export function backupTableMeta(): Record<BackupTableName, TableMeta> {
  if (metaCache) return metaCache;
  const out = {} as Record<BackupTableName, TableMeta>;
  for (const name of BACKUP_TABLES) {
    const config = getTableConfig(TABLES[name]);
    const columns = config.columns.map((c) => ({
      name: c.name,
      kind: columnKind(c),
      notNull: c.notNull,
      hasDefault: c.hasDefault,
      primary: c.primary,
    }));
    const pk = columns.find((c) => c.primary);
    if (!pk) throw new Error(`Backup: table ${name} has no single-column primary key`);
    out[name] = { name, columns, primaryKey: pk.name };
  }
  metaCache = out;
  return out;
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/** The better-sqlite3 handle behind a Drizzle db (drizzle() attaches it as $client). */
function rawClient(db: Db): Database.Database {
  const client = (db as Db & { $client?: Database.Database }).$client;
  if (!client || typeof client.prepare !== "function") throw new Error("Backup needs a better-sqlite3 Drizzle database");
  return client;
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

/** Latest applied migration: its tag from drizzle/meta/_journal.json when found, else its hash. */
export function currentMigration(db: Db): string | null {
  const sqlite = rawClient(db);
  let row: { hash: string; created_at: number } | undefined;
  try {
    row = sqlite.prepare("select hash, created_at from __drizzle_migrations order by created_at desc, id desc limit 1").get() as
      | { hash: string; created_at: number }
      | undefined;
  } catch {
    return null; // no migrations table (schema created some other way)
  }
  if (!row) return null;
  try {
    const journal = JSON.parse(fs.readFileSync(path.join(process.cwd(), "drizzle", "meta", "_journal.json"), "utf8")) as {
      entries: { when: number; tag: string }[];
    };
    const entry = journal.entries.find((e) => Number(e.when) === Number(row!.created_at));
    if (entry) return entry.tag;
  } catch {
    // journal not shipped: fall back to the hash
  }
  return row.hash;
}

export function exportBackup(db: Db, now: Date = new Date()): Backup {
  const sqlite = rawClient(db);
  const meta = backupTableMeta();
  const read = sqlite.transaction(() => {
    const tables = {} as Record<BackupTableName, BackupRow[]>;
    for (const name of BACKUP_TABLES) {
      const t = meta[name];
      const cols = t.columns.map((c) => quoteIdent(c.name)).join(", ");
      const rows = sqlite
        .prepare(`select ${cols} from ${quoteIdent(name)} order by ${quoteIdent(t.primaryKey)}`)
        .all() as Record<string, unknown>[];
      const jsonCols = t.columns.filter((c) => c.kind === "json").map((c) => c.name);
      tables[name] = rows.map((row) => {
        for (const c of jsonCols) {
          const v = row[c];
          if (typeof v === "string") row[c] = JSON.parse(v);
        }
        return row as BackupRow;
      });
    }
    return tables;
  });
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: now.toISOString(),
    app: "SPOOLROOM",
    migration: currentMigration(db),
    tables: read(),
  };
}

export function backupCounts(backup: Pick<Backup, "tables">): BackupCounts {
  return Object.fromEntries(BACKUP_TABLES.map((t) => [t, backup.tables[t].length])) as BackupCounts;
}

// ---------------------------------------------------------------------------
// Parse / validate
// ---------------------------------------------------------------------------

function valueSchema(col: ColumnMeta): z.ZodType {
  let base: z.ZodType;
  switch (col.kind) {
    case "integer":
      base = z.number().int().refine(Number.isSafeInteger, "integer out of range");
      break;
    case "real":
      base = z.number().refine(Number.isFinite, "not a finite number");
      break;
    case "text":
      base = z.string().max(BACKUP_LIMITS.textLength);
      break;
    case "json":
      // JSON null is a valid value of a NOT NULL json column (stored as the text 'null').
      base = z
        .unknown()
        .refine((v) => v !== undefined, "JSON value missing")
        .refine((v) => {
          try {
            return JSON.stringify(v).length <= BACKUP_LIMITS.jsonLength;
          } catch {
            return false;
          }
        }, "JSON value too large or not serializable");
      break;
  }
  const nullable = col.notNull || col.kind === "json" ? base : base.nullable();
  // Columns with a default or that accept null may be missing (backups from an older schema).
  return col.hasDefault || !col.notNull ? nullable.optional() : nullable;
}

/** Text columns holding web addresses that the app renders as links. */
const URL_COLUMNS: readonly (readonly [BackupTableName, string])[] = [
  ["brands", "website"],
  ["brands", "source_url"],
  ["products", "store_url"],
  ["products", "source_url"],
  ["shopping_items", "store_url"],
  ["item_pictures", "page_url"],
  ["item_pictures", "image_url"],
];

let backupSchemaCache: z.ZodType<Backup> | null = null;

function backupSchema(): z.ZodType<Backup> {
  if (backupSchemaCache) return backupSchemaCache;
  const meta = backupTableMeta();
  const tableShapes = Object.fromEntries(
    BACKUP_TABLES.map((name) => {
      const shape = Object.fromEntries(meta[name].columns.map((c) => [c.name, valueSchema(c)]));
      const rows = z.array(z.strictObject(shape)).max(BACKUP_LIMITS.rowsPerTable);
      return [name, LATER_TABLES.has(name) ? rows.optional().default([]) : rows];
    }),
  );
  backupSchemaCache = z.object({
    format: z.literal(BACKUP_FORMAT),
    version: z.literal(BACKUP_VERSION),
    exportedAt: z.string().max(64),
    app: z.literal("SPOOLROOM"),
    migration: z.string().max(200).nullable(),
    tables: z.strictObject(tableShapes),
  }) as unknown as z.ZodType<Backup>;
  return backupSchemaCache;
}

/** Validates an uploaded backup (already JSON.parse'd). Throws InventoryError("invalid") with a readable reason. */
export function parseBackup(json: unknown): Backup {
  if (!json || typeof json !== "object") throw new InventoryError("invalid", "That file isn't a SPOOLROOM backup.");
  const head = json as { format?: unknown; version?: unknown };
  if (head.format !== BACKUP_FORMAT) throw new InventoryError("invalid", "That file isn't a SPOOLROOM backup.");
  if (head.version !== BACKUP_VERSION) {
    throw new InventoryError(
      "invalid",
      `This backup is format version ${String(head.version)}; this SPOOLROOM reads version ${BACKUP_VERSION}.`,
    );
  }
  const result = backupSchema().safeParse(json);
  if (!result.success) {
    const issue = result.error.issues[0];
    const where = issue?.path.join(".") ?? "";
    throw new InventoryError("invalid", `The backup is damaged or incomplete (${where}: ${issue?.message ?? "invalid"}).`);
  }
  const backup = result.data;
  // Web addresses must be http(s), the same rule as the forms (renderers check again).
  for (const [table, column] of URL_COLUMNS) {
    for (const row of backup.tables[table]) {
      const value = row[column];
      if (value !== null && value !== undefined && !isHttpUrl(value as string)) {
        throw new InventoryError(
          "invalid",
          `The backup has a ${table} row with a ${column} that isn't a web address starting with http:// or https://.`,
        );
      }
    }
  }
  // Primary keys must be unique per table (the insert would fail anyway; this message is clearer).
  const meta = backupTableMeta();
  for (const name of BACKUP_TABLES) {
    const pk = meta[name].primaryKey;
    const seen = new Set<unknown>();
    for (const row of backup.tables[name]) {
      const id = row[pk];
      if (id === undefined || id === null) throw new InventoryError("invalid", `The backup has a ${name} row without ${pk}.`);
      if (seen.has(id)) throw new InventoryError("invalid", `The backup has two ${name} rows with ${pk} ${String(id)}.`);
      seen.add(id);
    }
  }
  return backup;
}

// ---------------------------------------------------------------------------
// Wipe / restore
// ---------------------------------------------------------------------------

function deleteAll(sqlite: Database.Database): void {
  for (const name of [...BACKUP_TABLES].reverse()) sqlite.prepare(`delete from ${quoteIdent(name)}`).run();
  // Printer sync keeps spool ids inside JSON (print snapshots, questions): detach them (Phase 5).
  detachPrinterSyncFromInventory(sqlite);
}

/** Deletes every inventory row (auth tables untouched). */
export function wipeInventory(db: Db): void {
  const sqlite = rawClient(db);
  sqlite.transaction(() => {
    sqlite.pragma("defer_foreign_keys = ON");
    deleteAll(sqlite);
  }).immediate();
}

/** Replaces all inventory data with the backup's, atomically. Returns row counts per table. */
export function restoreBackup(db: Db, backup: Backup): BackupCounts {
  const sqlite = rawClient(db);
  const meta = backupTableMeta();
  const run = sqlite.transaction(() => {
    sqlite.pragma("defer_foreign_keys = ON");
    deleteAll(sqlite);
    for (const name of BACKUP_TABLES) {
      const t = meta[name];
      const byName = new Map(t.columns.map((c) => [c.name, c]));
      const statements = new Map<string, Database.Statement>();
      for (const row of backup.tables[name]) {
        const cols = t.columns.map((c) => c.name).filter((c) => row[c] !== undefined);
        const key = cols.join(",");
        let stmt = statements.get(key);
        if (!stmt) {
          stmt = sqlite.prepare(
            `insert into ${quoteIdent(name)} (${cols.map(quoteIdent).join(", ")}) values (${cols.map(() => "?").join(", ")})`,
          );
          statements.set(key, stmt);
        }
        const values = cols.map((c) => {
          const v = row[c];
          const col = byName.get(c)!;
          // NOT NULL json columns: null is JSON null. Nullable json columns: null is SQL NULL.
          if (col.kind === "json" && (col.notNull || v !== null)) return JSON.stringify(v);
          return v;
        });
        try {
          stmt.run(values);
        } catch (e) {
          const pk = row[t.primaryKey];
          throw new InventoryError(
            "invalid",
            `The backup's ${name} row ${String(pk)} was rejected: ${(e as Error).message}. Nothing was changed.`,
          );
        }
      }
    }
    const violations = sqlite.pragma("foreign_key_check") as { table: string; rowid: number; parent: string }[];
    if (violations.length) {
      const v = violations[0];
      throw new InventoryError(
        "invalid",
        `The backup has ${violations.length} broken link${violations.length === 1 ? "" : "s"} (first: ${v.table} row ${v.rowid} points at a missing ${v.parent} row). Nothing was changed.`,
      );
    }
    return backupCounts(backup);
  });
  return run.immediate();
}

// ---------------------------------------------------------------------------
// Safety snapshot
// ---------------------------------------------------------------------------

/** How many pre-restore snapshots to keep. */
export const SNAPSHOT_KEEP = 10;

/** Default snapshot folder: "backups" next to the database file. */
export function defaultSnapshotDir(databasePath = process.env.DATABASE_PATH ?? "./data/spoolroom.db"): string {
  // turbopackIgnore: a runtime path; without it Turbopack traces the whole project into the
  // standalone output ("Dynamic filesystem access").
  return path.join(path.dirname(path.resolve(/*turbopackIgnore: true*/ databasePath)), "backups");
}

/**
 * Writes a consistent copy of the whole database (VACUUM INTO) to
 * <dir>/pre-restore-<timestamp>.db and prunes older snapshots beyond SNAPSHOT_KEEP.
 * Returns the written path.
 */
export function snapshotDatabaseFile(db: Db, dir: string = defaultSnapshotDir(), now: Date = new Date()): string {
  fs.mkdirSync(dir, { recursive: true, mode: 0o750 });
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  let file = path.join(dir, `pre-restore-${stamp}.db`);
  for (let i = 1; fs.existsSync(file); i++) file = path.join(dir, `pre-restore-${stamp}-${i}.db`);
  rawClient(db).prepare("vacuum into ?").run(file);
  try {
    const old = fs
      .readdirSync(/*turbopackIgnore: true*/ dir)
      .filter((f) => /^pre-restore-.*\.db$/.test(f))
      .sort()
      .reverse()
      .slice(SNAPSHOT_KEEP);
    for (const f of old) fs.rmSync(path.join(dir, f), { force: true });
  } catch {
    // pruning is best effort
  }
  return file;
}
