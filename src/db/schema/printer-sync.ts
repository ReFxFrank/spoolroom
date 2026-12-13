/**
 * Phase 5 printer sync: Bambu Cloud account, bound printers, sync settings and the sync log
 * (SQLite via Drizzle).
 *
 * - printer_sync_account: one row (id = 1) while a Bambu account is connected. The access token is
 *   stored only as AES-256-GCM ciphertext (src/lib/printer-sync/crypto.ts, key
 *   SPOOLROOM_SECRETS_KEY). The Bambu password, the refresh token and printer access codes are
 *   never stored. "Disconnect" deletes the row.
 * - printer_sync_devices: printers bound to that account (GET /v1/iot-service/api/user/bind):
 *   serial, name, model only (dev_access_code is dropped). The serial doubles as the MQTT topic
 *   id; a SPOOLROOM printer links to it through printers.cloud_device_id.
 * - printer_sync_settings: one row (id = 1): the "Allow a status request" switch (default off) and
 *   the persisted MQTT client id. Survives a disconnect.
 * - printer_sync_log: what the Settings > Printers "Sync log" shows (connects, full frames, tray
 *   changes, status requests, HTTP calls, errors). Never holds a token, password or email.
 *
 * None of these tables are in the JSON backup (BACKUP_TABLES is an explicit list): a restore
 * means reconnecting the Bambu account. Conventions match inventory.ts (epoch-ms integers, enum
 * CHECKs from the exported `as const` arrays). Migrations stay additive (CREATE TABLE / INDEX).
 */
