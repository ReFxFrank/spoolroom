/**
 * Print queue: models the owner plans to print next (src/lib/print-queue, /queue).
 *
 * - print_queue_items: one row per queued model. The model is its print-history grouping key
 *   (`model_key`, src/lib/prints/models.ts modelKey) plus the name shown when it was added; nothing
 *   references printer_sync_print_jobs, so the queue survives a printer-sync wipe and restores from
 *   the JSON backup on its own.
 * - `count` is how many times it is planned in total; `printed_by_hand` counts the "Printed" taps.
 *   Finished synced prints of the model that ended after `created_at` count by themselves while
 *   `auto_count` is on; they are worked out when the queue is read (never stored), so a restart, a
 *   late cloud status or a restore can't count a print twice. Left to print = count - by hand -
 *   counted prints; 0 = done (shown under "Printed", "Print again" raises the count).
 * - `position`: queue order (move up / down swaps two positions). Lower first.
 *
 * In the JSON backup (src/lib/inventory/backup.ts). Timestamps are plain epoch-ms integers.
 * Migration: CREATE TABLE / CREATE INDEX only.
 */
import { sql, type SQL } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, type AnySQLiteColumn } from "drizzle-orm/sqlite-core";

/** Upper bounds (also in the zod schemas). */
export const PRINT_QUEUE_LIMITS = { key: 300, name: 300, note: 500, count: 9999, remaining: 99 } as const;

const nowMs = sql`(cast(unixepoch('subsec') * 1000 as integer))`;

function c(column: AnySQLiteColumn): SQL {
  return sql`${sql.identifier(column.name)}`;
}

export const printQueueItems = sqliteTable(
  "print_queue_items",
  {
    id: integer("id").primaryKey(),
    /** Print-history model key (NFKC, trimmed, case-folded print name). */
    modelKey: text("model_key").notNull(),
    /** The model's name when it was added (shown when no print of it is left in the history). */
    name: text("name").notNull(),
    /** Times planned in total (done ones included). */
    count: integer("count").notNull().default(1),
    /** "Printed" taps. */
    printedByHand: integer("printed_by_hand").notNull().default(0),
    /** Finished synced prints of the model after created_at count by themselves. */
    autoCount: integer("auto_count", { mode: "boolean" }).notNull().default(true),
    note: text("note"),
    position: integer("position").notNull(),
    /** Household member who added it; null = the owner. */
    createdByMemberId: integer("created_by_member_id"),
    createdAt: integer("created_at").notNull().default(nowMs),
    updatedAt: integer("updated_at").notNull().default(nowMs),
  },
  (t) => [
    index("print_queue_items_position_idx").on(t.position),
    index("print_queue_items_model_idx").on(t.modelKey),
    check("print_queue_items_key_chk", sql`length(${c(t.modelKey)}) between 1 and ${sql.raw(String(PRINT_QUEUE_LIMITS.key))}`),
    check("print_queue_items_name_chk", sql`length(trim(${c(t.name)})) between 1 and ${sql.raw(String(PRINT_QUEUE_LIMITS.name))}`),
    check("print_queue_items_count_chk", sql`${c(t.count)} between 1 and ${sql.raw(String(PRINT_QUEUE_LIMITS.count))}`),
    check("print_queue_items_printed_chk", sql`${c(t.printedByHand)} between 0 and ${sql.raw(String(PRINT_QUEUE_LIMITS.count))}`),
    check("print_queue_items_note_chk", sql`${c(t.note)} is null or length(${c(t.note)}) <= ${sql.raw(String(PRINT_QUEUE_LIMITS.note))}`),
  ],
);

export type PrintQueueItemRow = typeof printQueueItems.$inferSelect;
