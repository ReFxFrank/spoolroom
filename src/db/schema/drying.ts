/**
 * Drying log: one row per drying session, one link row per spool in it.
 *
 * - drying_sessions: a run in a dryer (or an AMS 2 Pro, or an oven) for one or several spools.
 *   started_at / ended_at are epoch ms; ended_at null = still running. Temperature, planned time,
 *   method and note are optional (SPOOLROOM never suggests manufacturer values). `quick` marks the
 *   instant session the spool page's "Mark dried today" records (started_at = ended_at), so every
 *   "dried" shows up in the same history. `key` is a UUID: made on the phone when a session is
 *   started through the offline queue, so a session started offline can be finished offline too.
 *   Finishing a session sets each spool's spools.dried_at to the end time (newest wins).
 * - drying_session_spools: which spools were in the session. Cascades with the session and with a
 *   spool (spools are only hard-deleted by the 10-minute starting-inventory Undo).
 *
 * Attribution columns hold household_members.id (null = the owner), no FK, like the rest of the
 * app. Both tables are in the JSON backup (the owner's own history). Migration: CREATE only.
 */
import { sql, type SQL } from "drizzle-orm";
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from "drizzle-orm/sqlite-core";
import { spools } from "./inventory";

const nowMs = sql`(cast(unixepoch('subsec') * 1000 as integer))`;

function c(column: AnySQLiteColumn): SQL {
  return sql`${sql.identifier(column.name)}`;
}

/** Longest planned drying time: a week, in minutes. */
export const DRYING_MAX_PLANNED_MINUTES = 7 * 24 * 60;
/** Allowed drying temperatures, °C (whole degrees). */
export const DRYING_TEMP_MIN_C = 20;
export const DRYING_TEMP_MAX_C = 150;

export const dryingSessions = sqliteTable(
  "drying_sessions",
  {
    id: integer("id").primaryKey(),
    /** UUID (lowercase). Client-made for sessions started through the offline queue. */
    key: text("key").notNull(),
    startedAt: integer("started_at").notNull(),
    /** Null while the session runs. */
    endedAt: integer("ended_at"),
    plannedMinutes: integer("planned_minutes"),
    temperatureC: integer("temperature_c"),
    /** Dryer or method, free text: "Sunlu S4", "Bambu AMS 2 Pro", "oven". */
    method: text("method"),
    note: text("note"),
    /** "Mark dried today": an instant session (started_at = ended_at), no dryer details. */
    quick: integer("quick", { mode: "boolean" }).notNull().default(false),
    /** Who started it (household_members.id; null = the owner). */
    startedByMemberId: integer("started_by_member_id"),
    /** Who finished it (null = the owner, or still running). */
    endedByMemberId: integer("ended_by_member_id"),
    createdAt: integer("created_at").notNull().default(nowMs),
    updatedAt: integer("updated_at").notNull().default(nowMs),
  },
  (t) => [
    uniqueIndex("drying_sessions_key_uq").on(t.key),
    index("drying_sessions_started_idx").on(t.startedAt),
    index("drying_sessions_running_idx").on(t.endedAt),
    check("drying_sessions_key_len", sql`length(${c(t.key)}) between 1 and 64`),
    check("drying_sessions_end_after_start", sql`${c(t.endedAt)} is null or ${c(t.endedAt)} >= ${c(t.startedAt)}`),
    check(
      "drying_sessions_planned_chk",
      sql`${c(t.plannedMinutes)} is null or ${c(t.plannedMinutes)} between 1 and ${sql.raw(String(DRYING_MAX_PLANNED_MINUTES))}`,
    ),
    check(
      "drying_sessions_temp_chk",
      sql`${c(t.temperatureC)} is null or ${c(t.temperatureC)} between ${sql.raw(String(DRYING_TEMP_MIN_C))} and ${sql.raw(String(DRYING_TEMP_MAX_C))}`,
    ),
    check("drying_sessions_quick_chk", sql`${c(t.quick)} = 0 or ${c(t.endedAt)} = ${c(t.startedAt)}`),
  ],
);

export const dryingSessionSpools = sqliteTable(
  "drying_session_spools",
  {
    /** Own key: the JSON backup needs a single-column primary key. */
    id: integer("id").primaryKey(),
    sessionId: integer("session_id")
      .notNull()
      .references(() => dryingSessions.id, { onDelete: "cascade" }),
    spoolId: integer("spool_id")
      .notNull()
      .references(() => spools.id, { onDelete: "cascade" }),
  },
  (t) => [
    uniqueIndex("drying_session_spools_uq").on(t.sessionId, t.spoolId),
    index("drying_session_spools_spool_idx").on(t.spoolId),
  ],
);

export type DryingSession = typeof dryingSessions.$inferSelect;
export type NewDryingSession = typeof dryingSessions.$inferInsert;
