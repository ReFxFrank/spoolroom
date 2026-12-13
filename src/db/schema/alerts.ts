/**
 * Alerts (Phase 6): one record per event, its in-app read state and how each channel delivered it.
 *
 * - alerts: opened by the evaluator (src/lib/alerts/evaluate.ts) for a subject ("product:12",
 *   "accessory:hotend:0.4:hardened_steel", "sync:token", "sync:down", "label_photo:cap:2026-12").
 *   At most one open alert per subject (partial unique index); it re-fires only after it cleared.
 *   push_* / discord_* record the single delivery attempt per channel (no retries); a failure is
 *   stored here, never thrown. read_at is the legacy shared read flag from before per-person read
 *   state (0010): an alert it marks stays read for everyone; nothing writes it any more.
 * - alert_reads: who has seen which alert, one row per alert and person (member_id null = the
 *   owner). SQLite treats NULLs as distinct in a unique index, so uniqueness takes two indexes:
 *   (alert_id, member_id) for members and a partial one on alert_id where member_id is null for the
 *   owner (an expression index on coalesce() would do too, but drizzle-kit mis-quotes it). Rows go
 *   with their alert (ON DELETE CASCADE) and with a removed member (removeMember). Per person, like
 *   push devices: not in the JSON backup.
 * - push_subscriptions: one row per browser / installed app, per person (member_id null = the owner).
 *   Device-bound: not in the JSON backup.
 * - alert_config: a single row (id 1) with the Discord webhook URL (a secret: masked in the UI, never
 *   logged, not in the JSON backup) and when the evaluator first ran (alerts already open at that
 *   moment are not pushed, so the first deploy doesn't send a burst).
 *
 * Which channels each alert group uses (owner's switches) lives in app_settings ("alert_routes",
 * in the backup). No foreign keys: subjects are text, so a restore never trips over an alert.
 */
import { sql, type SQL } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, uniqueIndex, type AnySQLiteColumn } from "drizzle-orm/sqlite-core";

export const ALERT_KINDS = [
  "low_stock",
  "accessory_low",
  "sync_token_expired",
  "sync_token_expiring",
  "sync_down",
  "label_photo_cap",
  // A drying session's planned time is up (the owner, 2026-12-13); added with one rebuild of this table.
  "drying_done",
] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];

export const ALERT_SEVERITIES = ["info", "warning", "error"] as const;
export type AlertSeverity = (typeof ALERT_SEVERITIES)[number];

export const ALERT_DELIVERY_STATUSES = ["pending", "sent", "failed", "skipped"] as const;
export type AlertDeliveryStatus = (typeof ALERT_DELIVERY_STATUSES)[number];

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

export const alerts = sqliteTable(
  "alerts",
  {
    id: integer("id").primaryKey(),
    kind: text("kind", { enum: ALERT_KINDS }).notNull(),
    subjectKey: text("subject_key").notNull(),
    severity: text("severity", { enum: ALERT_SEVERITIES }).notNull(),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    /** In-app path the alert links to ("/shopping", "/settings/printers"). */
    href: text("href").notNull().default("/shopping"),
    openedAt: integer("opened_at").notNull(),
    /** The condition went away (restocked, reconnected). */
    clearedAt: integer("cleared_at"),
    /** Legacy shared read flag (before 0010): read for everyone. Never written now; see alertReads. */
    readAt: integer("read_at"),
    dismissedAt: integer("dismissed_at"),
    pushStatus: text("push_status", { enum: ALERT_DELIVERY_STATUSES }).notNull().default("pending"),
    pushDetail: text("push_detail"),
    pushAt: integer("push_at"),
    discordStatus: text("discord_status", { enum: ALERT_DELIVERY_STATUSES }).notNull().default("pending"),
    discordDetail: text("discord_detail"),
    discordAt: integer("discord_at"),
  },
  (t) => [
    uniqueIndex("alerts_open_subject_uq").on(t.subjectKey).where(sql`${c(t.clearedAt)} is null`),
    index("alerts_opened_idx").on(t.openedAt),
    index("alerts_cleared_idx").on(t.clearedAt),
    check("alerts_kind_chk", inList(t.kind, ALERT_KINDS)),
    check("alerts_severity_chk", inList(t.severity, ALERT_SEVERITIES)),
    check("alerts_push_status_chk", inList(t.pushStatus, ALERT_DELIVERY_STATUSES)),
    check("alerts_discord_status_chk", inList(t.discordStatus, ALERT_DELIVERY_STATUSES)),
    check("alerts_subject_chk", sql`length(${c(t.subjectKey)}) between 1 and 120`),
  ],
);

export const alertReads = sqliteTable(
  "alert_reads",
  {
    id: integer("id").primaryKey(),
    alertId: integer("alert_id")
      .notNull()
      .references(() => alerts.id, { onDelete: "cascade" }),
    /** Who read it: null = the owner, else household_members.id (no FK, like the auth columns). */
    memberId: integer("member_id"),
    readAt: integer("read_at").notNull(),
  },
  (t) => [
    // A member's read: (alert, member) unique. NULLs are distinct in a SQLite unique index, so the
    // owner's read (member_id null) needs its own partial index: one owner row per alert.
    uniqueIndex("alert_reads_member_uq").on(t.alertId, t.memberId),
    uniqueIndex("alert_reads_owner_uq").on(t.alertId).where(sql`${c(t.memberId)} is null`),
    index("alert_reads_member_idx").on(t.memberId),
  ],
);

export const pushSubscriptions = sqliteTable(
  "push_subscriptions",
  {
    id: integer("id").primaryKey(),
    /** Whose device: null = the owner, else household_members.id (no FK, like the auth columns). */
    memberId: integer("member_id"),
    endpoint: text("endpoint").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    /** "iPhone", "Chrome on Windows": from the user agent, for the device list. */
    deviceLabel: text("device_label").notNull().default("This device"),
    createdAt: integer("created_at").notNull().default(nowMs),
    lastSuccessAt: integer("last_success_at"),
    lastErrorAt: integer("last_error_at"),
    lastError: text("last_error"),
  },
  (t) => [
    uniqueIndex("push_subscriptions_endpoint_uq").on(t.endpoint),
    index("push_subscriptions_member_idx").on(t.memberId),
    check("push_subscriptions_endpoint_chk", sql`${c(t.endpoint)} like 'https://%' and length(${c(t.endpoint)}) <= 2000`),
  ],
);

export const alertConfig = sqliteTable(
  "alert_config",
  {
    id: integer("id").primaryKey(),
    /** https://discord.com/api/webhooks/<id>/<token>; a secret. */
    discordUrl: text("discord_url"),
    discordSavedAt: integer("discord_saved_at"),
    discordLastTestAt: integer("discord_last_test_at"),
    discordLastResult: text("discord_last_result"),
    /** First evaluator run on this database (alerts open at that moment are not pushed). */
    baselineAt: integer("baseline_at"),
    updatedAt: integer("updated_at").notNull().default(nowMs),
  },
  (t) => [check("alert_config_singleton_chk", sql`${c(t.id)} = 1`)],
);

export type Alert = typeof alerts.$inferSelect;
export type PushSubscriptionRow = typeof pushSubscriptions.$inferSelect;
