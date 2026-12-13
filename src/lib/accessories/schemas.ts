/**
 * Zod schemas for accessory and maintenance writes (pure, client-safe). Same leniency as the
 * inventory schemas: raw form strings and typed values both parse; "" means empty.
 */
import { z } from "zod";
import {
  ACCESSORY_KINDS,
  MAX_HOURS,
  NOZZLE_DIAMETERS,
  NOZZLE_MATERIALS,
  PLATE_TYPES,
} from "@/db/schema/accessories";
import { fields } from "@/lib/inventory/schemas";
import { knownDiameter } from "./spec";
import { CATALOG_REF_PATTERN } from "./catalog-shared";

/** Every key optional: services take raw form values and typed values alike; the schema decides. */
type Loose<T> = { [K in keyof T]?: unknown };

function blankToUndefined(v: unknown): unknown {
  return (typeof v === "string" && v.trim() === "") || v === null ? undefined : v;
}

function toNumber(v: unknown): unknown {
  if (typeof v !== "string") return v;
  const t = v.trim().replace(/\s*(h|hrs?|hours?|mm)$/i, "");
  if (t === "") return undefined;
  const n = Number(t);
  return Number.isFinite(n) ? n : v;
}

const hours = (label: string) =>
  z.preprocess(
    (v) => (v === undefined || v === null || (typeof v === "string" && v.trim() === "") ? 0 : toNumber(v)),
    z
      .number({ error: `${label}: enter hours as a number, like 120.` })
      .min(0, `${label} can't be negative.`)
      .max(MAX_HOURS, `${label}: that's more than ${MAX_HOURS.toLocaleString("en-US")} hours. Check the number.`),
  );

const diameter = z.preprocess(
  (v) => {
    const n = toNumber(blankToUndefined(v));
    return typeof n === "number" ? (knownDiameter(n) ?? n) : n;
  },
  z
    .number({ error: "Pick a nozzle size." })
    .refine((n) => (NOZZLE_DIAMETERS as readonly number[]).includes(n), "Pick 0.2, 0.4, 0.6 or 0.8 mm.")
    .optional(),
);

const fitsModels = z.preprocess(
  (v) => {
    const list = typeof v === "string" ? v.split(",") : Array.isArray(v) ? v : v === undefined || v === null ? [] : v;
    if (!Array.isArray(list)) return list;
    const out: string[] = [];
    for (const x of list) {
      const t = typeof x === "string" ? x.trim() : x;
      if (typeof t === "string" && t !== "" && !out.some((o) => o.toLowerCase() === t.toLowerCase())) out.push(t);
    }
    return out;
  },
  z.array(z.string().max(60, "Keep each model short.")).max(12, "At most 12 printer models."),
);

/** Kind + spec, checked together (a hotend needs size and material; a plate needs its type). */
const specShape = {
  kind: z.preprocess(blankToUndefined, z.enum(ACCESSORY_KINDS, { error: "Pick hotend or build plate." })),
  nozzleDiameterMm: diameter,
  nozzleMaterial: z.preprocess(blankToUndefined, z.enum(NOZZLE_MATERIALS, { error: "Pick the nozzle material." }).optional()),
  plateType: z.preprocess(blankToUndefined, z.enum(PLATE_TYPES, { error: "Pick the plate type." }).optional()),
};

type SpecLike = { kind: string; nozzleDiameterMm?: number; nozzleMaterial?: string; plateType?: string };

function checkSpec(v: SpecLike, ctx: z.RefinementCtx): void {
  if (v.kind === "hotend") {
    if (v.nozzleDiameterMm === undefined) ctx.addIssue({ code: "custom", path: ["nozzleDiameterMm"], message: "Pick a nozzle size." });
    if (v.nozzleMaterial === undefined) ctx.addIssue({ code: "custom", path: ["nozzleMaterial"], message: "Pick the nozzle material." });
  } else if (v.plateType === undefined) {
    ctx.addIssue({ code: "custom", path: ["plateType"], message: "Pick the plate type." });
  }
}

