/**
 * Zod schemas for every inventory write, shared by Server Actions and the services (which parse
 * again, so a service can never be called with unchecked data). Pure (client-safe).
 *
 * Fields are lenient about *shape* and strict about *meaning*, so the same schema parses typed
 * service calls and raw form values:
 * - text: trimmed; "" -> null (optional fields) or "X is required"
 * - numbers / ids: numbers or numeric strings; "" -> null
 * - money: integer cents as a number, or a typed amount string ("24.99", "$24.99") -> cents
 * - dates: Date, epoch ms, "YYYY-MM-DD" (local midnight) or an ISO date-time; "" -> null
 * - hex: "abc123" / "#abc123" -> "#ABC123"; "" -> null
 * - lists: arrays, or comma-separated strings
 * - booleans: true/false, "on", "true", "1", "yes"
 * In update schemas a missing key means "leave unchanged" and null/"" means "clear".
 */
import { z } from "zod";
import {
  AMS_UNIT_KINDS,
  LOCATION_TYPES,
  PRODUCT_FORMATS,
  SPOOL_STATUSES,
  type SpoolStatus,
} from "@/db/schema/inventory";
import { parseDateInput, parseGramsText, parseMoneyToCents, stripThousandsSeparators } from "@/lib/format";
import { COLOR_FAMILIES, type ColorFamily } from "./color-family";
import { FILL_LEVELS, MAX_WEIGHT_G } from "./weights";

// ---------------------------------------------------------------------------
// Preprocessors
// ---------------------------------------------------------------------------

function trimOrNull(v: unknown): unknown {
  if (v === undefined || v === null) return v;
  if (typeof v === "string") {
    const t = v.trim();
    return t === "" ? null : t;
  }
  return v;
}

function toNumber(v: unknown): unknown {
  if (v === undefined || v === null) return v;
  if (typeof v === "string") {
    const raw = v.trim();
    if (raw === "") return null;
    // "1,234" is a thousands group; "24,99" is a decimal comma and stays raw so zod rejects it.
    const t = stripThousandsSeparators(raw);
    if (t === null) return v;
    const n = Number(t);
    return Number.isFinite(n) ? n : v;
  }
  return v;
}

/** Like toNumber, plus a trailing "g" ("1062 g"), the same parse as the weigh-in preview. */
function toGrams(v: unknown): unknown {
  if (typeof v !== "string") return v;
  if (v.trim() === "") return null;
  return parseGramsText(v) ?? v;
}

function toCents(v: unknown): unknown {
  if (v === undefined || v === null) return v;
  if (typeof v === "string") {
    if (v.trim() === "") return null;
    return parseMoneyToCents(v) ?? v;
  }
  return v;
}

function toDate(v: unknown): unknown {
  if (v === undefined || v === null) return v;
  if (v instanceof Date) return v;
  if (typeof v === "number") return Number.isFinite(v) ? new Date(v) : v;
  if (typeof v === "string") {
    const t = v.trim();
    if (t === "") return null;
    const local = parseDateInput(t);
    if (local) return local;
    if (/^\d{4}-\d{2}-\d{2}T/.test(t)) {
      const ms = Date.parse(t);
      if (Number.isFinite(ms)) return new Date(ms);
    }
    return t;
  }
  return v;
}

function toHex(v: unknown): unknown {
  const t = trimOrNull(v);
  if (typeof t !== "string") return t;
  return (t.startsWith("#") ? t : `#${t}`).toUpperCase();
}

function toList(v: unknown): unknown {
  if (v === undefined || v === null) return v;
  const raw = typeof v === "string" ? v.split(",") : Array.isArray(v) ? v : v;
  if (!Array.isArray(raw)) return raw;
  return raw.map((x) => (typeof x === "string" ? x.trim() : x)).filter((x) => x !== "" && x !== null && x !== undefined);
}

function toBool(v: unknown): unknown {
  if (typeof v === "boolean" || v === undefined) return v;
  if (v === null) return false;
  if (typeof v === "string") return ["on", "true", "1", "yes"].includes(v.trim().toLowerCase());
  if (typeof v === "number") return v !== 0;
  return v;
}

function blankToUndefined(v: unknown): unknown {
  return typeof v === "string" && v.trim() === "" ? undefined : v === null ? undefined : v;
}

