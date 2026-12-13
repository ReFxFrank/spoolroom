import {
  normalizeAmsColor,
  normalizeTagId,
} from "./ams-model";
import { rawReportSchema, type RawAmsBlock, type RawAmsUnit, type RawExtruder, type RawNozzle, type RawPrint, type RawTray } from "./report-schema";

// Pure, synchronous parser: one MQTT report payload -> a normalized patch. No state, no I/O.
// Convention for every patch field: `undefined` = not in this frame (keep what we had),
// `null` = in the frame but empty / "no value" (e.g. tray_uuid all zeros, remain -1).

export interface TrayPatch {
  /** Raw tray id within its unit (0..3); for vir_slot entries the raw virtual id (255 main, 254 deputy). */
  id: number;
  /** Object had only `id`: the slot is empty. */
  bare: boolean;
  state?: number;
  /** tray_info_idx, e.g. "GFA00". For non-RFID spools it is whatever preset was picked on the printer. */
  filamentId?: string | null;
  type?: string | null;
  subBrands?: string | null;
  /** tray_color as "#RRGGBBAA". */
  color?: string | null;
  /** cols[] as "#RRGGBBAA" (several on multi-color spools). */
  colors?: string[];
  colorType?: number;
  /** tray_weight: net filament grams from the RFID tag; "0" (no tag) -> null. */
  weightG?: number | null;
  /** tray_diameter in mm; "0.00" -> null. */
  diameterMm?: number | null;
  /** remain: 0..100 percent; -1 (unknown / not provided) -> null. */
  remainPct?: number | null;
  /** remain_g: grams (newer firmware); -1 -> null. */
  remainG?: number | null;
  /** tag_uid: UID of the RFID chip that was read; all zeros -> null. */
  tagUid?: string | null;
  /** tray_uuid: spool UID from tag block 9 (same on both tags, unverified); all zeros -> null. */
  trayUuid?: string | null;
  /** tray_id_name, e.g. "A00-W1"; "" -> null. */
  trayIdName?: string | null;
  printStatus?: number;
}

export interface UnitPatch {
  id: number;
  /** info bitfield as a number (parsed from hex). */
  info?: number;
  humidityLevel?: number;
  humidityPct?: number;
  tempC?: number;
  trays?: TrayPatch[];
}

export interface AmsPatch {
  units?: UnitPatch[];
  /** Hex bitfield strings, decoded with ams-model parseHexBits. */
  amsExistBits?: string;
  trayExistBits?: string;
  trayIsBblBits?: string;
  trayReadingBits?: string;
  trayReadDoneBits?: string;
  trayNow?: number;
  trayPre?: number;
  trayTar?: number;
  insertFlag?: boolean;
  powerOnFlag?: boolean;
  calibrateRemainFlag?: boolean;
  version?: number;
}

export interface ExtruderPatch {
  id: number;
  snow?: number;
  spre?: number;
  star?: number;
  info?: number;
}

/** One nozzle as reported: print.nozzle_diameter / nozzle_type (nozzle 0) or device.nozzle.info[]. */
export interface NozzlePatch {
  id: number;
  /** mm; 0 or negative -> null. */
  diameterMm?: number | null;
  /** Raw type ("hardened_steel", "HS01"); "" -> null. */
  type?: string | null;
}

export interface StatusPatch {
  /** "full" for msg 0, "delta" for msg 1 or a frame without msg. */
  frame: "full" | "delta";
  sequenceId?: string;
  gcodeState?: string | null;
  percent?: number;
  remainingMin?: number;
  layer?: number;
  totalLayers?: number;
  /** "0" / "" mean no task -> null. */
  taskId?: string | null;
  subtaskId?: string | null;
  subtaskName?: string | null;
  gcodeFile?: string | null;
  printType?: string | null;
  /** print.mapping (unit << 8 | tray per slicer filament). */
  mapping?: number[];
  amsStatus?: number;
  amsRfidStatus?: number;
  hwSwitchState?: number;
  homeFlag?: number;
  ams?: AmsPatch;
  /** vt_tray (P1/X1/A1): the single external spool. */
  vtTray?: TrayPatch;
  /** vir_slot[] (P2S, H2D and newer): external spools by virtual id. */
  virSlots?: TrayPatch[];
  /** device.extruder.info[] */
  extruders?: ExtruderPatch[];
  /** device.extruder.state */
  extruderState?: number;
  /** Installed nozzle(s), by nozzle id. */
  nozzles?: NozzlePatch[];
  printerTimeMs?: number;
}

