// App settings (key -> JSON value) with defaults merged in.
import "server-only";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { appSettings, DEFAULT_APP_SETTINGS, type AppSettingKey, type AppSettingValues } from "@/db/schema/inventory";
import {
  cellsPerSheet,
  clampNudgeMm,
  DEFAULT_LABEL_TEMPLATE_ID,
  findLabelTemplate,
  isLabelTemplateId,
  type LabelTemplateId,
  type NudgeMm,
} from "@/lib/labels/templates";
import { nextCellAfter } from "@/lib/labels/plan";
import { parseInput, type DbLike } from "./db";
import { InventoryError } from "./errors";

const stickySchema = z.object({
  locationId: z.number().int().positive().optional(),
  vendor: z.string().trim().min(1).max(120).optional(),
});

/** One nudge axis in mm: numbers or numeric form strings, rounded to 0.25 and clamped to ±6. */
const nudgeAxisSchema = z.preprocess(
  (v) => (typeof v === "string" && v.trim() !== "" ? Number(v.trim()) : v),
  z.number({ error: "Enter the nudge in millimetres, like 0.5 or -1.25." }).transform(clampNudgeMm),
);
const nudgeSchema = z.object({ x: nudgeAxisSchema, y: nudgeAxisSchema });

const labelTemplateIdSchema = z.string().refine(isLabelTemplateId, "Pick one of the listed label sheets.");

const nextCellSchema = z
  .object({ templateId: labelTemplateIdSchema, index: z.number().int().min(0) })
  .refine((v) => v.index < cellsPerSheet(findLabelTemplate(v.templateId)!), {
    message: "That cell isn't on this label sheet.",
    path: ["index"],
  })
  .nullable();

/** Label photo monthly cap bounds in cents ($1 to $500). */
export const LABEL_PHOTO_CAP_MIN_CENTS = 100;
export const LABEL_PHOTO_CAP_MAX_CENTS = 50_000;

/** "Open too long" threshold bounds in days, and how many per-type overrides may be stored. */
export const DRYING_DAYS_MIN = 1;
export const DRYING_DAYS_MAX = 365;
export const DRYING_TYPES_MAX = 50;

/** Longest owner display name (Settings > People, "Your name"). */
export const OWNER_NAME_MAX_LENGTH = 40;

/** Cap on catalog_both_packaging_gtins (the oldest are dropped first). */
export const MAX_BOTH_PACKAGING_GTINS = 500;
const GTIN_RE = /^\d{8,14}$/;

/** Validators for stored values; an invalid stored value falls back to the default. */
const VALUE_SCHEMAS: { [K in AppSettingKey]: z.ZodType<AppSettingValues[K]> } = {
  currency: z.string().regex(/^[A-Z]{3}$/),
  default_vendor: z.string().max(120),
  label_template: labelTemplateIdSchema.nullable(),
  sticky_defaults: stickySchema,
  label_nudge_mm: nudgeSchema,
  label_next_cell: nextCellSchema,
  catalog_both_packaging_gtins: z.array(z.string().regex(GTIN_RE)).max(MAX_BOTH_PACKAGING_GTINS),
  label_photo_enabled: z.boolean(),
  translate_enabled: z.boolean(),
  label_photo_monthly_cap_cents: z.number().int().min(LABEL_PHOTO_CAP_MIN_CENTS).max(LABEL_PHOTO_CAP_MAX_CENTS),
  owner_display_name: z.string().trim().min(1).max(OWNER_NAME_MAX_LENGTH),
  alert_routes: z.object({
    // drying: added 2026-12-13; routes saved before it default to on, so earlier choices are kept.
    // print_done / print_failed: added 2026-12-13 (print-done notifications); missing = push on, Discord off.
    // weekly: added 2026-12-13 (weekly summary); missing = push on, Discord off.
    // print_runout: added 2026-12-13 (run-out warning mid-print); missing = push on, Discord off.
    // sale: added 2026-12-13 (sale alerts for staples); missing = push on, Discord off.
    push: z.object({
      stock: z.boolean(),
      sync: z.boolean(),
      spend: z.boolean(),
      drying: z.boolean().default(true),
      print_done: z.boolean().default(true),
      print_failed: z.boolean().default(true),
      print_runout: z.boolean().default(true),
      weekly: z.boolean().default(true),
      sale: z.boolean().default(true),
    }),
    discord: z.object({
      stock: z.boolean(),
      sync: z.boolean(),
      spend: z.boolean(),
      drying: z.boolean().default(true),
      print_done: z.boolean().default(false),
      print_failed: z.boolean().default(false),
      print_runout: z.boolean().default(false),
      weekly: z.boolean().default(false),
      sale: z.boolean().default(false),
    }),
  }),
  drying_open_days: z.object({
    defaultDays: z.number().int().min(DRYING_DAYS_MIN).max(DRYING_DAYS_MAX),
    byType: z
      .record(z.string().trim().min(1).max(80), z.number().int().min(DRYING_DAYS_MIN).max(DRYING_DAYS_MAX))
      .refine((r) => Object.keys(r).length <= DRYING_TYPES_MAX),
  }),
  weekly_summary: z.object({ day: z.number().int().min(0).max(6), hour: z.number().int().min(0).max(23) }),
};

