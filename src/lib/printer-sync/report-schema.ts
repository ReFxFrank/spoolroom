import { z } from "zod";

// Lenient zod schemas for the JSON a Bambu printer publishes on device/<serial>/report (cloud MQTT).
// Pure and client-safe. Rules:
// - Unknown keys are stripped (z.object default), so new firmware fields never break parsing.
// - Every field is optional and tolerant: numbers may arrive as strings ("tray_weight":"1000"),
//   ids as strings or numbers. A value we can't read becomes undefined (= "not in this frame"),
//   never an error, so one odd field can't drop a whole frame.
// - Hex bitfields (tray_exist_bits, info) stay strings here; ams-model.ts decodes them.
// Field names follow the wire format. Meanings: see ams-model.ts and parse.ts.

function toNumber(v: unknown): number | undefined {
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v === "string") {
    const s = v.trim();
    if (s === "") return undefined;
    const n = Number(s);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

function toInt(v: unknown): number | undefined {
  const n = toNumber(v);
  return n !== undefined && Number.isInteger(n) ? n : undefined;
}

function toText(v: unknown): string | undefined {
  if (typeof v === "string") return v;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return undefined;
}

function toBool(v: unknown): boolean | undefined {
  if (typeof v === "boolean") return v;
  if (v === 1 || v === "1" || v === "true") return true;
  if (v === 0 || v === "0" || v === "false") return false;
  return undefined;
}

/** Number, or a decimal string holding one. */
export const num = z.unknown().transform(toNumber).optional();
/** Integer, or a decimal string holding one. */
export const int = z.unknown().transform(toInt).optional();
/** String (numbers are stringified: some firmware sends ids as numbers). */
export const text = z.unknown().transform(toText).optional();
export const bool = z.unknown().transform(toBool).optional();
/** Hex bitfield / hex int as the printer sends it ("f", "10eff", "1003"); a plain number is kept as its hex string. */
export const hex = z
  .unknown()
  .transform((v) => {
    if (typeof v === "number" && Number.isInteger(v) && v >= 0) return v.toString(16);
    if (typeof v === "string" && /^(0x)?[0-9a-f]+$/i.test(v.trim())) return v.trim().replace(/^0x/i, "");
    return undefined;
  })
  .optional();

/** Array whose unreadable items are dropped. Not an array -> undefined. */
function lenientArray<T>(item: z.ZodType<T>) {
  return z
    .unknown()
    .transform((v) => {
      if (!Array.isArray(v)) return undefined;
      const out: T[] = [];
      for (const x of v) {
        const r = item.safeParse(x);
        if (r.success && r.data !== undefined) out.push(r.data);
      }
      return out;
    })
    .optional();
}

/** Lenient object: anything that isn't a plain object becomes undefined instead of failing the parent. */
function lenientObject<S extends z.ZodRawShape>(shape: S) {
  const schema = z.object(shape);
  return z
    .unknown()
    .transform((v) => {
      if (v === null || typeof v !== "object" || Array.isArray(v)) return undefined;
      const r = schema.safeParse(v);
      return r.success ? r.data : undefined;
    })
    .optional();
}

// ---------------------------------------------------------------------------
// Trays (ams.ams[].tray[], vt_tray, vir_slot[])
// ---------------------------------------------------------------------------

const trayFields = z.object({
  id: int,
  /** Newer firmware bitfield (spool/metadata/motion/steady/rfid + remain fetch status). The P1S never sends it. */
  state: int,
  tray_info_idx: text,
  tray_type: text,
  tray_sub_brands: text,
  tray_color: text,
  cols: lenientArray(z.string()),
  ctype: int,
  tray_weight: num,
  tray_diameter: num,
  remain: num,
  remain_g: num,
  tag_uid: text,
  tray_uuid: text,
  tray_id_name: text,
  print_status: int,
});

export type RawTray = z.output<typeof trayFields> & {
  /** True when the object had no key but `id`: the printer's way of saying "this slot is empty". */
  bare: boolean;
};

export const rawTraySchema: z.ZodType<RawTray> = z
  .record(z.string(), z.unknown())
  .transform((obj) => ({ ...trayFields.parse(obj), bare: Object.keys(obj).every((k) => k === "id") }));

// ---------------------------------------------------------------------------
// AMS block
// ---------------------------------------------------------------------------

export const rawAmsUnitSchema = z.object({
  id: int,
  /** Hex bitfield: unit type (bits 0-3), extruder (8-11), remain estimate version (30-31). */
  info: hex,
  /** Humidity level 1-5 (not percent). */
  humidity: int,
  /** Humidity percent (AMS 2 Pro / AMS HT). */
  humidity_raw: num,
  temp: num,
  tray: lenientArray(rawTraySchema),
});
export type RawAmsUnit = z.output<typeof rawAmsUnitSchema>;

export const rawAmsBlockSchema = z.object({
  ams: lenientArray(rawAmsUnitSchema),
  ams_exist_bits: hex,
  tray_exist_bits: hex,
  tray_is_bbl_bits: hex,
  tray_read_done_bits: hex,
  tray_reading_bits: hex,
  tray_now: int,
  tray_pre: int,
  tray_tar: int,
  insert_flag: bool,
  power_on_flag: bool,
  calibrate_remain_flag: bool,
  version: int,
});
export type RawAmsBlock = z.output<typeof rawAmsBlockSchema>;

// ---------------------------------------------------------------------------
// device.extruder (newer printers, P2S included)
// ---------------------------------------------------------------------------

export const rawExtruderSchema = z.object({
  id: int,
  /** Current source tray, unit << 8 | tray (0xFFFF / 0xFF = none). */
  snow: int,
  /** Previous source tray. */
  spre: int,
  /** Target source tray. */
  star: int,
  /** Bitfield; bit 1 (0x2) = filament sensor of this extruder detects filament. */
  info: int,
});
export type RawExtruder = z.output<typeof rawExtruderSchema>;

/** device.nozzle.info[] (P2S, H2 series): one entry per nozzle. */
export const rawNozzleSchema = z.object({
  id: int,
  /** mm, e.g. 0.4. */
  diameter: num,
  /** Type code, e.g. "HS01" (decoded in src/lib/accessories/spec.ts parseNozzleType). */
  type: text,
});
export type RawNozzle = z.output<typeof rawNozzleSchema>;

const rawDeviceSchema = lenientObject({
  nozzle: lenientObject({ info: lenientArray(rawNozzleSchema) }),
  extruder: lenientObject({
    /** Low 4 bits = extruder count; next 4 bits = active extruder. */
    state: int,
    info: lenientArray(rawExtruderSchema),
  }),
});

// ---------------------------------------------------------------------------
// print.* (push_status and project_file)
// ---------------------------------------------------------------------------

export const rawPrintSchema = z.object({
  command: text,
  /** 0 = full ("all") message, 1 = delta ("diff") message (Bambu Studio DeviceManager). */
  msg: int,
  sequence_id: text,
  gcode_state: text,
  mc_percent: num,
  mc_remaining_time: num,
  layer_num: int,
  total_layer_num: int,
  /** P2S also nests layer info here. */
  "3D": lenientObject({ layer_num: int, total_layer_num: int }),
  task_id: text,
  subtask_id: text,
  subtask_name: text,
  gcode_file: text,
  print_type: text,
  /** Newer firmware: slicer filament -> tray, encoded unit << 8 | tray (0xFFFF = unused). Part of the full status. */
  mapping: lenientArray(z.number().int()),
  /** project_file echo (older firmware, once at job start): flat slot per filament (-1 unused). */
  ams_mapping: lenientArray(z.union([z.number().int(), z.string().regex(/^-?\d+$/).transform(Number)])),
  use_ams: bool,
  ams_status: int,
  ams_rfid_status: int,
  hw_switch_state: int,
  /** Signed 32-bit; bit 0x80 = AMS "update remaining capacity" (ha-bambulab const.py Home_Flag_Values). */
  home_flag: int,
  ams: lenientObject(rawAmsBlockSchema.shape),
  vt_tray: rawTraySchema.optional().catch(undefined),
  vir_slot: lenientArray(rawTraySchema),
  device: rawDeviceSchema,
  /** Printer clock, epoch ms (P2S). */
  t_utc: num,
  /** Installed nozzle size in mm, sent as a string ("0.4") (OpenBambuAPI mqtt.md). */
  nozzle_diameter: num,
  /** Installed nozzle type: "stainless_steel" / "hardened_steel", or a code like "HS01" on newer printers. */
  nozzle_type: text,
});
export type RawPrint = z.output<typeof rawPrintSchema>;

// ---------------------------------------------------------------------------
// info.get_version and cloud connection events
// ---------------------------------------------------------------------------

export const rawVersionModuleSchema = z.object({
  name: text,
  sn: text,
  sw_ver: text,
  hw_ver: text,
  product_name: text,
  project_name: text,
});

export const rawInfoSchema = z.object({
  command: text,
  module: lenientArray(rawVersionModuleSchema),
});
export type RawInfo = z.output<typeof rawInfoSchema>;

/** Cloud broker presence events: {"event":{"event":"client.connected"|"client.disconnected"}}. */
export const rawEventSchema = z.object({ event: text });

/** Top level of a report message. Only one of print / info / event is expected per message. */
export const rawReportSchema = z.object({
  print: lenientObject(rawPrintSchema.shape),
  info: lenientObject(rawInfoSchema.shape),
  event: lenientObject(rawEventSchema.shape),
});
export type RawReport = z.output<typeof rawReportSchema>;
