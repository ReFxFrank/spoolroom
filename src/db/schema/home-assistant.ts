/**
 * Home Assistant link (docs/home-assistant.md): read-only API tokens for GET /api/ha/v1/state.
 *
 * - ha_tokens: one row per token the owner made in Settings › Home Assistant. The token
 *   ("spha_" + 32 random bytes base64url) is shown once when it is made; only its SHA-256 is stored.
 *   It is view-only, never a session, has no expiry and is revoked by setting revoked_at (the row is
 *   kept so the list of revoked tokens can't be probed by a reused name). last_used_at / last_ip are
 *   written at most once a minute.
 *
 * Auth data like tv_devices: not in the JSON backup (BACKUP_TABLES is an explicit list) and a
 * restore or wipe never touches it. It references no other table. Timestamps are plain epoch-ms
 * integers. Migration: CREATE TABLE / CREATE INDEX only.
 */
import { sql, type SQL } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, uniqueIndex, type AnySQLiteColumn } from "drizzle-orm/sqlite-core";

function c(column: AnySQLiteColumn): SQL {
  return sql`${sql.identifier(column.name)}`;
}

export const haTokens = sqliteTable(
  "ha_tokens",
  {
    id: integer("id").primaryKey(),
    /** What the token is for ("Home Assistant"); editable. */
    name: text("name").notNull(),
    /** SHA-256 hex of the token. */
    tokenHash: text("token_hash").notNull(),
    createdAt: integer("created_at").notNull(),
    /** Last authenticated request (bumped at most once a minute). */
    lastUsedAt: integer("last_used_at"),
    /** Normalized client IP key of that request (src/lib/auth/client-ip.ts). */
    lastIp: text("last_ip"),
    revokedAt: integer("revoked_at"),
  },
  (t) => [
    uniqueIndex("ha_tokens_token_hash_uq").on(t.tokenHash),
    index("ha_tokens_revoked_idx").on(t.revokedAt),
    check("ha_tokens_name_chk", sql`length(trim(${c(t.name)})) between 1 and 60`),
    check("ha_tokens_token_hash_chk", sql`length(${c(t.tokenHash)}) = 64 and ${c(t.tokenHash)} not glob '*[^0-9a-f]*'`),
  ],
);

export type HaTokenRow = typeof haTokens.$inferSelect;