export const settingsUpdateSchema = z
  .object({
    currency: z.preprocess(
      (v) => (typeof v === "string" ? v.trim().toUpperCase() : v),
      z.string().regex(/^[A-Z]{3}$/, "Use a 3-letter currency code like USD."),
    ),
    default_vendor: z.preprocess(
      (v) => (typeof v === "string" ? v.trim() : v),
      z.string().max(120, "Keep the vendor name to 120 characters or fewer."),
    ),
    label_template: z.preprocess(
      (v) => (typeof v === "string" && v.trim() === "" ? null : v),
      labelTemplateIdSchema.nullable(),
    ),
    sticky_defaults: stickySchema,
    label_nudge_mm: nudgeSchema,
    label_next_cell: nextCellSchema,
  })
  .partial();
export type SettingsUpdateInput = z.input<typeof settingsUpdateSchema>;

export function getSettings(db: DbLike): AppSettingValues {
  const rows = db.select().from(appSettings).all();
  const out: AppSettingValues = {
    ...DEFAULT_APP_SETTINGS,
    sticky_defaults: { ...DEFAULT_APP_SETTINGS.sticky_defaults },
    label_nudge_mm: { ...DEFAULT_APP_SETTINGS.label_nudge_mm },
    catalog_both_packaging_gtins: [],
    alert_routes: {
      push: { ...DEFAULT_APP_SETTINGS.alert_routes.push },
      discord: { ...DEFAULT_APP_SETTINGS.alert_routes.discord },
    },
    drying_open_days: { defaultDays: DEFAULT_APP_SETTINGS.drying_open_days.defaultDays, byType: {} },
    weekly_summary: { ...DEFAULT_APP_SETTINGS.weekly_summary },
  };
  for (const row of rows) {
    const key = row.key as AppSettingKey;
    const schema = VALUE_SCHEMAS[key];
    if (!schema) continue; // unknown keys are kept in the DB (and in backups) but not exposed
    const parsed = schema.safeParse(row.value);
    if (parsed.success) (out as unknown as Record<string, unknown>)[key] = parsed.data;
  }
  return out;
}

function upsert(db: DbLike, key: AppSettingKey, value: unknown): void {
  // Drizzle writes a JS null as SQL NULL (refused by the NOT NULL column); store JSON null instead.
  const stored = value === null ? sql`'null'` : value;
  db.insert(appSettings)
    .values({ key, value: stored })
    .onConflictDoUpdate({ target: appSettings.key, set: { value: stored, updatedAt: new Date() } })
    .run();
}

export function updateSettings(db: DbLike, partial: SettingsUpdateInput): AppSettingValues {
  const v = parseInput(settingsUpdateSchema, partial);
  db.transaction((tx) => {
    for (const [key, value] of Object.entries(v)) {
      if (value !== undefined) upsert(tx, key as AppSettingKey, value);
    }
  });
  return getSettings(db);
}

