import type { AmsUnitKind } from "@/db/schema/inventory";

// Pure, client-safe helpers for the AMS data model in a Bambu printer report.
// No I/O, no DB. Sources (field meanings): Bambu Studio's own parser (DevFilaSystem / DevDefs, read
// for facts only, AGPL code never copied), ha-bambulab pybambu (MIT) and OpenBambuAPI mqtt.md.
// Anything marked "inferred" has not been seen on the owner's printers yet; the live test settles it.

/** SPOOLROOM's unit index for a printer's external spool holder (matches src/lib/inventory/locations.ts). */
export const EXTERNAL_UNIT_INDEX = 254;
/** External holder tray positions: 0 = main (right/only nozzle), 1 = deputy (left nozzle, dual-nozzle printers). */
export const EXTERNAL_TRAY_MAIN = 0;
export const EXTERNAL_TRAY_DEPUTY = 1;

/** Raw ids the printer uses for its virtual (external) slots. 255 = main, 254 = deputy (Bambu Studio DevDefs.h). */
export const VIRTUAL_SLOT_MAIN_ID = 255;
export const VIRTUAL_SLOT_DEPUTY_ID = 254;

/** Regular AMS units report ids 0..3 (more on X1/H2 with hubs); AMS HT units report 128..135 (0x80..0x87). */
export const AMS_HT_FIRST_ID = 0x80;
export const AMS_HT_LAST_ID = 0x87;
/** Bit position of the first AMS HT unit in tray_exist_bits / tray_*_bits (16 + id - 128). */
export const AMS_HT_BIT_BASE = 16;
/** Flat slot index range for AMS HT units in ams_mapping / cloud amsDetailMapping (16..23). */
export const AMS_HT_SLOT_BASE = 16;

export const TRAYS_PER_AMS = 4;

/** A slot as SPOOLROOM addresses it: printer unit id (0..3, 128..135, or EXTERNAL_UNIT_INDEX) + 0-based tray. */
export interface SlotRef {
  unit: number;
  tray: number;
}

export function slotKey(slot: SlotRef): string {
  return `${slot.unit}:${slot.tray}`;
}

export function sameSlot(a: SlotRef | null | undefined, b: SlotRef | null | undefined): boolean {
  if (!a || !b) return a == b;
  return a.unit === b.unit && a.tray === b.tray;
}

export function isAmsHtId(unit: number): boolean {
  return unit >= AMS_HT_FIRST_ID && unit <= AMS_HT_LAST_ID;
}

export function isExternalSlot(slot: SlotRef): boolean {
  return slot.unit === EXTERNAL_UNIT_INDEX;
}

/** "AMS 1 slot 2", "AMS HT 1", "External spool" (no printer name; for prompts, the sync log and print history). */
export function slotLabel(slot: SlotRef): string {
  if (slot.unit === EXTERNAL_UNIT_INDEX) return slot.tray === 0 ? "External spool" : "External spool (left)";
  if (isAmsHtId(slot.unit)) return `AMS HT ${slot.unit - 127}`;
  return `AMS ${slot.unit + 1} slot ${slot.tray + 1}`;
}

// ---------------------------------------------------------------------------
// Unit kind
// ---------------------------------------------------------------------------

export type UnitKindSource = "version" | "info" | "id" | "default";

/**
 * Unit type from the AMS `info` bitfield, bits 0-3 (Bambu Studio DevDefs.h DevAmsType):
 * 1 AMS, 2 AMS lite, 3 N3F = AMS 2 Pro, 4 N3S = AMS HT, 5 AMS lite (mixed). 0 = dummy/external,
 * 6/7 = rack AMS (H3C/P3C, not modelled here) -> null.
 */
export function unitKindFromInfo(info: number | null | undefined): Exclude<AmsUnitKind, "external"> | null {
  if (info == null || !Number.isFinite(info)) return null;
  switch (info & 0xf) {
    case 1:
      return "ams";
    case 2:
    case 5:
      return "ams_lite";
    case 3:
      return "ams2_pro";
    case 4:
      return "ams_ht";
    default:
      return null;
  }
}

