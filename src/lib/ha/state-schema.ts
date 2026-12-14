/**
 * zod mirror of the GET /api/ha/v1/state body in docs/home-assistant.md (pure). Tests validate
 * buildHaState() and the route against it, strictly: an extra or misspelled field fails here, so the
 * written contract and the server can't drift apart unnoticed. v1 only ever gains fields.
 */
import { z } from "zod";

const hex = z.string().regex(/^#[0-9A-F]{6}$/, "uppercase #RRGGBB");
const pct = z.number().min(0).max(100);
const nonNegative = z.number().min(0);
const count = z.number().int().min(0);
const isoTime = z.iso.datetime();

export const haSlotSchema = z
  .strictObject({
    unit: z.string().min(1),
    label: z.string().min(1),
    state: z.enum(["spool", "empty", "unknown"]),
    active: z.boolean(),
    inSpoolroom: z.boolean(),
    spoolCode: z.string().regex(/^S-\d{4,}$/).nullable(),
    brand: z.string().min(1).nullable(),
    material: z.string().min(1).nullable(),
    type: z.string().min(1).nullable(),
    colorName: z.string().min(1).nullable(),
    hex: hex.nullable(),
    remainingG: nonNegative.nullable(),
    remainingPct: pct.nullable(),
    remainingSource: z.enum(["weighed", "estimate", "ams"]).nullable(),
  })
  .refine((s) => (s.state === "spool") === s.inSpoolroom, "only state \"spool\" is in SPOOLROOM, and it always is")
  .refine((s) => s.inSpoolroom === (s.spoolCode !== null), "a SPOOLROOM spool always has its code")
  .refine((s) => !(s.state === "empty" && s.active), "an empty slot is never active");

export const haPrinterSchema = z
  .strictObject({
    id: z.string().regex(/^prn_[0-9a-f]{10}$/),
    slug: z.string().regex(/^[\p{Ll}\p{Lo}\p{Lm}\p{N}_]+$/u),
    name: z.string().min(1),
    model: z.string().min(1).nullable(),
    source: z.enum(["bambu", "manual"]),
    online: z.boolean().nullable(),
    state: z.enum(["idle", "printing", "paused", "finished", "failed", "offline"]).nullable(),
    printing: z.boolean(),
    jobName: z.string().min(1).nullable(),
    jobNameEnglish: z.string().min(1).nullable(),
    progressPct: pct.nullable(),
    remainingMin: count.nullable(),
    finishesAt: isoTime.nullable(),
    layer: count.nullable(),
    totalLayers: count.nullable(),
    amsUnits: z.array(
      z.strictObject({
        label: z.string().min(1),
        model: z.string().min(1),
        humidityPct: count.nullable(),
        tempC: z.number().nullable(),
      }),
    ),
    slots: z.array(haSlotSchema),
    runout: z
      .strictObject({
        spoolCode: z.string().regex(/^S-\d{4,}$/),
        slotLabel: z.string().min(1).max(40),
        atPercent: z.number().int().min(1).max(100),
        text: z.string().min(1).max(120),
      })
      .nullable(),
  })
  .refine((p) => p.runout === null || p.printing, "a run-out warning only while printing")
  .refine((p) => (p.source === "manual") === (p.online === null), "only a printer set up by hand has online null")
  .refine((p) => (p.online === null) === (p.state === null), "online and state are null together")
  .refine((p) => p.printing === (p.state === "printing" || p.state === "paused"), "printing = printing or paused")
  .refine((p) => p.online !== false || p.state === "offline", "an offline printer reads offline")
  .refine((p) => p.printing || p.finishesAt === null, "finishesAt only while printing")
  .refine((p) => p.printing || p.slots.every((s) => !s.active), "no active slot unless printing");

const stapleKind = z.enum(["product", "any_brand"]);

export const haLowStockSchema = z
  .strictObject({
    kind: stapleKind,
    name: z.string().min(1),
    brand: z.string().min(1).nullable(),
    type: z.string(),
    colorName: z.string(),
    hex: hex.nullable(),
    sealed: count,
    spoolsLeft: count,
    gramsLeft: nonNegative,
    onOrder: count,
    reasons: z.array(z.enum(["sealed", "grams", "days"])).min(1),
    daysLeft: nonNegative.nullable(),
    daysLeftText: z.string().min(1).nullable(),
  })
  .refine((s) => (s.kind === "any_brand") === (s.brand === null), "only an any-brand rule has no brand")
  .refine((s) => (s.daysLeft === null) === (s.daysLeftText === null), "days and their wording come together");

export const haStapleSchema = z
  .strictObject({
    kind: stapleKind,
    name: z.string().min(1),
    brand: z.string().min(1).nullable(),
    type: z.string(),
    colorName: z.string(),
    hex: hex.nullable(),
    low: z.boolean(),
    spoolsLeft: count,
    gramsLeft: nonNegative,
    onOrder: count,
    gramsPerDay: nonNegative.nullable(),
    daysLeft: nonNegative.nullable(),
    daysLeftText: z.string().min(1),
    minDays: z.number().int().min(1).max(365).nullable(),
  })
  .refine((s) => (s.kind === "any_brand") === (s.brand === null), "only an any-brand rule has no brand")
  .refine((s) => (s.gramsPerDay === null) === (s.daysLeft === null), "a pace and days left come together");

export const haStateSchema = z
  .strictObject({
    app: z.literal("spoolroom"),
    apiVersion: z.literal(1),
    generatedAt: isoTime,
    summary: z.strictObject({
      spoolsOnHand: count,
      spoolsSealed: count,
      spoolsOpen: count,
      spoolsLoaded: count,
      spoolsOrdered: count,
      gramsOnHand: nonNegative,
      lowStockCount: count,
      accessoryLowStockCount: count,
      maintenanceDueCount: count,
      maintenanceOverdueCount: count,
      printsRunning: count,
      printerCount: count,
      printersOnline: count,
      runoutWarningCount: count,
      soonestRunOut: z.strictObject({ name: z.string().min(1), daysLeft: nonNegative, daysLeftText: z.string().min(1) }).nullable(),
    }),
    printers: z.array(haPrinterSchema),
    lowStock: z.array(haLowStockSchema),
    staples: z.array(haStapleSchema),
    accessoryLowStock: z.array(
      z.strictObject({
        kind: z.enum(["hotend", "build_plate"]),
        title: z.string().min(1),
        inStock: count,
        minInStock: count,
      }),
    ),
    maintenance: z.array(
      z
        .strictObject({
          title: z.string().min(1),
          target: z.string().min(1),
          state: z.enum(["due_soon", "overdue"]),
          hoursLeft: nonNegative.nullable(),
          hoursOver: nonNegative.nullable(),
        })
        .refine((m) => (m.state === "due_soon" ? m.hoursLeft !== null && m.hoursOver === null : m.hoursOver !== null && m.hoursLeft === null), "hoursLeft when due soon, hoursOver when overdue"),
    ),
    lastPrint: z
      .strictObject({
        name: z.string().min(1),
        nameEnglish: z.string().min(1).nullable(),
        printer: z.string().min(1).nullable(),
        result: z.enum(["finished", "failed", "unknown"]),
        startedAt: isoTime,
        endedAt: isoTime,
        durationMin: count.nullable(),
        grams: nonNegative.nullable(),
      })
      .nullable(),
    alerts: z.array(z.strictObject({ kind: z.enum(["info", "warning", "error"]), message: z.string().min(1) })),
  })
  .refine((s) => s.summary.lowStockCount === s.lowStock.length, "lowStockCount counts lowStock")
  .refine((s) => s.summary.accessoryLowStockCount === s.accessoryLowStock.length, "accessoryLowStockCount counts accessoryLowStock")
  .refine((s) => s.summary.printerCount === s.printers.length, "printerCount counts printers")
  .refine((s) => s.summary.printsRunning === s.printers.filter((p) => p.printing).length, "printsRunning counts printing printers")
  .refine((s) => s.summary.maintenanceDueCount >= s.maintenance.length, "maintenanceDueCount covers the list")
  .refine((s) => new Set(s.printers.map((p) => p.slug)).size === s.printers.length, "slugs are unique");

export type HaStateBody = z.infer<typeof haStateSchema>;