// ---------------------------------------------------------------------------
// Field builders
// ---------------------------------------------------------------------------

const HEX_RGB = /^#[0-9A-F]{6}$/;
const HEX_RGBA = /^#[0-9A-F]{6}([0-9A-F]{2})?$/;

export const fields = {
  requiredText: (label: string, max = 200) =>
    z.preprocess(
      trimOrNull,
      z
        .string({ error: `${label} is required.` })
        .min(1, `${label} is required.`)
        .max(max, `${label} must be ${max} characters or fewer.`),
    ),
  optionalText: (max = 2000) =>
    z.preprocess(trimOrNull, z.string().max(max, `Keep this to ${max} characters or fewer.`).nullable().optional()),
  optionalUrl: () =>
    z.preprocess(
      trimOrNull,
      z
        .string()
        .max(2000)
        .refine((s) => /^https?:\/\/[^\s]+$/i.test(s), "Enter a full web address starting with https://")
        .nullable()
        .optional(),
    ),
  id: (label = "This") =>
    z.preprocess(toNumber, z.number({ error: `${label} is required.` }).int().positive(`${label} is required.`)),
  optionalId: () => z.preprocess(toNumber, z.number().int().positive().nullable().optional()),
  requiredGrams: (label: string, opts: { min?: number; allowZero?: boolean } = {}) =>
    z.preprocess(
      toGrams,
      z
        .number({ error: `Enter ${label} in grams.` })
        .refine((n) => (opts.allowZero ? n >= 0 : n > 0), `${label[0].toUpperCase()}${label.slice(1)} must be more than 0 g.`)
        .refine((n) => n <= MAX_WEIGHT_G, `That's more than ${MAX_WEIGHT_G / 1000} kg. Check the number.`),
    ),
  optionalGrams: (label = "This weight") =>
    z.preprocess(
      toGrams,
      z
        .number({ error: "Enter a weight in grams." })
        .min(0, `${label} can't be negative.`)
        .max(MAX_WEIGHT_G, `That's more than ${MAX_WEIGHT_G / 1000} kg. Check the number.`)
        .nullable()
        .optional(),
    ),
  optionalNumber: (min: number, max: number, message: string) =>
    z.preprocess(toNumber, z.number({ error: message }).min(min, message).max(max, message).nullable().optional()),
  optionalInt: (min: number, max: number, message: string) =>
    z.preprocess(toNumber, z.number({ error: message }).int(message).min(min, message).max(max, message).nullable().optional()),
  money: () =>
    z.preprocess(
      toCents,
      z
        .number({ error: "Enter an amount like 24.99." })
        .int("Enter an amount like 24.99.")
        .min(0, "Amounts can't be negative.")
        .max(100_000_000, "That amount is too large.")
        .nullable()
        .optional(),
    ),
  date: () => z.preprocess(toDate, z.date({ error: "Enter a valid date." }).nullable().optional()),
  hex: () => z.preprocess(toHex, z.string().regex(HEX_RGB, "Use a hex color like #1A2B3C.").nullable().optional()),
  hexWithAlpha: () =>
    z.preprocess(toHex, z.string().regex(HEX_RGBA, "Use a hex color like #1A2B3C or #1A2B3CFF.").nullable().optional()),
  hexList: () =>
    z.preprocess(
      (v) => {
        const list = toList(v);
        return Array.isArray(list) ? list.map(toHex) : list;
      },
      z.array(z.string().regex(HEX_RGB, "Use hex colors like #1A2B3C, separated by commas.")).max(16).optional(),
    ),
  textList: (max = 20) =>
    z.preprocess(toList, z.array(z.string().max(60, "Keep each entry short.")).max(max, `At most ${max} entries.`).optional()),
  bool: () => z.preprocess(toBool, z.boolean().optional()),
};

// ---------------------------------------------------------------------------
// Brands
// ---------------------------------------------------------------------------