export function getStickyDefaults(db: DbLike): AppSettingValues["sticky_defaults"] {
  return getSettings(db).sticky_defaults;
}

/** Merges last-used values; null clears a value, undefined keeps it. */
export function rememberStickyDefaults(
  db: DbLike,
  values: { vendor?: string | null; locationId?: number | null },
): AppSettingValues["sticky_defaults"] {
  const current = { ...getStickyDefaults(db) };
  if (values.vendor !== undefined) {
    const vendor = values.vendor?.trim();
    if (vendor) current.vendor = vendor.slice(0, 120);
    else delete current.vendor;
  }
  if (values.locationId !== undefined) {
    if (values.locationId && Number.isSafeInteger(values.locationId) && values.locationId > 0) {
      current.locationId = values.locationId;
    } else delete current.locationId;
  }
  upsert(db, "sticky_defaults", current);
  return current;
}

// ---------------------------------------------------------------------------
// Catalog GTINs on both packagings
// ---------------------------------------------------------------------------

/** GTINs the owner marked as printed on both a spool box and a refill box (see markBothPackagingGtin). */
export function bothPackagingGtins(db: DbLike): Set<string> {
  return new Set(getSettings(db).catalog_both_packaging_gtins);
}

/**
 * Remembers that a catalog GTIN is on both a spool box and a refill box, so it is never pinned to
 * one packaging again and every scan asks (like a catalog format conflict). Idempotent; keeps the
 * newest MAX_BOTH_PACKAGING_GTINS. Stored in app_settings, so backups carry it.
 */
export function markBothPackagingGtin(db: DbLike, gtin: string): void {
  if (!GTIN_RE.test(gtin)) throw new InventoryError("invalid", "That isn't a catalog barcode.", "raw");
  const list = getSettings(db).catalog_both_packaging_gtins.filter((g) => g !== gtin);
  list.push(gtin);
  upsert(db, "catalog_both_packaging_gtins", list.slice(-MAX_BOTH_PACKAGING_GTINS));
}

/** Forgets that GTINs are on both packagings (the next catalog Add may pin them again). */
export function unmarkBothPackagingGtins(db: DbLike, gtins: readonly string[]): void {
  const current = getSettings(db).catalog_both_packaging_gtins;
  const next = current.filter((g) => !gtins.includes(g));
  if (next.length !== current.length) upsert(db, "catalog_both_packaging_gtins", next);
}

// ---------------------------------------------------------------------------
// Owner display name
// ---------------------------------------------------------------------------

const ownerNameSchema = z
  .string({ error: "Enter your name." })
  .trim()
  .min(1, "Enter your name.")
  .max(OWNER_NAME_MAX_LENGTH, `Keep it to ${OWNER_NAME_MAX_LENGTH} characters or fewer.`)
  .refine((v) => !/[\u0000-\u001f\u007f]/.test(v), "Use letters, digits, spaces and punctuation only.");

/** How the owner is named in "by <name>" and on invite pages (default "Owner"). */
export function getOwnerDisplayName(db: DbLike): string {
  return getSettings(db).owner_display_name;
}

/**
 * Saves the owner's display name (owner-only: the Settings > People action checks requireOwner).
 * Not part of settingsUpdateSchema, so the general settings form can't change it.
 */
export function setOwnerDisplayName(db: DbLike, name: unknown): string {
  const parsed = ownerNameSchema.safeParse(name);
  if (!parsed.success) {
    const message = parsed.error.issues[0]?.message ?? "Enter your name.";
    throw new InventoryError("invalid", message, "ownerName", { ownerName: message });
  }
  upsert(db, "owner_display_name", parsed.data);
  return parsed.data;
}

/** Reads one stored row without defaults (null when absent). */
export function getRawSetting(db: DbLike, key: string): unknown {
  return db.select().from(appSettings).where(eq(appSettings.key, key)).get()?.value ?? null;
}

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

export interface LabelSettings {
  /** The chosen sheet, or the default (Avery 5160) when none is chosen. */
  templateId: LabelTemplateId;
  /** Printer calibration applied to every cell. */
  nudgeMm: NudgeMm;
  /** Remembered next free cell on a partly used sheet (any template), or null. */
  nextCell: { templateId: LabelTemplateId; index: number } | null;
}

