/**
 * Offline write queue (Phase 7): idempotency keys of the changes the phone queued while offline
 * (or whose answer got lost on a bad connection) and the server has applied.
 *
 * Every queued change carries a client-generated UUID. POST /api/offline/write applies a change and
 * stores its key in the same transaction, so a replay of the same key (the phone never heard the
 * answer, Background Sync and the page both sent it, a double tap) returns the stored answer
 * instead of writing again. Only applied changes are stored: a refused one wrote nothing and may be
 * retried after it is fixed. Keys are deleted 30 days after they were processed; the server refuses
 * a change made more than 30 days ago, so a key always outlives every replay it could get.
 *
 * Not in the JSON backup (BACKUP_TABLES is an explicit list) and references no other table, so a
 * restore or wipe can't cascade into it. Timestamps are plain epoch-ms integers. Migration: CREATE only.
 */
import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const offlineWrites = sqliteTable(
  "offline_writes",
  {
    /** The client's idempotency key (a UUID, lowercase). */
    key: text("key").primaryKey(),
    /** Operation name (src/lib/offline/ops.ts OFFLINE_OPS). */
    op: text("op").notNull(),
    /** Who queued it: a household member id, null = the owner. */
    memberId: integer("member_id"),
    /** When the change was made on the phone (epoch ms, clamped to the server's clock). */
    occurredAt: integer("occurred_at").notNull(),
    /** When the server applied it. Keys expire 30 days after this. */
    processedAt: integer("processed_at").notNull(),
    /** The answer the client got (JSON), sent again on a replay. */
    result: text("result").notNull(),
  },
  (t) => [
    index("offline_writes_processed_at_idx").on(t.processedAt),
    check("offline_writes_key_len", sql`length(${sql.identifier("key")}) between 1 and 64`),
  ],
);

export type OfflineWrite = typeof offlineWrites.$inferSelect;