export const brandInputSchema = z.object({
  name: fields.requiredText("Brand name", 120),
  website: fields.optionalUrl(),
  logoPath: fields.optionalText(500),
  defaultEmptySpoolWeightG: fields.optionalGrams("Empty spool weight"),
  barcodePrefixes: z.preprocess(
    toList,
    z.array(z.string().regex(/^\d{3,13}$/, "Barcode prefixes are 3 to 13 digits.")).max(20).optional(),
  ),
  notes: fields.optionalText(),
});
export const brandUpdateSchema = brandInputSchema.partial();
export type BrandInput = z.input<typeof brandInputSchema>;
export type BrandValues = z.output<typeof brandInputSchema>;
export type BrandUpdateInput = z.input<typeof brandUpdateSchema>;

// ---------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------

const productFields = z.object({
  brandId: fields.optionalId(),
  /** Alternative to brandId for quick add: an existing brand is matched case-insensitively, else created. */
  brandName: fields.optionalText(120),
  line: fields.optionalText(120),
  material: fields.requiredText("Material", 60),
  modifiers: fields.textList(),
  colorName: fields.requiredText("Color name", 120),
  colorHexes: fields.hexList(),
  storeHex: fields.hex(),
  amsHex: fields.hexWithAlpha(),
  bambuColorCode: z.preprocess(
    trimOrNull,
    z.string().regex(/^\d{5}$/, "Bambu color codes are 5 digits, like 10400.").nullable().optional(),
  ),
  bambuFilamentId: fields.optionalText(20),
  diameterMm: fields.optionalNumber(0.1, 5, "Diameter should be between 0.1 and 5 mm."),
  netWeightG: fields.requiredGrams("net weight"),
  format: z.preprocess(blankToUndefined, z.enum(PRODUCT_FORMATS, { error: "Pick spool, refill or bulk." }).optional()),
  emptySpoolWeightG: fields.optionalGrams("Empty spool weight"),
  density: fields.optionalNumber(0.1, 10, "Density should be between 0.1 and 10 g/cm³."),
  nozzleTempMinC: fields.optionalInt(0, 600, "Use a whole number of °C up to 600."),
  nozzleTempMaxC: fields.optionalInt(0, 600, "Use a whole number of °C up to 600."),
  bedTempMinC: fields.optionalInt(0, 200, "Use a whole number of °C up to 200."),
  bedTempMaxC: fields.optionalInt(0, 200, "Use a whole number of °C up to 200."),
  storeUrl: fields.optionalUrl(),
  defaultPriceCents: fields.money(),
  notes: fields.optionalText(),
});

type TempFields = {
  nozzleTempMinC?: number | null;
  nozzleTempMaxC?: number | null;
  bedTempMinC?: number | null;
  bedTempMaxC?: number | null;
};
function checkTemps(v: TempFields, ctx: z.RefinementCtx) {
  if (v.nozzleTempMinC != null && v.nozzleTempMaxC != null && v.nozzleTempMinC > v.nozzleTempMaxC) {
    ctx.addIssue({ code: "custom", path: ["nozzleTempMaxC"], message: "Max nozzle temp is below the min." });
  }
  if (v.bedTempMinC != null && v.bedTempMaxC != null && v.bedTempMinC > v.bedTempMaxC) {
    ctx.addIssue({ code: "custom", path: ["bedTempMaxC"], message: "Max bed temp is below the min." });
  }
}

export const productInputSchema = productFields.superRefine((v, ctx) => {
  if (v.brandId == null && !v.brandName) {
    ctx.addIssue({ code: "custom", path: ["brandId"], message: "Pick a brand or type a new one." });
  }
  checkTemps(v, ctx);
});
export const productUpdateSchema = productFields.partial().superRefine(checkTemps);
export type ProductInput = z.input<typeof productInputSchema>;
export type ProductValues = z.output<typeof productInputSchema>;
export type ProductUpdateInput = z.input<typeof productUpdateSchema>;

// ---------------------------------------------------------------------------
// Spools
// ---------------------------------------------------------------------------

/** Statuses a new spool can start in. */
export const NEW_SPOOL_STATUSES = ["ordered", "sealed", "open", "loaded"] as const satisfies readonly SpoolStatus[];
export type NewSpoolStatus = (typeof NEW_SPOOL_STATUSES)[number];