/** Extruder a unit feeds, from `info` bits 8-11: 0 right/main, 1 left/deputy, 0xE switchable. */
export function unitExtruderFromInfo(info: number | null | undefined): number | null {
  if (info == null || !Number.isFinite(info)) return null;
  return (info >> 8) & 0xf;
}

/**
 * Remaining-filament estimate generation from `info` bits 30-31: 0 legacy ("coarse estimate"),
 * 1 accurate (Bambu Studio DevFilaSystem.h RemainEstimateVersion).
 */
export function remainEstimateVersionFromInfo(info: number | null | undefined): "legacy" | "accurate" | null {
  if (info == null || !Number.isFinite(info)) return null;
  // `>>>` keeps it unsigned: bit 31 set makes `>>` negative.
  const v = (info >>> 30) & 0x3;
  return v === 0 ? "legacy" : v === 1 ? "accurate" : null;
}

const MODULE_KINDS: Record<string, Exclude<AmsUnitKind, "external">> = {
  ams: "ams",
  ams_f1: "ams_lite",
  n3f: "ams2_pro",
  n3s: "ams_ht",
};

/** get_version module names: ams/N (AMS), ams_f1/N (AMS lite), n3f/N (AMS 2 Pro), n3s/N (AMS HT). */
export function unitFromModuleName(name: string): { unit: number; kind: Exclude<AmsUnitKind, "external"> } | null {
  const m = /^(ams|ams_f1|n3f|n3s)\/(\d+)$/i.exec(name.trim());
  if (!m) return null;
  const unit = Number(m[2]);
  if (!Number.isInteger(unit) || unit < 0) return null;
  return { unit, kind: MODULE_KINDS[m[1].toLowerCase()] };
}

/** Number of trays a unit has: 1 for AMS HT, 4 otherwise. */
export function trayCountFor(kind: AmsUnitKind, unit: number): number {
  if (kind === "ams_ht" || isAmsHtId(unit)) return 1;
  if (kind === "external") return 1;
  return TRAYS_PER_AMS;
}

// ---------------------------------------------------------------------------
// Bitfields (tray_exist_bits, tray_is_bbl_bits, tray_reading_bits, tray_read_done_bits)
// ---------------------------------------------------------------------------

/**
 * Bit position of a slot in the per-slot hex bitfields. AMS / AMS lite / AMS 2 Pro: unit*4+tray
 * (units 0..3). AMS HT: 16 + (id - 128). Other ids (rack AMS) have layouts we don't model -> null.
 */
export function slotBitIndex(slot: SlotRef): number | null {
  if (isAmsHtId(slot.unit)) return slot.tray === 0 ? AMS_HT_BIT_BASE + slot.unit - AMS_HT_FIRST_ID : null;
  if (slot.unit >= 0 && slot.unit < 4 && slot.tray >= 0 && slot.tray < TRAYS_PER_AMS) return slot.unit * TRAYS_PER_AMS + slot.tray;
  return null;
}

/** Parse a hex bitfield string ("f", "10eff"). BigInt so wide fields don't lose bits. */
export function parseHexBits(value: unknown): bigint | null {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) return BigInt(value);
  if (typeof value !== "string") return null;
  const s = value.trim().replace(/^0x/i, "");
  if (!/^[0-9a-f]+$/i.test(s)) return null;
  return BigInt(`0x${s}`);
}

export function bitIsSet(bits: bigint | null | undefined, index: number | null): boolean | null {
  if (bits == null || index == null) return null;
  return ((bits >> BigInt(index)) & BigInt(1)) === BigInt(1);
}

// ---------------------------------------------------------------------------
// Per-tray `state` bitfield (newer firmware; the P1S never sends it)
// ---------------------------------------------------------------------------