export const accessoryCreateSchema = z
  .object({
    ...specShape,
    label: fields.optionalText(80),
    fitsModels,
    locationId: fields.optionalId(),
    startHours: hours("Hours before SPOOLROOM"),
    notes: fields.optionalText(),
    quantity: z.preprocess(
      (v) => (v === undefined || v === null || v === "" ? 1 : toNumber(v)),
      z.number({ error: "Quantity is a whole number from 1 to 20." }).int("Quantity is a whole number from 1 to 20.").min(1).max(20, "Add at most 20 at a time."),
    ),
    /** Picked from the build plate / hotend catalog (accessory_catalog_items.ref). */
    catalogRef: z.preprocess(blankToUndefined, z.string().regex(CATALOG_REF_PATTERN, "Pick it from the catalog again.").optional()),
    /** Install the new item on this printer right away (quantity 1 only). */
    installOnPrinterId: fields.optionalId(),
    /** Where the item it replaces goes. */
    previousLocationId: fields.optionalId(),
  })
  .superRefine((v, ctx) => {
    checkSpec(v, ctx);
    if (v.installOnPrinterId && v.quantity !== 1) {
      ctx.addIssue({ code: "custom", path: ["quantity"], message: "Add one at a time to install it right away." });
    }
  });
export type AccessoryCreateInput = Loose<z.input<typeof accessoryCreateSchema>>;

/** Edits keep the kind; missing keys mean "unchanged". */
export const accessoryUpdateSchema = z.object({
  label: fields.optionalText(80),
  nozzleDiameterMm: specShape.nozzleDiameterMm,
  nozzleMaterial: specShape.nozzleMaterial,
  plateType: specShape.plateType,
  fitsModels: fitsModels.optional(),
  locationId: fields.optionalId(),
  startHours: hours("Hours before SPOOLROOM").optional(),
  notes: fields.optionalText(),
});
export type AccessoryUpdateInput = Loose<z.input<typeof accessoryUpdateSchema>>;

export const installSchema = z.object({
  accessoryId: fields.id("Accessory"),
  printerId: fields.id("Printer"),
  /** Where the one it replaces goes (blank = no place set). */
  previousLocationId: fields.optionalId(),
});
export type InstallInput = Loose<z.input<typeof installSchema>>;

export const removeSchema = z.object({
  accessoryId: fields.id("Accessory"),
  locationId: fields.optionalId(),
});
export type RemoveInput = Loose<z.input<typeof removeSchema>>;

export const stockRuleSchema = z
  .object({
    ...specShape,
    minInStock: z.preprocess(
      (v) => (v === undefined || v === null || v === "" ? 0 : toNumber(v)),
      z.number({ error: "Use a whole number from 0 to 999." }).int("Use a whole number from 0 to 999.").min(0, "Use a whole number from 0 to 999.").max(999, "Use a whole number from 0 to 999."),
    ),
  })
  .superRefine(checkSpec);
export type StockRuleInput = Loose<z.input<typeof stockRuleSchema>>;

export const printerStartHoursSchema = z.object({
  printerId: fields.id("Printer"),
  startHours: hours("Hours before SPOOLROOM"),
});

// ---------------------------------------------------------------------------
// Maintenance
// ---------------------------------------------------------------------------

const interval = z.preprocess(
  toNumber,
  z
    .number({ error: "Enter the interval in print hours, like 200." })
    .gt(0, "The interval must be more than 0 hours.")
    .max(MAX_HOURS, `Keep the interval under ${MAX_HOURS.toLocaleString("en-US")} hours.`),
);

export const taskCreateSchema = z
  .object({
    printerId: fields.optionalId(),
    accessoryId: fields.optionalId(),
    title: fields.requiredText("Job", 120),
    intervalHours: interval,
    /** Print hours since it was last done (0 = just done). */
    hoursSinceDone: hours("Hours since it was last done"),
    notes: fields.optionalText(),
  })
  .superRefine((v, ctx) => {
    if (!v.printerId === !v.accessoryId) ctx.addIssue({ code: "custom", path: ["target"], message: "Pick a printer or one hotend / plate." });
  });
export type TaskCreateInput = Loose<z.input<typeof taskCreateSchema>>;

export const taskUpdateSchema = z.object({
  title: fields.requiredText("Job", 120).optional(),
  intervalHours: interval.optional(),
  /** Set only to correct the count: hours since it was last done, as of now. */
  hoursSinceDone: z.preprocess(blankToUndefined, hours("Hours since it was last done").optional()),
  notes: fields.optionalText(),
});
export type TaskUpdateInput = Loose<z.input<typeof taskUpdateSchema>>;

export const markDoneSchema = z.object({
  taskId: fields.id("Job"),
  note: fields.optionalText(500),
});
export type MarkDoneInput = Loose<z.input<typeof markDoneSchema>>;

/** Accept (with optional other hours) or dismiss one SPOOLROOM suggestion for one hotend / plate. */
export const accessorySuggestionSchema = z.object({
  accessoryId: fields.id("Hotend or plate"),
  key: z.string().trim().min(1).max(60),
  intervalHours: z.preprocess(blankToUndefined, interval.optional()),
});
export type AccessorySuggestionInput = Loose<z.input<typeof accessorySuggestionSchema>>;