export const spoolCreateSchema = z.object({
  productId: fields.id("Product"),
  quantity: z.preprocess(
    (v) => (v === undefined || v === null || (typeof v === "string" && v.trim() === "") ? 1 : toNumber(v)),
    z.number({ error: "Enter how many." }).int("Enter a whole number.").min(1, "At least 1.").max(100, "At most 100 at a time."),
  ).optional(), // optional for callers; a missing value becomes 1 above
  status: z.preprocess(blankToUndefined, z.enum(NEW_SPOOL_STATUSES, { error: "Pick a status." }).default("sealed")),
  /** Per spool, not the order total. */
  pricePaidCents: fields.money(),
  purchaseId: fields.optionalId(),
  locationId: fields.optionalId(),
  orderedAt: fields.date(),
  receivedAt: fields.date(),
  openedAt: fields.date(),
  batchNumber: fields.optionalText(120),
  notes: fields.optionalText(),
  fill: z.preprocess(blankToUndefined, z.enum(FILL_LEVELS, { error: "Pick a fill level." }).optional()),
  remainingG: fields.optionalGrams("Remaining weight"),
});
export type SpoolCreateInput = z.input<typeof spoolCreateSchema>;
export type SpoolCreateValues = z.output<typeof spoolCreateSchema>;

export const spoolUpdateSchema = z
  .object({
    productId: fields.id("Product"),
    pricePaidCents: fields.money(),
    purchaseId: fields.optionalId(),
    locationId: fields.optionalId(),
    batchNumber: fields.optionalText(120),
    notes: fields.optionalText(),
    orderedAt: fields.date(),
    receivedAt: fields.date(),
    openedAt: fields.date(),
    emptiedAt: fields.date(),
    driedAt: fields.date(),
  })
  .partial();
export type SpoolUpdateInput = z.input<typeof spoolUpdateSchema>;

export const spoolStatusSchema = z.enum(SPOOL_STATUSES, { error: "Unknown status." });

export const weighInSchema = z.object({
  spoolId: fields.id("Spool"),
  grossG: fields.requiredGrams("the scale reading"),
  emptySpoolG: fields.optionalGrams("Empty spool weight"),
  saveEmptySpoolWeightTo: z.preprocess(blankToUndefined, z.enum(["product", "brand"]).nullable().optional()),
  note: fields.optionalText(500),
  occurredAt: fields.date(),
});
export type WeighInInput = z.input<typeof weighInSchema>;

export const manualRemainingSchema = z.object({
  spoolId: fields.id("Spool"),
  remainingG: fields.requiredGrams("the remaining weight", { allowZero: true }),
  note: fields.optionalText(500),
  /** When it was set (an offline change keeps its own time); defaults to now. */
  occurredAt: fields.date(),
});
export type ManualRemainingInput = z.input<typeof manualRemainingSchema>;

/** Most spools one bulk move (or its Undo) takes. */
export const MAX_BULK_MOVE = 1000;

const bulkSpoolId = z.number({ error: "Pick spools to move." }).int().positive().max(2_147_483_647);
const bulkLocationId = z.number({ error: "Pick a location." }).int().positive().max(2_147_483_647).nullable();

/** "Move to…" for selected spools: 1-1000 distinct spool ids and a location (null = no location). */
export const bulkMoveSchema = z.object({
  spoolIds: z
    .array(bulkSpoolId, { error: "Pick spools to move." })
    .min(1, "Pick spools to move.")
    .max(MAX_BULK_MOVE, `Move at most ${MAX_BULK_MOVE} spools at a time.`)
    .refine((ids) => new Set(ids).size === ids.length, "Each spool can be picked only once."),
  locationId: bulkLocationId,
});
export type BulkMoveInput = z.input<typeof bulkMoveSchema>;

/** Undo of a bulk move: each spool goes back to `fromLocationId` if it is still at `toLocationId`. */
export const bulkMoveUndoSchema = z.object({
  moves: z
    .array(z.object({ spoolId: bulkSpoolId, fromLocationId: bulkLocationId, toLocationId: bulkLocationId }), {
      error: "Nothing to undo.",
    })
    .min(1, "Nothing to undo.")
    .max(MAX_BULK_MOVE, "Nothing to undo.")
    .refine((m) => new Set(m.map((x) => x.spoolId)).size === m.length, "Each spool can be undone only once."),
});
export type BulkMoveUndoInput = z.input<typeof bulkMoveUndoSchema>;