export function getLabelSettings(db: DbLike): LabelSettings {
  const s = getSettings(db);
  const templateId = isLabelTemplateId(s.label_template) ? s.label_template : DEFAULT_LABEL_TEMPLATE_ID;
  const next = s.label_next_cell;
  return {
    templateId,
    nudgeMm: { ...s.label_nudge_mm },
    nextCell: next && isLabelTemplateId(next.templateId) ? { templateId: next.templateId, index: next.index } : null,
  };
}

/** The start cell to offer for a template: the remembered next free cell when it's on that template, else 0. */
export function labelStartCell(settings: Pick<LabelSettings, "nextCell">, templateId: string): number {
  return settings.nextCell && settings.nextCell.templateId === templateId ? settings.nextCell.index : 0;
}

/** Saves the label printer nudge (rounded to 0.25 mm, clamped to ±6 mm). */
export function setLabelNudge(db: DbLike, nudge: { x: unknown; y: unknown }): NudgeMm {
  return updateSettings(db, { label_nudge_mm: nudge as NudgeMm }).label_nudge_mm;
}

/**
 * Remembers where the next print should start after `count` labels printed from `startCell` on
 * `templateId` (call it only once the owner confirms the print came out right). A used-up sheet
 * clears the memory, so the next print starts on a new sheet. Returns what was stored.
 */
export function rememberLabelNextCell(
  db: DbLike,
  templateId: string,
  startCell: number,
  count: number,
): LabelSettings["nextCell"] {
  const template = findLabelTemplate(templateId);
  if (!template || !isLabelTemplateId(templateId)) {
    throw new InventoryError("invalid", "Pick one of the listed label sheets.", "label_template");
  }
  let index: number;
  try {
    index = nextCellAfter(startCell, count, cellsPerSheet(template));
  } catch (e) {
    throw new InventoryError("invalid", e instanceof Error ? e.message : "That start cell isn't on this sheet.", "label_next_cell");
  }
  const value = index === 0 ? null : { templateId, index };
  updateSettings(db, { label_next_cell: value });
  return value;
}

/** Forgets the partly used sheet ("New sheet"). */
export function resetLabelNextCell(db: DbLike): void {
  updateSettings(db, { label_next_cell: null });
}

// ---------------------------------------------------------------------------
// Label photo parsing (Phase 4)
// ---------------------------------------------------------------------------

export interface LabelPhotoSettings {
  enabled: boolean;
  /** Hard monthly cap on the estimated spend, integer US cents. */
  capCents: number;
}

export function getLabelPhotoSettings(db: DbLike): LabelPhotoSettings {
  const s = getSettings(db);
  return { enabled: s.label_photo_enabled, capCents: s.label_photo_monthly_cap_cents };
}

/** Whether print names in other languages are translated to English (owner switch; the label photo switch and cap also apply). */
export function getTranslateEnabled(db: DbLike): boolean {
  return getSettings(db).translate_enabled;
}

export function setTranslateEnabled(db: DbLike, enabled: boolean): boolean {
  upsert(db, "translate_enabled", Boolean(enabled));
  return getTranslateEnabled(db);
}

/** "on" / "true" / "1" / "yes" / true mean on; anything else (an unticked checkbox sends nothing) means off. */
const enabledSchema = z.preprocess(
  (v) => (typeof v === "string" ? ["on", "true", "1", "yes"].includes(v.trim().toLowerCase()) : v === true),
  z.boolean(),
);

const CAP_DOLLARS_MESSAGE = "Enter the monthly limit in dollars, like 50.";

