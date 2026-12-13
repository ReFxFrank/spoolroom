/**
 * Roku TV dashboard (docs/tv-api.md): pairing codes and paired TVs.
 *
 * - tv_pairings: one row per code a TV asked for (POST /api/tv/pair/start). The TV holds a secret
 *   poll token; only its SHA-256 is stored. The owner approves or declines the code in Settings ›
 *   People › TVs. On the first poll after approval the server mints the TV token, stores its
 *   SHA-256 on the tv_devices row and marks the pairing consumed (the plaintext is never stored).
 * - tv_devices: paired TVs. The token is view-only (GET /api/tv/dashboard, POST /api/tv/unpair),
 *   never a session, has no expiry and is revoked by setting revoked_at. token_hash stays null
 *   between approval and the TV's next poll.
 *
 * Both tables are auth data: they are not in the JSON backup (BACKUP_TABLES is an explicit list)
 * and a restore never touches them. They reference no inventory table, so a restore or wipe can't
 * cascade into them. Timestamps are plain epoch-ms integers. Migrations stay additive.
 */
import { sql, type SQL } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, uniqueIndex, type AnySQLiteColumn } from "drizzle-orm/sqlite-core";

/** pending -> approved -> consumed (token handed out), or declined / expired. */
export const TV_PAIRING_STATUSES = ["pending", "approved", "declined", "expired", "consumed"] as const;
export type TvPairingStatus = (typeof TV_PAIRING_STATUSES)[number];

/** The pairing code alphabet: 22 characters, none that read alike (no 0 O Q 1 I L 2 Z 5 S 6 G 8 B). */
export const TV_PAIR_ALPHABET = "ACDEFHJKMNPRTUVWXY3479";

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

export const tvDevices = sqliteTable(
  "tv_devices",
  {
    id: integer("id").primaryKey(),
    /** Editable in Settings › People › TVs; starts as the name the TV sent. */
    name: text("name").notNull(),
    /** Model text the TV sent (e.g. "Roku TV (7000X)"). */
    model: text("model"),
    /** Roku channel client id (stable per device and channel; not a secret). */
    deviceId: text("device_id"),
    /** SHA-256 hex of the TV token; null until the TV's first poll after approval. */
    tokenHash: text("token_hash"),
    /** When the owner approved the code. */
    pairedAt: integer("paired_at").notNull(),
    /** When the token was handed to the TV (the pairing finished). */
    tokenIssuedAt: integer("token_issued_at"),
    /** Who approved; null = the owner (only the owner can approve). */
    approvedByMemberId: integer("approved_by_member_id"),
    /** Last dashboard fetch (bumped at most once a minute). */
    lastSeenAt: integer("last_seen_at"),
    /** Normalized client IP key of the last fetch (src/lib/auth/client-ip.ts). */
    lastIp: text("last_ip"),
    revokedAt: integer("revoked_at"),
    /** "owner" (Settings), "tv" (Unpair this TV) or "replaced" (the same TV paired again). */
    revokedReason: text("revoked_reason"),
  },
  (t) => [
    uniqueIndex("tv_devices_token_hash_uq").on(t.tokenHash).where(sql`${c(t.tokenHash)} is not null`),
    index("tv_devices_device_id_idx").on(t.deviceId),
    check("tv_devices_name_chk", sql`length(trim(${c(t.name)})) between 1 and 100`),
    check("tv_devices_model_chk", sql`${c(t.model)} is null or length(${c(t.model)}) <= 100`),
    check("tv_devices_device_id_chk", sql`${c(t.deviceId)} is null or length(${c(t.deviceId)}) <= 128`),
    check("tv_devices_token_hash_chk", sql`${c(t.tokenHash)} is null or (length(${c(t.tokenHash)}) = 64 and ${c(t.tokenHash)} not glob '*[^0-9a-f]*')`),
  ],
);

export const tvPairings = sqliteTable(
  "tv_pairings",
  {
    id: integer("id").primaryKey(),
    /** 6 characters from TV_PAIR_ALPHABET; unique among pending codes. */
    pairCode: text("pair_code").notNull(),
    /** SHA-256 hex of the poll token the TV holds. */
    pollTokenHash: text("poll_token_hash").notNull(),
    deviceName: text("device_name").notNull(),
    deviceModel: text("device_model"),
    deviceId: text("device_id"),
    /** Normalized client IP key of pair/start (per-IP pending cap). */
    ip: text("ip").notNull(),
    createdAt: integer("created_at").notNull(),
    expiresAt: integer("expires_at").notNull(),
    /** Last poll (polling faster than intervalMs / 2 gets a 429). */
    lastPolledAt: integer("last_polled_at"),
    status: text("status", { enum: TV_PAIRING_STATUSES }).notNull().default("pending"),
    /** Approved or declined at. */
    decidedAt: integer("decided_at"),
    /** Who approved or declined; null = the owner. */
    decidedByMemberId: integer("decided_by_member_id"),
    /** The TV row an approval created. */
    tvDeviceId: integer("tv_device_id").references(() => tvDevices.id, { onDelete: "set null" }),
    consumedAt: integer("consumed_at"),
  },
  (t) => [
    uniqueIndex("tv_pairings_poll_token_hash_uq").on(t.pollTokenHash),
    uniqueIndex("tv_pairings_pending_code_uq").on(t.pairCode).where(sql`${c(t.status)} = 'pending'`),
    index("tv_pairings_status_expires_idx").on(t.status, t.expiresAt),
    index("tv_pairings_ip_created_idx").on(t.ip, t.createdAt),
    index("tv_pairings_created_idx").on(t.createdAt),
    check("tv_pairings_status_chk", inList(t.status, TV_PAIRING_STATUSES)),
    check("tv_pairings_code_chk", sql`length(${c(t.pairCode)}) = 6 and ${c(t.pairCode)} not glob ${sql.raw(`'*[^${TV_PAIR_ALPHABET}]*'`)}`),
    check("tv_pairings_poll_hash_chk", sql`length(${c(t.pollTokenHash)}) = 64 and ${c(t.pollTokenHash)} not glob '*[^0-9a-f]*'`),
    check("tv_pairings_device_name_chk", sql`length(trim(${c(t.deviceName)})) between 1 and 100`),
    check("tv_pairings_device_model_chk", sql`${c(t.deviceModel)} is null or length(${c(t.deviceModel)}) <= 100`),
    check("tv_pairings_device_id_chk", sql`${c(t.deviceId)} is null or length(${c(t.deviceId)}) <= 128`),
    check("tv_pairings_expiry_chk", sql`${c(t.expiresAt)} > ${c(t.createdAt)}`),
  ],
);

export type TvDeviceRow = typeof tvDevices.$inferSelect;
export type TvPairingRow = typeof tvPairings.$inferSelect;