// ---------------------------------------------------------------------------
// Locations and printers
// ---------------------------------------------------------------------------

/** Types that can be created by hand. AMS slots are created with their AMS unit. */
export const MANUAL_LOCATION_TYPES = LOCATION_TYPES.filter((t) => t !== "ams_slot") as Exclude<
  (typeof LOCATION_TYPES)[number],
  "ams_slot"
>[];

export const locationInputSchema = z.object({
  name: fields.requiredText("Name", 120),
  type: z.preprocess(
    blankToUndefined,
    z
      .enum(LOCATION_TYPES, { error: "Pick a location type." })
      .refine((t) => t !== "ams_slot", "AMS slots are added with their AMS unit.")
      .default("shelf"),
  ),
  parentId: fields.optionalId(),
  sortOrder: fields.optionalInt(-100000, 100000, "Use a whole number."),
  notes: fields.optionalText(),
});
export const locationUpdateSchema = z.object({
  name: fields.requiredText("Name", 120),
  type: z.preprocess(blankToUndefined, z.enum(LOCATION_TYPES, { error: "Pick a location type." })),
  parentId: fields.optionalId(),
  sortOrder: fields.optionalInt(-100000, 100000, "Use a whole number."),
  notes: fields.optionalText(),
}).partial();
export type LocationInput = z.input<typeof locationInputSchema>;
export type LocationUpdateInput = z.input<typeof locationUpdateSchema>;

export const printerInputSchema = z.object({
  name: fields.requiredText("Printer name", 80),
  model: z.preprocess(
    (v) => trimOrNull(v) ?? undefined,
    z.string().max(60, "Keep the model short.").default("other"),
  ),
  serial: fields.optionalText(64),
  notes: fields.optionalText(),
});
export const printerUpdateSchema = z.object({
  name: fields.requiredText("Printer name", 80),
  model: fields.requiredText("Model", 60),
  serial: fields.optionalText(64),
  notes: fields.optionalText(),
}).partial();
export type PrinterInput = z.input<typeof printerInputSchema>;
export type PrinterUpdateInput = z.input<typeof printerUpdateSchema>;

export const amsUnitInputSchema = z.object({
  printerId: fields.id("Printer"),
  kind: z.preprocess(blankToUndefined, z.enum(AMS_UNIT_KINDS, { error: "Pick an AMS type." })),
  unitIndex: fields.optionalInt(0, 255, "Unit index is a whole number from 0 to 255."),
  name: fields.optionalText(60),
});
export type AmsUnitInput = z.input<typeof amsUnitInputSchema>;

// ---------------------------------------------------------------------------
// Purchases
// ---------------------------------------------------------------------------

const purchaseFields = z.object({
  vendor: fields.requiredText("Vendor", 120),
  orderNumber: fields.optionalText(120),
  orderedAt: fields.date(),
  receivedAt: fields.date(),
  subtotalCents: fields.money(),
  shippingCents: fields.money(),
  taxCents: fields.money(),
  discountCents: fields.money(),
  totalCents: fields.money(),
  currency: z.preprocess(
    (v) => {
      const t = trimOrNull(v);
      return typeof t === "string" ? t.toUpperCase() : t ?? undefined;
    },
    z.string().regex(/^[A-Z]{3}$/, "Use a 3-letter currency code like USD.").optional(),
  ),
  notes: fields.optionalText(),
  spoolIds: z.preprocess(
    (v) => {
      const list = toList(v);
      return Array.isArray(list) ? list.map(toNumber) : list;
    },
    z.array(z.number().int().positive()).max(500).optional(),
  ),
});
export const purchaseInputSchema = purchaseFields;
export const purchaseUpdateSchema = purchaseFields.omit({ spoolIds: true }).partial();
export type PurchaseInput = z.input<typeof purchaseInputSchema>;
export type PurchaseUpdateInput = z.input<typeof purchaseUpdateSchema>;

// ---------------------------------------------------------------------------
// Inventory list filters (URL search params)
// ---------------------------------------------------------------------------

export const SPOOL_SORTS = ["recent", "remaining_asc", "remaining_desc", "code", "color"] as const;
export type SpoolSort = (typeof SPOOL_SORTS)[number];