/** Whole or decimal dollars from a form ("50", "$50", "12.50"), $1 to $500, stored as integer cents. */
const capDollarsSchema = z.preprocess(
  (v) => {
    if (typeof v !== "string") return v;
    const t = v.trim().replace(/^\$\s*/, "");
    return /^\d{1,3}(\.\d{1,2})?$/.test(t) ? Number(t) : Number.NaN;
  },
  z
    .number({ error: CAP_DOLLARS_MESSAGE })
    .refine((n) => Number.isFinite(n), CAP_DOLLARS_MESSAGE)
    .refine(
      (n) => n >= LABEL_PHOTO_CAP_MIN_CENTS / 100 && n <= LABEL_PHOTO_CAP_MAX_CENTS / 100,
      `The monthly limit must be between $${LABEL_PHOTO_CAP_MIN_CENTS / 100} and $${LABEL_PHOTO_CAP_MAX_CENTS / 100}.`,
    )
    .transform((n) => Math.round(n * 100)),
);

export const labelPhotoSettingsSchema = z.object({ enabled: enabledSchema, capDollars: capDollarsSchema });
export type LabelPhotoSettingsInput = z.input<typeof labelPhotoSettingsSchema>;

// ---------------------------------------------------------------------------
// Alert routes (Phase 6)
// ---------------------------------------------------------------------------

/** Which alert groups go to web push and Discord. */
export function getAlertRoutes(db: DbLike): AppSettingValues["alert_routes"] {
  return getSettings(db).alert_routes;
}

/** Saves the owner's channel switches (the caller checks requireOwner). */
export function setAlertRoutes(db: DbLike, routes: AppSettingValues["alert_routes"]): AppSettingValues["alert_routes"] {
  const parsed = VALUE_SCHEMAS.alert_routes.safeParse(routes);
  if (!parsed.success) throw new InventoryError("invalid", "Those alert switches don't look right. Reload the page.");
  upsert(db, "alert_routes", parsed.data);
  return getAlertRoutes(db);
}

/** Saves the weekly summary's day and hour (the caller checks requireOwner). */
export function setWeeklySummarySchedule(db: DbLike, schedule: AppSettingValues["weekly_summary"]): AppSettingValues["weekly_summary"] {
  const parsed = VALUE_SCHEMAS.weekly_summary.safeParse(schedule);
  if (!parsed.success) throw new InventoryError("invalid", "Pick a day and an hour.");
  upsert(db, "weekly_summary", parsed.data);
  return getSettings(db).weekly_summary;
}

/** Saves label photo settings (on/off + cap in dollars). Throws InventoryError("invalid") with field errors. */
export function setLabelPhotoSettings(db: DbLike, input: LabelPhotoSettingsInput): LabelPhotoSettings {
  const v = parseInput(labelPhotoSettingsSchema, input);
  db.transaction((tx) => {
    upsert(tx, "label_photo_enabled", v.enabled);
    upsert(tx, "label_photo_monthly_cap_cents", v.capDollars);
  });
  return getLabelPhotoSettings(db);
}

// ---------------------------------------------------------------------------
// Drying log: "open too long" thresholds
// ---------------------------------------------------------------------------

/** The default and per-type day counts (SPOOLROOM's own default: 30 days for every type). */
export function getDryingOpenDays(db: DbLike): AppSettingValues["drying_open_days"] {
  return getSettings(db).drying_open_days;
}

/**
 * Saves the thresholds (the caller checks requireOwner). Type names are trimmed; a later duplicate of
 * the same type (case-insensitive) replaces an earlier one.
 */
export function setDryingOpenDays(db: DbLike, value: AppSettingValues["drying_open_days"]): AppSettingValues["drying_open_days"] {
  const parsed = VALUE_SCHEMAS.drying_open_days.safeParse(value);
  if (!parsed.success) {
    throw new InventoryError("invalid", `Use whole days from ${DRYING_DAYS_MIN} to ${DRYING_DAYS_MAX}.`, "defaultDays");
  }
  const byType: Record<string, number> = {};
  const seen = new Map<string, string>();
  for (const [name, days] of Object.entries(parsed.data.byType)) {
    const tidy = name.trim().replace(/\s+/g, " ");
    const key = tidy.toLowerCase();
    const prev = seen.get(key);
    if (prev !== undefined) delete byType[prev];
    seen.set(key, tidy);
    byType[tidy] = days;
  }
  const stored = { defaultDays: parsed.data.defaultDays, byType };
  upsert(db, "drying_open_days", stored);
  return getDryingOpenDays(db);
}
