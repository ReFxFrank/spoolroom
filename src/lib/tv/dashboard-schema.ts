/**
 * zod mirror of the GET /api/tv/dashboard body in docs/tv-api.md (pure). Tests validate
 * buildDashboard() and the route against it, strictly: an extra or misspelled field fails here
 * even though the TV would ignore it, so the contract and the server can't drift apart unnoticed.
 */
import { z } from "zod";

const hex = z.string().regex(/^#[0-9A-F]{6}$/, "uppercase #RRGGBB");
const pct = z.number().min(0).max(100);
const nonNegative = z.number().min(0);

export const tvSpoolSchema = z.strictObject({
  code: z.string().regex(/^S-\d{4,}$/),
  brand: z.string(),
  line: z.string(),
  material: z.string(),
  /** Optional in the contract (added 2026-12-12; older servers omit it); this server always sends it. */
  type: z.string().optional(),
  colorName: z.string(),
  hex: hex.nullable(),
  colors: z.array(hex).min(2).optional(),
  remainingG: nonNegative.optional(),
  remainingPct: pct.optional(),
  source: z.enum(["weighed", "estimate", "ams"]),
});

/** A tray the AMS has read but SPOOLROOM has no spool for ("Not in SPOOLROOM" on the TV). */
export const tvUnclaimedSchema = z.strictObject({
  material: z.string(),
  type: z.string().optional(),
  colorName: z.string(),
  hex: hex.nullable(),
});

/** The spool's product picture (added 2026-12-12): GET url with the TV token for a JPEG thumb. */
export const tvSlotPictureSchema = z
  .strictObject({
    key: z.string().regex(/^[0-9a-f]{32}$/),
    url: z.string().regex(/^\/api\/tv\/pictures\/[0-9a-f]{32}$/),
  })
  .refine((p) => p.url.endsWith(p.key), "the url names the key");

export const tvSlotSchema = z
  .strictObject({
    index: z.number().int().min(0),
    label: z.string().min(1),
    state: z.enum(["empty", "spool", "unknown"]),
    active: z.boolean(),
    spool: tvSpoolSchema.optional(),
    unclaimed: tvUnclaimedSchema.optional(),
    picture: tvSlotPictureSchema.optional(),
  })
  .refine((s) => s.picture === undefined || s.state === "spool", "only a slot with a SPOOLROOM spool carries a picture")
  .refine((s) => (s.state === "spool") === (s.spool !== undefined), "only state \"spool\" carries a spool, and it always does")
  .refine((s) => s.unclaimed === undefined || s.state === "unknown", "only state \"unknown\" carries unclaimed")
  .refine((s) => !(s.state === "empty" && s.active), "an empty slot is never active");

export const tvAmsUnitSchema = z.strictObject({
  id: z.string().min(1),
  label: z.string().min(1),
  model: z.string().min(1),
  humidityPct: pct.optional(),
  tempC: z.number().optional(),
  slots: z.array(tvSlotSchema),
});

export const tvRunoutSchema = z
  .strictObject({
    spoolCode: z.string().regex(/^S-\d{4,}$/),
    slotLabel: z.string().min(1).max(40),
    atPercent: z.number().int().min(1).max(100),
    text: z.string().min(1).max(120),
  })
  .refine((r) => r.text.startsWith(r.spoolCode), "the text names the spool");

export const tvPrinterSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  model: z.string().min(1),
  online: z.boolean(),
  state: z.enum(["idle", "printing", "paused", "finished", "failed", "offline"]),
  jobName: z.string().min(1).optional(),
  jobNameEnglish: z.string().min(1).max(200).optional(),
  progressPct: pct.optional(),
  remainingMin: nonNegative.optional(),
  layer: z.number().int().min(0).optional(),
  totalLayers: z.number().int().min(1).optional(),
  amsUnits: z.array(tvAmsUnitSchema),
  externalSpool: tvSlotSchema.optional(),
  /** Run-out warning while a print runs (added 2026-12-13, optional). */
  runout: tvRunoutSchema.optional(),
})
  .refine((p) => p.online || p.state === "offline", "a printer that isn't online reads offline")
  .refine((p) => p.runout === undefined || p.state === "printing" || p.state === "paused", "a run-out warning only while a print runs")
  .refine(
    (p) => p.state === "printing" || p.state === "paused" || ![...p.amsUnits.flatMap((u) => u.slots), ...(p.externalSpool ? [p.externalSpool] : [])].some((s) => s.active),
    "a slot is active only while its printer is printing or paused",
  );

export const tvLowStockSchema = z.strictObject({
  productName: z.string(),
  material: z.string(),
  type: z.string().optional(),
  colorName: z.string(),
  hex: hex.nullable(),
  spoolsLeft: z.number().int().min(0),
  totalRemainingG: nonNegative,
  /** True for an any-brand staple (type + color summed across brands); added 2026-12-13, optional. */
  anyBrand: z.literal(true).optional(),
});

export const tvAlertSchema = z.strictObject({
  kind: z.enum(["info", "warning", "error"]),
  message: z.string().min(1),
});

/** A maintenance job due soon or overdue (added 2026-12-12). */
export const tvMaintenanceSchema = z
  .strictObject({
    title: z.string().min(1),
    target: z.string(),
    state: z.enum(["due_soon", "overdue"]),
    hoursLeft: nonNegative.optional(),
    hoursOver: nonNegative.optional(),
  })
  .refine((m) => m.hoursOver === undefined || m.state === "overdue", "only an overdue job carries hoursOver")
  .refine((m) => m.hoursLeft === undefined || m.state === "due_soon", "only a job due soon carries hoursLeft");

/** A hotend or build plate spec below its reorder minimum (added 2026-12-12). */
export const tvAccessoryLowStockSchema = z
  .strictObject({
    kind: z.enum(["hotend", "build_plate"]),
    title: z.string().min(1),
    inStock: z.number().int().min(0),
    minInStock: z.number().int().min(1),
  })
  .refine((a) => a.inStock < a.minInStock, "listed only below its minimum");

export const tvDashboardSchema = z.strictObject({
  generatedAt: z.number().int(),
  refreshMs: z.number().int().min(5_000).max(600_000),
  printers: z.array(tvPrinterSchema),
  lowStock: z.array(tvLowStockSchema),
  alerts: z.array(tvAlertSchema),
  /** Optional in the contract (added 2026-12-12; older servers omit them); this server always sends both. */
  maintenance: z.array(tvMaintenanceSchema).max(20).optional(),
  accessoryLowStock: z.array(tvAccessoryLowStockSchema).optional(),
});

export type TvDashboardBody = z.infer<typeof tvDashboardSchema>;