export interface SpoolFilters {
  q?: string;
  /** Default: every status except archived. */
  status?: SpoolStatus[];
  brandId?: number;
  material?: string;
  colorFamily?: ColorFamily;
  /** Includes spools in child locations. */
  locationId?: number;
  /** Spools in any slot of this printer. */
  printerId?: number;
  productId?: number;
  /** Only spools that are nearly used up (isLowSpool). */
  low?: boolean;
  sort?: SpoolSort;
}

/** Below this share of its filament an opened spool counts as low. */
export const LOW_SHARE = 0.25;

/**
 * An open or loaded spool with less than a quarter of its filament left. A sealed one is full
 * whatever its grams say, an empty or archived one has nothing to run out of.
 */
export function isLowSpool(s: { status: SpoolStatus; remainingG: number; initialNetG: number }): boolean {
  return (s.status === "open" || s.status === "loaded") && s.initialNetG > 0 && s.remainingG < s.initialNetG * LOW_SHARE;
}

type SearchParamsLike = Record<string, string | string[] | undefined> | URLSearchParams;

/** Lenient parse of /inventory search params: anything invalid is dropped, never thrown. */
export function parseSpoolFilters(params: SearchParamsLike): SpoolFilters {
  const all = (key: string): string[] => {
    if (params instanceof URLSearchParams) return params.getAll(key);
    const v = params[key];
    return v === undefined ? [] : Array.isArray(v) ? v : [v];
  };
  const one = (key: string): string | undefined => {
    const v = all(key)[0]?.trim();
    return v ? v : undefined;
  };
  const posInt = (key: string): number | undefined => {
    const v = one(key);
    if (!v || !/^\d{1,9}$/.test(v)) return undefined;
    const n = Number(v);
    return n > 0 ? n : undefined;
  };

  const filters: SpoolFilters = {};
  const q = one("q");
  if (q) filters.q = q.slice(0, 200);
  const statuses = all("status")
    .flatMap((s) => s.split(","))
    .map((s) => s.trim())
    .filter((s): s is SpoolStatus => (SPOOL_STATUSES as readonly string[]).includes(s));
  if (all("status").some((s) => s.trim() === "all")) filters.status = [...SPOOL_STATUSES];
  else if (statuses.length) filters.status = [...new Set(statuses)];
  const brandId = posInt("brand") ?? posInt("brandId");
  if (brandId) filters.brandId = brandId;
  const material = one("material");
  if (material) filters.material = material.slice(0, 60);
  const color = one("color") ?? one("colorFamily");
  if (color && (COLOR_FAMILIES as readonly string[]).includes(color)) filters.colorFamily = color as ColorFamily;
  const locationId = posInt("location") ?? posInt("locationId");
  if (locationId) filters.locationId = locationId;
  const printerId = posInt("printer") ?? posInt("printerId");
  if (printerId) filters.printerId = printerId;
  const productId = posInt("product") ?? posInt("productId");
  if (productId) filters.productId = productId;
  if (one("low") === "1") filters.low = true;
  const sort = one("sort");
  if (sort && (SPOOL_SORTS as readonly string[]).includes(sort)) filters.sort = sort as SpoolSort;
  return filters;
}

// ---------------------------------------------------------------------------
// Form helpers for Server Actions
// ---------------------------------------------------------------------------

/**
 * FormData -> plain object for schema parsing. Keys listed in `arrays` collect every value
 * (multi-selects, repeated checkboxes); other keys keep their last value. File entries are skipped.
 */
export function formDataToObject(formData: FormData, arrays: readonly string[] = []): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const key of new Set(formData.keys())) {
    if (key.startsWith("$ACTION")) continue;
    const values = formData.getAll(key).filter((v): v is string => typeof v === "string");
    if (arrays.includes(key)) out[key] = values;
    else if (values.length) out[key] = values[values.length - 1];
  }
  return out;
}

/** First message per field ("name", "colorHexes.1" -> "colorHexes"), for ActionState.fieldErrors. */
export function zodFieldErrors(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.length ? String(issue.path[0]) : "_form";
    if (!(key in out)) out[key] = issue.message;
  }
  return out;
}

/** One-line summary of a ZodError for a form-level message. */
export function zodMessage(error: z.ZodError): string {
  return error.issues[0]?.message ?? "Check the highlighted fields.";
}