export interface VersionModule {
  name: string;
  serial: string | null;
  firmware: string | null;
  hardware: string | null;
  productName: string | null;
}

export type ParsedReport =
  | { kind: "status"; patch: StatusPatch }
  | {
      /** print.command = "project_file": the job-start echo. Carries the flat-slot ams_mapping on older firmware. */
      kind: "project_file";
      taskId: string | null;
      subtaskId: string | null;
      subtaskName: string | null;
      amsMapping: number[] | null;
      useAms: boolean | null;
    }
  | { kind: "version"; modules: VersionModule[] }
  | { kind: "connection"; online: boolean }
  | { kind: "ignored"; reason: string }
  | { kind: "invalid"; error: string };

// ---------------------------------------------------------------------------

function decodePayload(payload: unknown): { ok: true; value: unknown } | { ok: false; error: string } {
  if (payload instanceof Uint8Array) payload = new TextDecoder().decode(payload);
  if (typeof payload === "string") {
    try {
      return { ok: true, value: JSON.parse(payload) };
    } catch {
      return { ok: false, error: "payload is not JSON" };
    }
  }
  return { ok: true, value: payload };
}

function blankToNull(v: string | undefined): string | null | undefined {
  if (v === undefined) return undefined;
  const s = v.trim();
  return s === "" ? null : s;
}

/** Task ids: "0", "" and "-1" mean "no task". */
function taskIdOf(v: string | undefined): string | null | undefined {
  const s = blankToNull(v);
  if (s === undefined || s === null) return s;
  return s === "0" || s === "-1" ? null : s;
}

/** Negative = "unknown" -> null. */
function nonNegative(v: number | undefined): number | null | undefined {
  if (v === undefined) return undefined;
  return v < 0 ? null : v;
}

/** 0 = "no value" (tray_weight "0", tray_diameter "0.00") -> null. */
function positive(v: number | undefined): number | null | undefined {
  if (v === undefined) return undefined;
  return v > 0 ? v : null;
}

function parseHexInt(v: string | undefined): number | undefined {
  if (v === undefined) return undefined;
  // Keep 32 bits (info uses bits 30-31): parse via BigInt then truncate to an unsigned int.
  try {
    return Number(BigInt(`0x${v}`) & BigInt(0xffffffff));
  } catch {
    return undefined;
  }
}

export function normalizeTray(raw: RawTray): TrayPatch | null {
  if (raw.id === undefined) return null;
  const t: TrayPatch = { id: raw.id, bare: raw.bare };
  if (raw.bare) return t;
  if (raw.state !== undefined) t.state = raw.state;
  if (raw.tray_info_idx !== undefined) t.filamentId = blankToNull(raw.tray_info_idx);
  if (raw.tray_type !== undefined) t.type = blankToNull(raw.tray_type);
  if (raw.tray_sub_brands !== undefined) t.subBrands = blankToNull(raw.tray_sub_brands);
  if (raw.tray_color !== undefined) t.color = normalizeAmsColor(raw.tray_color);
  if (raw.cols !== undefined) t.colors = raw.cols.map((c) => normalizeAmsColor(c)).filter((c): c is string => c !== null);
  if (raw.ctype !== undefined) t.colorType = raw.ctype;
  if (raw.tray_weight !== undefined) t.weightG = positive(raw.tray_weight);
  if (raw.tray_diameter !== undefined) t.diameterMm = positive(raw.tray_diameter);
  if (raw.remain !== undefined) t.remainPct = nonNegative(raw.remain);
  if (raw.remain_g !== undefined) t.remainG = nonNegative(raw.remain_g);
  if (raw.tag_uid !== undefined) t.tagUid = normalizeTagId(raw.tag_uid);
  if (raw.tray_uuid !== undefined) t.trayUuid = normalizeTagId(raw.tray_uuid);
  if (raw.tray_id_name !== undefined) t.trayIdName = blankToNull(raw.tray_id_name);
  if (raw.print_status !== undefined) t.printStatus = raw.print_status;
  return t;
}