export const TRAY_STATE = { SPOOL: 0x01, METADATA: 0x02, MOTION: 0x04, STEADY: 0x08, RFID: 0x10 } as const;
/** Values <= 3 are the legacy encoding, where 3 = loaded (ha-bambulab const.py). */
const TRAY_STATE_LEGACY_MAX = 3;

export function trayStatePresent(state: number): boolean {
  return (state & TRAY_STATE.SPOOL) !== 0;
}

/** Spool present and not moving / being read. */
export function trayStateSteady(state: number): boolean {
  if (!trayStatePresent(state)) return false;
  if (state <= TRAY_STATE_LEGACY_MAX) return state === TRAY_STATE_LEGACY_MAX;
  return (state & TRAY_STATE.STEADY) !== 0 && (state & TRAY_STATE.MOTION) === 0;
}

/** Bits 5-7: remain fetch status (0 done, 1 refreshing, 2 cloud timeout, 3 cloud no data, 4 initializing). Inferred meaning. */
export function trayRemainFetchStatus(state: number): number {
  return (state >> 5) & 0x7;
}

// ---------------------------------------------------------------------------
// ams_status (printer level)
// ---------------------------------------------------------------------------

/** Main AMS states: (x >> 8) & 0xFF (Bambu Studio DevDefs.h AmsStatusMain). */
export const AMS_STATUS_MAIN = {
  IDLE: 0,
  FILAMENT_CHANGE: 1,
  RFID_IDENTIFYING: 2,
  ASSIST: 3,
  CALIBRATION: 4,
  COLD_PULL: 7,
  SWITCH_HOTEND: 8,
  SELF_CHECK: 0x10,
  DEBUG: 0x20,
} as const;

export interface AmsStatus {
  raw: number;
  main: number;
  sub: number;
  /** RFID identification in progress: never claim a tray while this is set. */
  rfidIdentifying: boolean;
  /** Anything other than idle. */
  busy: boolean;
}

export function decodeAmsStatus(raw: number): AmsStatus {
  const main = (raw >> 8) & 0xff;
  return { raw, main, sub: raw & 0xff, rfidIdentifying: main === AMS_STATUS_MAIN.RFID_IDENTIFYING, busy: main !== AMS_STATUS_MAIN.IDLE };
}

// ---------------------------------------------------------------------------
// Active tray and print mappings
// ---------------------------------------------------------------------------

/**
 * Legacy `ams.tray_now` / `tray_tar`: 255 = none, 254 = external spool, 128..135 = AMS HT unit
 * (one tray), otherwise ams*4 + tray. External always maps to the main holder position.
 */
export function decodeTrayNow(value: number): SlotRef | null {
  if (!Number.isInteger(value) || value < 0) return null;
  if (value === 255) return null;
  if (value === 254) return { unit: EXTERNAL_UNIT_INDEX, tray: EXTERNAL_TRAY_MAIN };
  if (value >= AMS_HT_FIRST_ID) return isAmsHtId(value) ? { unit: value, tray: 0 } : null;
  return { unit: value >> 2, tray: value & 0x3 };
}

/**
 * Newer `device.extruder.info[].snow` (and print.mapping on newer firmware): unit << 8 | tray.
 * 0xFFFF and 0xFF = none. Unit 255 = external main, 254 = external deputy (seen as 0xFF00 /
 * 0xFEFF in ha-bambulab's H2D mocks; on the P2S inferred).
 */
export function decodeUnitTray(value: number): SlotRef | null {
  if (!Number.isInteger(value) || value < 0) return null;
  if (value === 0xffff || value === 0xff) return null;
  const unit = (value >> 8) & 0xff;
  const tray = value & 0xff;
  if (unit === VIRTUAL_SLOT_MAIN_ID) return { unit: EXTERNAL_UNIT_INDEX, tray: EXTERNAL_TRAY_MAIN };
  if (unit === VIRTUAL_SLOT_DEPUTY_ID) return { unit: EXTERNAL_UNIT_INDEX, tray: EXTERNAL_TRAY_DEPUTY };
  if (tray === 0xff) return null;
  if (isAmsHtId(unit)) return tray === 0 ? { unit, tray: 0 } : null;
  if (unit >= AMS_HT_FIRST_ID) return null;
  return { unit, tray };
}