import { sql, type SQL } from "drizzle-orm";
import { check, index, integer, real, sqliteTable, text, uniqueIndex, type AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import { locations, spools, usageEvents } from "./inventory";

/** Bambu Cloud regions SPOOLROOM connects to. The owner's account is US (api.bambulab.com). */
export const BAMBU_REGIONS = ["us"] as const;
export type BambuRegion = (typeof BAMBU_REGIONS)[number];

/** "ok" until Bambu refuses the token (HTTP 401/403 without Cloudflare, or MQTT CONNACK 4/5). */
export const SYNC_AUTH_STATES = ["ok", "rejected"] as const;
export type SyncAuthState = (typeof SYNC_AUTH_STATES)[number];

/** Kinds of sync log entries. */
export const SYNC_LOG_KINDS = [
  "account", // connected / disconnected / devices refreshed
  "connect", // MQTT connected
  "disconnect", // MQTT connection closed (detail says why)
  "auth_rejected", // the broker or the API refused the token
  "full_frame", // a full status frame arrived (logged at most once a minute per printer)
  "tray_change", // AMS tray inserted / removed / changed (timestamps and slot only)
  "printer_online", // {"event":{"event":"client.connected"}} from the printer
  "printer_offline", // {"event":{"event":"client.disconnected"}}
  "status_request", // the one allowlisted status request was sent (or skipped, detail says why)
  "http", // one Bambu Cloud HTTP call (method, path, status); feeds the hourly cap
  "watchdog", // silence watchdog forced a reconnect
  "error", // anything else worth seeing (never secrets)
] as const;
export type SyncLogKind = (typeof SYNC_LOG_KINDS)[number];

const nowMs = sql`(cast(unixepoch('subsec') * 1000 as integer))`;

function c(column: AnySQLiteColumn): SQL {
  return sql`${sql.identifier(column.name)}`;
}

function inList(column: AnySQLiteColumn, values: readonly string[]): SQL {
  const literals = values.map((v) => {
    if (!/^[A-Za-z0-9 _-]+$/.test(v)) throw new Error(`Unsafe enum literal: ${v}`);
    return `'${v}'`;
  });
  return sql`${c(column)} in (${sql.raw(literals.join(", "))})`;
}

const timestamps = {
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().default(nowMs),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .default(nowMs)
    .$onUpdate(() => new Date()),
};

// ---------------------------------------------------------------------------
// Bambu account (single row)
// ---------------------------------------------------------------------------

export const printerSyncAccount = sqliteTable(
  "printer_sync_account",
  {
    /** Always 1: one Bambu account per SPOOLROOM. */
    id: integer("id").primaryKey(),
    region: text("region", { enum: BAMBU_REGIONS }).notNull().default("us"),
    /** The email the code was sent to (shown in Settings; never logged). */
    email: text("email").notNull(),
    /** Numeric Bambu user id from /my/preference; MQTT username is u_<uid>. */
    uid: text("uid").notNull(),
    /** "v1.<iv>.<tag>.<ciphertext>" (base64url), AES-256-GCM with SPOOLROOM_SECRETS_KEY. */
    tokenCiphertext: text("token_ciphertext").notNull(),
    tokenObtainedAt: integer("token_obtained_at").notNull(),
    /** obtained_at + expiresIn (about 90 days). Tokens cannot be refreshed: the owner reconnects. */
    tokenExpiresAt: integer("token_expires_at").notNull(),
    authState: text("auth_state", { enum: SYNC_AUTH_STATES }).notNull().default("ok"),
    /** Why the token was refused (no secrets). */
    authError: text("auth_error"),
    authErrorAt: integer("auth_error_at"),
    /** Last successful bind (device list) call. */
    devicesFetchedAt: integer("devices_fetched_at"),
    ...timestamps,
  },
  (t) => [
    check("printer_sync_account_single_row", sql`${c(t.id)} = 1`),
    check("printer_sync_account_region_chk", inList(t.region, BAMBU_REGIONS)),
    check("printer_sync_account_auth_state_chk", inList(t.authState, SYNC_AUTH_STATES)),
    check("printer_sync_account_uid_digits", sql`length(${c(t.uid)}) between 1 and 32 and ${c(t.uid)} not glob '*[^0-9]*'`),
    check("printer_sync_account_email_not_blank", sql`length(trim(${c(t.email)})) > 0`),
    check("printer_sync_account_token_format", sql`${c(t.tokenCiphertext)} like 'v1.%'`),
    check("printer_sync_account_expiry_chk", sql`${c(t.tokenExpiresAt)} > ${c(t.tokenObtainedAt)}`),
  ],
);

// ---------------------------------------------------------------------------
// Printers bound to the account
// ---------------------------------------------------------------------------

export const printerSyncDevices = sqliteTable(
  "printer_sync_devices",
  {
    /** Printer serial (Bambu dev_id), also the MQTT topic id: device/<serial>/report. */
    serial: text("serial").primaryKey(),
    /** Name the owner gave the printer in Bambu Handy. */
    name: text("name").notNull(),
    /** dev_model_name (Bambu's internal model code), when given. */
    modelCode: text("model_code"),
    /** dev_product_name, e.g. "P1S", "P2S". */
    productName: text("product_name"),
    /** Online flag from the last bind call or printer event; null = unknown. */
    online: integer("online", { mode: "boolean" }),
    /** Last allowlisted status request sent to this printer (persisted so restarts can't bypass the rate limit). */
    lastStatusRequestAt: integer("last_status_request_at"),
    ...timestamps,
  },
  (t) => [
    check("printer_sync_devices_serial_chk", sql`length(${c(t.serial)}) between 6 and 32 and ${c(t.serial)} not glob '*[^0-9A-Z]*'`),
    check("printer_sync_devices_name_not_blank", sql`length(trim(${c(t.name)})) > 0`),
  ],
);

// ---------------------------------------------------------------------------
// Sync settings (single row)
// ---------------------------------------------------------------------------

/** printer_sync_settings.cloud_cooldown. */
export interface PersistedCloudCooldown {
  kind: string;
  until: number;
  failures: number;
  message: string;
}

export const printerSyncSettings = sqliteTable(
  "printer_sync_settings",
  {
    id: integer("id").primaryKey(),
    /**
     * Settings > Printers "Allow a status request". Off by default: SPOOLROOM only subscribes.
     * On: one full-status request per printer after a (re)connect, after the printer comes online
     * and on "Refresh from printer", rate-limited (src/lib/printer-sync/request-allowlist.ts).
     */
    statusRequestsEnabled: integer("status_requests_enabled", { mode: "boolean" }).notNull().default(false),
    /** Stable MQTT client id ("spoolroom-<hex>"), generated once. */
    mqttClientId: text("mqtt_client_id").notNull(),
    /**
     * Status requests paused until this time (epoch ms) because Bambu's broker dropped the
     * connection right after one. Turning the switch off and on again clears it.
     */
    statusRequestsPausedUntil: integer("status_requests_paused_until"),
    statusRequestsPausedReason: text("status_requests_paused_reason"),
    /**
     * The Bambu Cloud HTTP cooldown (Cloudflare block, 429, outage backoff), persisted so a restart
     * can't skip it: {kind, until, failures, message}. Null when none.
     */
    cloudCooldown: text("cloud_cooldown", { mode: "json" }).$type<PersistedCloudCooldown>(),
    ...timestamps,
  },
  (t) => [
    check("printer_sync_settings_single_row", sql`${c(t.id)} = 1`),
    check("printer_sync_settings_bool_chk", sql`${c(t.statusRequestsEnabled)} in (0, 1)`),
    check("printer_sync_settings_cooldown_json", sql`${c(t.cloudCooldown)} is null or ${jsonCheck(t.cloudCooldown, "object")}`),
    check("printer_sync_settings_client_id_chk", sql`${c(t.mqttClientId)} glob 'spoolroom-[0-9a-f]*' and length(${c(t.mqttClientId)}) between 14 and 64`),
  ],
);

// ---------------------------------------------------------------------------
// Sync log
// ---------------------------------------------------------------------------

export const printerSyncLog = sqliteTable(
  "printer_sync_log",
  {
    id: integer("id").primaryKey(),
    at: integer("at").notNull(),
    /** Printer serial, or null for account-wide entries. */
    serial: text("serial"),
    kind: text("kind", { enum: SYNC_LOG_KINDS }).notNull(),
    /** Short human-readable detail. Never a token, password, email or access code. */
    detail: text("detail"),
  },
  (t) => [
    index("printer_sync_log_at_idx").on(t.at),
    index("printer_sync_log_serial_at_idx").on(t.serial, t.at),
    index("printer_sync_log_kind_at_idx").on(t.kind, t.at),
    check("printer_sync_log_kind_chk", inList(t.kind, SYNC_LOG_KINDS)),
    check("printer_sync_log_detail_len", sql`${c(t.detail)} is null or length(${c(t.detail)}) <= 500`),
  ],
);

export type PrinterSyncAccountRow = typeof printerSyncAccount.$inferSelect;
export type PrinterSyncDeviceRow = typeof printerSyncDevices.$inferSelect;
export type PrinterSyncSettingsRow = typeof printerSyncSettings.$inferSelect;
export type PrinterSyncLogRow = typeof printerSyncLog.$inferSelect;

// ===========================================================================
// Phase 5 domain: what the printers report, mapped onto the owner's spools
// ===========================================================================
//
// - printer_sync_state: the parser's per-printer state (src/lib/printer-sync/state.ts) as JSON, so a
//   print that is running across a server restart still ends (and books) correctly.
// - printer_sync_trays: the last tray reading per printer slot (identity, remain). Feeds the claim
//   prompts, the AMS strip and the AMS cross-check (drift badge). Holds RFID ids, never tokens.
// - printer_sync_slot_assignments: the owner's "This slot holds ..." for a printer slot, sticky until the
//   tray's type or color (fingerprint) changes or the slot empties.
// - printer_sync_rfid_tags: every RFID chip UID seen on a spool (a Bambu spool has two tags).
// - printer_sync_ams_baselines: the AMS grams at the owner's newest anchor per RFID spool (drift badge).
// - printer_sync_print_jobs: one row per print seen (the processed-task table): start snapshot of
//   which spool sat in which slot, end result, cloud task lookups and booking state. Unique per
//   (serial, task id), so a print is never booked twice.
// - printer_sync_print_usage: the grams booked (or not) per slot of a print, with the usage event.
// - printer_sync_prompts: questions for the owner (set up a printer's AMS, claim an RFID spool, assign a
//   third-party spool, review a print). At most one open prompt per dedupe key.
//
// None of these are in the JSON backup. References to spools / locations cascade, so a restore (which
// rebuilds the inventory tables) drops the printer-side links; they are re-learned from the next
// report. Spool ids kept inside JSON (print snapshots, prompt payloads) don't cascade, so
// src/lib/printer-sync/restore.ts turns open print jobs into review items and strips those ids.

/** Result of a print as the printer reported it (UNKNOWN: it vanished without FINISH / FAILED). */
export const PRINT_RESULTS = ["FINISH", "FAILED", "UNKNOWN"] as const;
export type PrintResult = (typeof PRINT_RESULTS)[number];

/** running -> awaiting_task (cloud lookup with bounded retries) -> booked | needs_review -> (dismissed). */
export const PRINT_JOB_STATUSES = ["running", "awaiting_task", "booked", "needs_review", "dismissed"] as const;
export type PrintJobStatus = (typeof PRINT_JOB_STATUSES)[number];

/** Per-slot outcome of a print: grams booked to a spool, skipped (a weigh-in won), or left unbooked. */
export const PRINT_USAGE_STATUSES = ["booked", "skipped", "unbooked"] as const;
export type PrintUsageStatus = (typeof PRINT_USAGE_STATUSES)[number];

export const SLOT_ASSIGNMENT_SOURCES = ["manual", "claim", "adopted"] as const;
export type SlotAssignmentSource = (typeof SLOT_ASSIGNMENT_SOURCES)[number];

export const SYNC_PROMPT_KINDS = ["printer_setup", "claim", "assign", "print_review"] as const;
export type SyncPromptKind = (typeof SYNC_PROMPT_KINDS)[number];

export const SYNC_PROMPT_STATUSES = ["open", "resolved", "dismissed", "expired"] as const;
export type SyncPromptStatus = (typeof SYNC_PROMPT_STATUSES)[number];

function jsonCheck(column: AnySQLiteColumn, type: "array" | "object"): SQL {
  return sql`json_valid(${c(column)}) and json_type(${c(column)}) = ${sql.raw(`'${type}'`)}`;
}

function boolCheck(column: AnySQLiteColumn): SQL {
  return sql`${c(column)} is null or ${c(column)} in (0, 1)`;
}

export const printerSyncState = sqliteTable(
  "printer_sync_state",
  {
    serial: text("serial").primaryKey(),
    /** PrinterState JSON (validated by restorePrinterState on load). */
    state: text("state").notNull(),
    savedAt: integer("saved_at").notNull(),
  },
  (t) => [check("printer_sync_state_json", jsonCheck(t.state, "object"))],
);

export const printerSyncTrays = sqliteTable(
  "printer_sync_trays",
  {
    id: integer("id").primaryKey(),
    serial: text("serial").notNull(),
    /** Unit index as the parser numbers it (AMS 0..3, AMS HT 128.., external holder 254). */
    unitIndex: integer("unit_index").notNull(),
    trayIndex: integer("tray_index").notNull(),
    /** true / false / null = unknown. */
    occupied: integer("occupied", { mode: "boolean" }),
    /** Occupied, RFID read done, AMS idle: identity can be acted on. */
    settled: integer("settled", { mode: "boolean" }).notNull().default(false),
    trayUuid: text("tray_uuid"),
    tagUid: text("tag_uid"),
    filamentId: text("filament_id"),
    trayIdName: text("tray_id_name"),
    trayType: text("tray_type"),
    subBrands: text("sub_brands"),
    /** "#RRGGBBAA" as the AMS reports it. */
    color: text("color"),
    colors: text("colors", { mode: "json" }).$type<string[]>().notNull().default(sql`'[]'`),
    remainPct: integer("remain_pct"),
    remainG: real("remain_g"),
    /** tray_weight: the tag's net grams (RFID spools). */
    weightG: real("weight_g"),
    /** filament id | type | color: the sticky key for third-party slot assignments. */
    fingerprint: text("fingerprint"),
    observedAt: integer("observed_at").notNull(),
    /** When remain / remain_g last changed (the AMS cross-check compares it with the owner's anchors). */
    remainChangedAt: integer("remain_changed_at"),
  },
  (t) => [
    uniqueIndex("printer_sync_trays_slot_uq").on(t.serial, t.unitIndex, t.trayIndex),
    index("printer_sync_trays_uuid_idx").on(t.trayUuid),
    check("printer_sync_trays_occupied_chk", boolCheck(t.occupied)),
    check("printer_sync_trays_settled_chk", sql`${c(t.settled)} in (0, 1)`),
    check("printer_sync_trays_colors_json", jsonCheck(t.colors, "array")),
    check("printer_sync_trays_index_chk", sql`${c(t.unitIndex)} >= 0 and ${c(t.trayIndex)} >= 0`),
  ],
);

export const printerSyncSlotAssignments = sqliteTable(
  "printer_sync_slot_assignments",
  {
    /** The printer slot (an ams_slot / external_holder location). */
    locationId: integer("location_id")
      .primaryKey()
      .references(() => locations.id, { onDelete: "cascade" }),
    spoolId: integer("spool_id")
      .notNull()
      .references(() => spools.id, { onDelete: "cascade" }),
    /** Tray fingerprint when assigned; null = not reported yet (adopted from the next report). */
    fingerprint: text("fingerprint"),
    source: text("source", { enum: SLOT_ASSIGNMENT_SOURCES }).notNull(),
    assignedAt: integer("assigned_at").notNull(),
  },
  (t) => [
    index("printer_sync_slot_assignments_spool_idx").on(t.spoolId),
    check("printer_sync_slot_assignments_source_chk", inList(t.source, SLOT_ASSIGNMENT_SOURCES)),
  ],
);

/**
 * AMS cross-check baseline per RFID spool: the AMS grams at the owner's newest anchor (weigh-in, manual
 * remaining, "Use AMS value", or the starting weight). Drift then compares what the AMS says was
 * used since that anchor with what SPOOLROOM booked, so a weigh-in that disagrees with the AMS
 * estimate doesn't keep the badge up forever.
 */
export const printerSyncAmsBaselines = sqliteTable("printer_sync_ams_baselines", {
  spoolId: integer("spool_id")
    .primaryKey()
    .references(() => spools.id, { onDelete: "cascade" }),
  /** The usage event the baseline belongs to (a newer anchor replaces it). */
  anchorEventId: integer("anchor_event_id").notNull(),
  /** AMS grams when the anchor was set. */
  amsG: real("ams_g").notNull(),
  /** SPOOLROOM remaining grams at the anchor. */
  remainingG: real("remaining_g").notNull(),
  setAt: integer("set_at").notNull(),
});

export const printerSyncRfidTags = sqliteTable(
  "printer_sync_rfid_tags",
  {
    tagUid: text("tag_uid").primaryKey(),
    spoolId: integer("spool_id")
      .notNull()
      .references(() => spools.id, { onDelete: "cascade" }),
    trayUuid: text("tray_uuid"),
    firstSeenAt: integer("first_seen_at").notNull(),
    lastSeenAt: integer("last_seen_at").notNull(),
  },
  (t) => [
    index("printer_sync_rfid_tags_spool_idx").on(t.spoolId),
    check("printer_sync_rfid_tags_uid_chk", sql`length(${c(t.tagUid)}) between 4 and 64 and ${c(t.tagUid)} not glob '*[^0-9A-F]*'`),
  ],
);

/** One slot of a print's start snapshot: which spool sat there (by the owner's data) and what the tray said. */
export interface PrintSnapshotSlot {
  unit: number;
  tray: number;
  /** Flat slot index (unit*4+tray, AMS HT 16.., external 254). */
  flat: number | null;
  locationId: number | null;
  spoolId: number | null;
  trayUuid: string | null;
  filamentId: string | null;
  type: string | null;
  color: string | null;
  /**
   * When this slot first became the active tray during the print (epoch ms). Absent: never seen
   * active (or a job recorded before 2026-12-12). Not capped like the timeline (print-slots.ts).
   */
  activeFrom?: number | null;
  /** The slicer's slot mapping at the start listed this slot (the print may use it). */
  mapped?: boolean;
}

/**
 * A running print's planned grams per slot for the run-out warning (printer_sync_print_jobs.plan_grams_json).
 * - state "pending": cloud lookups still to come (`tries` made so far, at most 3);
 *   "known": `slots` holds the slicer's grams per slot; "none": SPOOLROOM gave up (`reason`).
 * - source: "cloud" (the running task's per-slot weights), "cloud_total" (the task's total weight
 *   on the one slot the slicer mapped), "past_print" (the newest finished print of the same model on
 *   the same printer and slots, `pastJobId`).
 * - warned: slot keys ("unit:tray") already warned about (once per print per slot); noted: slot
 *   keys already written to the sync log as "no spool linked" (logged once).
 */
export interface PrintRunoutPlan {
  state: "pending" | "known" | "none";
  tries: number;
  source: "cloud" | "cloud_total" | "past_print" | null;
  pastJobId?: number | null;
  slots: { unit: number; tray: number; grams: number }[];
  reason?: string | null;
  decidedAt?: number | null;
  warned: string[];
  noted: string[];
}

/** Active-tray changes while the print ran, with the progress at that moment (for backup-slot splits). */
export interface PrintTimelineEntry {
  at: number;
  percent: number | null;
  unit: number | null;
  tray: number | null;
}

export const printerSyncPrintJobs = sqliteTable(
  "printer_sync_print_jobs",
  {
    id: integer("id").primaryKey(),
    serial: text("serial").notNull(),
    /** MQTT task_id (newer firmware: the cloud task id). Null for prints without one (SD card, touchscreen). */
    taskId: text("task_id"),
    subtaskId: text("subtask_id"),
    subtaskName: text("subtask_name"),
    status: text("status", { enum: PRINT_JOB_STATUSES }).notNull().default("running"),
    result: text("result", { enum: PRINT_RESULTS }),
    startedAt: integer("started_at").notNull(),
    endedAt: integer("ended_at"),
    /**
     * SPOOLROOM saw the print from its start and hasn't lost track of it since: a server restart, an
     * MQTT reconnect, the printer coming back online or a long silence while it runs clears it
     * (usage.ts markTrackingGap), because a tray may have been used unseen in between.
     */
    observedFromStart: integer("observed_from_start", { mode: "boolean" }).notNull().default(false),
    /** Highest progress seen while the print ran (FAILED frames may reset it to 0). */
    lastPercent: integer("last_percent"),
    snapshot: text("snapshot", { mode: "json" }).$type<PrintSnapshotSlot[]>().notNull().default(sql`'[]'`),
    timeline: text("timeline", { mode: "json" }).$type<PrintTimelineEntry[]>().notNull().default(sql`'[]'`),
    fetchAttempts: integer("fetch_attempts").notNull().default(0),
    nextFetchAt: integer("next_fetch_at"),
    lastFetchError: text("last_fetch_error"),
    /** Matched cloud task: id, status (2 finished, 3 failed/cancelled), slicer weight for the whole job. */
    cloudTaskId: text("cloud_task_id"),
    cloudStatus: integer("cloud_status"),
    cloudWeightG: real("cloud_weight_g"),
    reviewReason: text("review_reason"),
    bookedAt: integer("booked_at"),
    /**
     * When the print-done notification for this print was decided (sent, or deliberately not sent:
     * end not seen, both channels off). Set once, before anything is sent, so a print is announced at
     * most once whatever restarts or repeated reports follow (src/lib/print-notify). Null = not yet,
     * or a print that ended before the feature shipped (never announced).
     */
    notifiedAt: integer("notified_at"),
    /**
     * Run-out warning (src/lib/print-notify/runout*.ts): the print's planned grams per slot and the
     * state of the lookup that found them (at most 3 Bambu Cloud task lookups in the first ~2
     * minutes, else the newest finished print of the same model), plus which slots were warned
     * about. Null = never looked at (prints before the feature, or not eligible). No CHECK: added by
     * a plain nullable ADD COLUMN; readers parse it leniently (runout.ts parseRunoutPlan).
     */
    planGramsJson: text("plan_grams_json", { mode: "json" }).$type<PrintRunoutPlan>(),
    /** When the first run-out warning for this print was claimed (before it was sent). Null = none. */
    runoutWarnedAt: integer("runout_warned_at"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("printer_sync_print_jobs_task_uq").on(t.serial, t.taskId).where(sql`${c(t.taskId)} is not null`),
    index("printer_sync_print_jobs_status_idx").on(t.status, t.nextFetchAt),
    index("printer_sync_print_jobs_serial_idx").on(t.serial, t.startedAt),
    index("printer_sync_print_jobs_ended_idx").on(t.endedAt),
    check("printer_sync_print_jobs_status_chk", inList(t.status, PRINT_JOB_STATUSES)),
    check("printer_sync_print_jobs_result_chk", sql`${c(t.result)} is null or ${inList(t.result, PRINT_RESULTS)}`),
    check("printer_sync_print_jobs_snapshot_json", jsonCheck(t.snapshot, "array")),
    check("printer_sync_print_jobs_timeline_json", jsonCheck(t.timeline, "array")),
    check("printer_sync_print_jobs_attempts_chk", sql`${c(t.fetchAttempts)} >= 0`),
  ],
);

export const printerSyncPrintUsage = sqliteTable(
  "printer_sync_print_usage",
  {
    id: integer("id").primaryKey(),
    jobId: integer("job_id")
      .notNull()
      .references(() => printerSyncPrintJobs.id, { onDelete: "cascade" }),
    unitIndex: integer("unit_index").notNull(),
    trayIndex: integer("tray_index").notNull(),
    spoolId: integer("spool_id").references(() => spools.id, { onDelete: "set null" }),
    /** Grams used from this slot (slicer estimate, scaled by progress for failed / cancelled prints). */
    grams: real("grams").notNull(),
    /** 1 = the whole slicer estimate; < 1 = scaled by progress or split at a backup-slot switch. */
    factor: real("factor").notNull().default(1),
    status: text("status", { enum: PRINT_USAGE_STATUSES }).notNull(),
    reason: text("reason"),
    filamentType: text("filament_type"),
    usageEventId: integer("usage_event_id").references(() => usageEvents.id, { onDelete: "set null" }),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("printer_sync_print_usage_slot_uq").on(t.jobId, t.unitIndex, t.trayIndex),
    index("printer_sync_print_usage_spool_idx").on(t.spoolId),
    check("printer_sync_print_usage_status_chk", inList(t.status, PRINT_USAGE_STATUSES)),
    check("printer_sync_print_usage_grams_chk", sql`${c(t.grams)} >= 0`),
    check("printer_sync_print_usage_factor_chk", sql`${c(t.factor)} >= 0 and ${c(t.factor)} <= 1`),
  ],
);

export const printerSyncPrompts = sqliteTable(
  "printer_sync_prompts",
  {
    id: integer("id").primaryKey(),
    kind: text("kind", { enum: SYNC_PROMPT_KINDS }).notNull(),
    status: text("status", { enum: SYNC_PROMPT_STATUSES }).notNull().default("open"),
    serial: text("serial"),
    unitIndex: integer("unit_index"),
    trayIndex: integer("tray_index"),
    locationId: integer("location_id").references(() => locations.id, { onDelete: "set null" }),
    printJobId: integer("print_job_id").references(() => printerSyncPrintJobs.id, { onDelete: "cascade" }),
    /** At most one open prompt per key (e.g. "claim:<serial>:0:1", "setup:<serial>"). */
    dedupeKey: text("dedupe_key").notNull(),
    /** Kind-specific facts (tray identity, detected units, review reason). Never tokens. */
    payload: text("payload", { mode: "json" }).$type<Record<string, unknown>>().notNull().default(sql`'{}'`),
    resolvedAt: integer("resolved_at"),
    resolution: text("resolution"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("printer_sync_prompts_open_uq").on(t.dedupeKey).where(sql`${c(t.status)} = 'open'`),
    index("printer_sync_prompts_status_idx").on(t.status, t.kind),
    check("printer_sync_prompts_kind_chk", inList(t.kind, SYNC_PROMPT_KINDS)),
    check("printer_sync_prompts_status_chk", inList(t.status, SYNC_PROMPT_STATUSES)),
    check("printer_sync_prompts_payload_json", jsonCheck(t.payload, "object")),
  ],
);

export type PrinterSyncTrayRow = typeof printerSyncTrays.$inferSelect;
export type PrinterSyncAmsBaselineRow = typeof printerSyncAmsBaselines.$inferSelect;
export type PrinterSyncSlotAssignmentRow = typeof printerSyncSlotAssignments.$inferSelect;
export type PrinterSyncPrintJobRow = typeof printerSyncPrintJobs.$inferSelect;
export type PrinterSyncPrintUsageRow = typeof printerSyncPrintUsage.$inferSelect;
export type PrinterSyncPromptRow = typeof printerSyncPrompts.$inferSelect;