function normalizeUnit(raw: RawAmsUnit): UnitPatch | null {
  if (raw.id === undefined || raw.id < 0) return null;
  const u: UnitPatch = { id: raw.id };
  const info = parseHexInt(raw.info);
  if (info !== undefined) u.info = info;
  if (raw.humidity !== undefined && raw.humidity >= 1 && raw.humidity <= 5) u.humidityLevel = raw.humidity;
  if (raw.humidity_raw !== undefined && raw.humidity_raw >= 0 && raw.humidity_raw <= 100) u.humidityPct = raw.humidity_raw;
  if (raw.temp !== undefined) u.tempC = raw.temp;
  if (raw.tray !== undefined) u.trays = raw.tray.map(normalizeTray).filter((t): t is TrayPatch => t !== null);
  return u;
}

function normalizeAms(raw: RawAmsBlock): AmsPatch {
  const a: AmsPatch = {};
  if (raw.ams !== undefined) a.units = raw.ams.map(normalizeUnit).filter((u): u is UnitPatch => u !== null);
  if (raw.ams_exist_bits !== undefined) a.amsExistBits = raw.ams_exist_bits;
  if (raw.tray_exist_bits !== undefined) a.trayExistBits = raw.tray_exist_bits;
  if (raw.tray_is_bbl_bits !== undefined) a.trayIsBblBits = raw.tray_is_bbl_bits;
  if (raw.tray_reading_bits !== undefined) a.trayReadingBits = raw.tray_reading_bits;
  if (raw.tray_read_done_bits !== undefined) a.trayReadDoneBits = raw.tray_read_done_bits;
  if (raw.tray_now !== undefined) a.trayNow = raw.tray_now;
  if (raw.tray_pre !== undefined) a.trayPre = raw.tray_pre;
  if (raw.tray_tar !== undefined) a.trayTar = raw.tray_tar;
  if (raw.insert_flag !== undefined) a.insertFlag = raw.insert_flag;
  if (raw.power_on_flag !== undefined) a.powerOnFlag = raw.power_on_flag;
  if (raw.calibrate_remain_flag !== undefined) a.calibrateRemainFlag = raw.calibrate_remain_flag;
  if (raw.version !== undefined) a.version = raw.version;
  return a;
}

function normalizeExtruder(raw: RawExtruder): ExtruderPatch | null {
  if (raw.id === undefined || raw.id < 0) return null;
  const e: ExtruderPatch = { id: raw.id };
  if (raw.snow !== undefined) e.snow = raw.snow;
  if (raw.spre !== undefined) e.spre = raw.spre;
  if (raw.star !== undefined) e.star = raw.star;
  if (raw.info !== undefined) e.info = raw.info;
  return e;
}

function normalizeNozzle(raw: RawNozzle): NozzlePatch | null {
  if (raw.id === undefined || raw.id < 0 || raw.id > 15) return null;
  const n: NozzlePatch = { id: raw.id };
  if (raw.diameter !== undefined) n.diameterMm = positive(raw.diameter);
  if (raw.type !== undefined) n.type = blankToNull(raw.type);
  return n;
}

/**
 * Nozzles from both places a printer may report them: the flat print.nozzle_diameter /
 * print.nozzle_type (every model, nozzle 0) and device.nozzle.info[] (P2S / H2 series), whose fields
 * win where both are present.
 */