/**
 * Flat slot index used by the `project_file` echo's `ams_mapping` and the cloud amsDetailMapping
 * `ams` field: 0..15 = unit*4+tray, 16..23 = AMS HT 128..135, 254/255 = external, -1 = unused.
 * A touchscreen-started print can report an HT slot as unit*4 (129 -> 516); normalized here.
 */
export function decodeFlatSlot(value: number): SlotRef | null {
  if (!Number.isInteger(value) || value < 0) return null;
  if (value === 254 || value === 255) return { unit: EXTERNAL_UNIT_INDEX, tray: EXTERNAL_TRAY_MAIN };
  if (value < AMS_HT_SLOT_BASE) return { unit: value >> 2, tray: value & 0x3 };
  if (value < AMS_HT_SLOT_BASE + 8) return { unit: AMS_HT_FIRST_ID + value - AMS_HT_SLOT_BASE, tray: 0 };
  const unit = Math.floor(value / TRAYS_PER_AMS);
  if (value % TRAYS_PER_AMS === 0 && isAmsHtId(unit)) return { unit, tray: 0 };
  return null;
}

/** Inverse of decodeFlatSlot for AMS slots (for matching cloud amsDetailMapping). External -> 254. */
export function flatSlotIndex(slot: SlotRef): number | null {
  if (slot.unit === EXTERNAL_UNIT_INDEX) return 254;
  if (isAmsHtId(slot.unit)) return slot.tray === 0 ? AMS_HT_SLOT_BASE + slot.unit - AMS_HT_FIRST_ID : null;
  if (slot.unit >= 0 && slot.unit < 4 && slot.tray >= 0 && slot.tray < TRAYS_PER_AMS) return slot.unit * TRAYS_PER_AMS + slot.tray;
  return null;
}

// ---------------------------------------------------------------------------
// Identity values
// ---------------------------------------------------------------------------

/** All-zero (or empty) hex ids mean "no tag" (tag_uid "0000000000000000", tray_uuid 32 zeros). */
export function normalizeTagId(value: string | null | undefined): string | null {
  if (value == null) return null;
  const s = value.trim().toUpperCase();
  if (s === "" || /^0+$/.test(s)) return null;
  if (!/^[0-9A-F]+$/.test(s)) return null;
  return s;
}

/** AMS color "RRGGBBAA" (or "RRGGBB") -> "#RRGGBBAA", uppercase, alpha kept exactly as reported. */
export function normalizeAmsColor(value: string | null | undefined): string | null {
  if (value == null) return null;
  const s = value.trim().replace(/^#/, "").toUpperCase();
  if (/^[0-9A-F]{8}$/.test(s)) return `#${s}`;
  if (/^[0-9A-F]{6}$/.test(s)) return `#${s}FF`;
  return null;
}

/** "#RRGGBBAA" -> "#RRGGBB" (for swatches; matching should use the full value). */
export function amsColorRgb(color: string | null): string | null {
  return color && /^#[0-9A-F]{8}$/.test(color) ? color.slice(0, 7) : color;
}

/**
 * Split tray_id_name (RFID tag block 1, e.g. "A00-W1", newer firmware "A00-W01") into the filament
 * id suffix and the short color code, with zero padding removed ("W01" -> "W1"). The 5-digit
 * color code is then a lookup of (fila_id "GF" + suffix, color code) in Bambu's color table.
 */
export function splitTrayIdName(value: string | null | undefined): { filamentSuffix: string; colorCode: string } | null {
  if (!value) return null;
  const m = /^([A-Z0-9]+)-([A-Z]+)0*(\d+)$/i.exec(value.trim());
  if (!m) return null;
  return { filamentSuffix: m[1].toUpperCase(), colorCode: `${m[2].toUpperCase()}${m[3]}` };
}