function normalizeNozzles(p: RawPrint): NozzlePatch[] | undefined {
  const byId = new Map<number, NozzlePatch>();
  if (p.nozzle_diameter !== undefined || p.nozzle_type !== undefined) {
    const n: NozzlePatch = { id: 0 };
    if (p.nozzle_diameter !== undefined) n.diameterMm = positive(p.nozzle_diameter);
    if (p.nozzle_type !== undefined) n.type = blankToNull(p.nozzle_type);
    byId.set(0, n);
  }
  for (const raw of p.device?.nozzle?.info ?? []) {
    const n = normalizeNozzle(raw);
    if (!n) continue;
    const prev = byId.get(n.id);
    byId.set(n.id, prev ? { ...prev, ...Object.fromEntries(Object.entries(n).filter(([, v]) => v !== undefined)) } : n);
  }
  if (byId.size === 0) return undefined;
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

function normalizeStatus(p: RawPrint): StatusPatch {
  const s: StatusPatch = { frame: p.msg === 0 ? "full" : "delta" };
  if (p.sequence_id !== undefined) s.sequenceId = p.sequence_id;
  if (p.gcode_state !== undefined) s.gcodeState = blankToNull(p.gcode_state)?.toUpperCase() ?? null;
  if (p.mc_percent !== undefined && p.mc_percent >= 0 && p.mc_percent <= 100) s.percent = p.mc_percent;
  if (p.mc_remaining_time !== undefined && p.mc_remaining_time >= 0) s.remainingMin = p.mc_remaining_time;
  const layer = p.layer_num ?? p["3D"]?.layer_num;
  const total = p.total_layer_num ?? p["3D"]?.total_layer_num;
  if (layer !== undefined && layer >= 0) s.layer = layer;
  if (total !== undefined && total >= 0) s.totalLayers = total;
  if (p.task_id !== undefined) s.taskId = taskIdOf(p.task_id);
  if (p.subtask_id !== undefined) s.subtaskId = taskIdOf(p.subtask_id);
  if (p.subtask_name !== undefined) s.subtaskName = blankToNull(p.subtask_name);
  if (p.gcode_file !== undefined) s.gcodeFile = blankToNull(p.gcode_file);
  if (p.print_type !== undefined) s.printType = blankToNull(p.print_type);
  if (p.mapping !== undefined) s.mapping = p.mapping;
  if (p.ams_status !== undefined) s.amsStatus = p.ams_status;
  if (p.ams_rfid_status !== undefined) s.amsRfidStatus = p.ams_rfid_status;
  if (p.hw_switch_state !== undefined) s.hwSwitchState = p.hw_switch_state;
  if (p.home_flag !== undefined) s.homeFlag = p.home_flag;
  if (p.ams !== undefined) s.ams = normalizeAms(p.ams);
  if (p.vt_tray !== undefined) {
    const t = normalizeTray(p.vt_tray);
    if (t) s.vtTray = t;
  }
  if (p.vir_slot !== undefined) s.virSlots = p.vir_slot.map(normalizeTray).filter((t): t is TrayPatch => t !== null);
  const ext = p.device?.extruder;
  if (ext?.info !== undefined) s.extruders = ext.info.map(normalizeExtruder).filter((e): e is ExtruderPatch => e !== null);
  if (ext?.state !== undefined) s.extruderState = ext.state;
  const nozzles = normalizeNozzles(p);
  if (nozzles) s.nozzles = nozzles;
  if (p.t_utc !== undefined) s.printerTimeMs = p.t_utc;
  return s;
}

/**
 * Parse one report payload (Buffer/Uint8Array, JSON string or an already-parsed object).
 * Never throws: unreadable input comes back as { kind: "invalid" }.
 */
export function parseReport(payload: unknown): ParsedReport {
  const decoded = decodePayload(payload);
  if (!decoded.ok) return { kind: "invalid", error: decoded.error };
  const value = decoded.value;
  if (value === null || typeof value !== "object" || Array.isArray(value)) return { kind: "invalid", error: "payload is not a JSON object" };

  const r = rawReportSchema.safeParse(value);
  if (!r.success) return { kind: "invalid", error: "payload does not look like a printer report" };
  const report = r.data;

  if (report.print) {
    const command = report.print.command;
    if (command === "push_status") return { kind: "status", patch: normalizeStatus(report.print) };
    if (command === "project_file") {
      return {
        kind: "project_file",
        taskId: taskIdOf(report.print.task_id) ?? null,
        subtaskId: taskIdOf(report.print.subtask_id) ?? null,
        subtaskName: blankToNull(report.print.subtask_name) ?? null,
        amsMapping: report.print.ams_mapping ?? null,
        useAms: report.print.use_ams ?? null,
      };
    }
    return { kind: "ignored", reason: `print.${command ?? "(no command)"}` };
  }
  if (report.info) {
    if (report.info.command === "get_version") {
      const modules: VersionModule[] = (report.info.module ?? [])
        .filter((m) => typeof m.name === "string" && m.name.trim() !== "")
        .map((m) => ({
          name: m.name!.trim(),
          serial: blankToNull(m.sn) ?? null,
          firmware: blankToNull(m.sw_ver) ?? null,
          hardware: blankToNull(m.hw_ver) ?? null,
          productName: blankToNull(m.product_name) ?? null,
        }));
      return { kind: "version", modules };
    }
    return { kind: "ignored", reason: `info.${report.info.command ?? "(no command)"}` };
  }
  if (report.event) {
    if (report.event.event === "client.connected") return { kind: "connection", online: true };
    if (report.event.event === "client.disconnected") return { kind: "connection", online: false };
    return { kind: "ignored", reason: `event.${report.event.event ?? "(none)"}` };
  }
  return { kind: "ignored", reason: "no print, info or event block" };
}
