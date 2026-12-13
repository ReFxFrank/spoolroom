import type { AmsUnitKind } from "@/db/schema/inventory";
import {
  bitIsSet,
  decodeAmsStatus,
  decodeFlatSlot,
  decodeTrayNow,
  decodeUnitTray,
  EXTERNAL_TRAY_DEPUTY,
  EXTERNAL_TRAY_MAIN,
  EXTERNAL_UNIT_INDEX,
  isAmsHtId,
  parseHexBits,
  remainEstimateVersionFromInfo,
  sameSlot,
  slotBitIndex,
  slotKey,
  trayCountFor,
  trayStatePresent,
  trayStateSteady,
  unitExtruderFromInfo,
  unitFromModuleName,
  unitKindFromInfo,
  VIRTUAL_SLOT_DEPUTY_ID,
  type AmsStatus,
  type SlotRef,
  type UnitKindSource,
} from "./ams-model";
import { parseReport, type ParsedReport, type StatusPatch, type TrayPatch, type UnitPatch } from "./parse";

// Per-printer state built by deep-merging full (msg 0) and delta (msg 1) frames, plus typed events
// derived from state transitions. Pure and synchronous: no I/O, no clock (receivedAt is passed in),
// JSON-serializable so the worker can persist it and restore it after a restart.
//
// Rules (from the Phase 5 research):
// - tray_exist_bits is the source of truth for occupancy; a bare {"id"} tray means empty. Identity
//   fields of an empty slot are cleared so a stale spool can never linger (ha-bambulab #2164).
// - A full frame replaces the AMS picture; a delta merges field by field.
// - The external holder is one unit (kind "external", unit EXTERNAL_UNIT_INDEX), mapped by kind,
//   never by the raw 254/255 index: vt_tray -> main; vir_slot 255 -> main, 254 -> deputy.
// - The parser never decides anything about spools; events carry facts and a `settled` flag, and
//   the domain layer decides what to book or ask.
//
// Printer branches:
// - P1S (P1 series): deltas carry only changed fields, no per-tray `state`, no AMS `info`,
//   `vt_tray` for the external spool, active tray from legacy `ams.tray_now`.
// - P2S: INFERRED from ha-bambulab's MOCK-P2S (MIT) only, not yet seen on the owner's printer:
//   `vir_slot[]` (id 255) instead of `vt_tray`, per-tray `state` (11 = steady spool), AMS 2 Pro
//   `info` "1003", active tray from `device.extruder.info[].snow` (unit << 8 | tray, preferred over
//   tray_now when present), `print.mapping` encoded like snow, layer info also under "3D".
//   Whether the P2S sends full frames or deltas unprompted is unknown; both are handled.

export const PRINTER_STATE_VERSION = 1;

/** gcode_state values that mean a job is running. */
export const ACTIVE_GCODE_STATES = ["PREPARE", "RUNNING", "PAUSE"] as const;
/** gcode_state values that end a job. */
export const ENDED_GCODE_STATES = ["FINISH", "FAILED"] as const;
/** An ams_mapping seen while idle belongs to the next print only if it starts within this window (ha-bambulab uses 600 s). */
export const PENDING_MAPPING_MAX_AGE_MS = 10 * 60 * 1000;

export function isActiveGcodeState(s: string | null | undefined): boolean {
  return s != null && (ACTIVE_GCODE_STATES as readonly string[]).includes(s);
}
export function isEndedGcodeState(s: string | null | undefined): s is (typeof ENDED_GCODE_STATES)[number] {
  return s != null && (ENDED_GCODE_STATES as readonly string[]).includes(s);
}

// ---------------------------------------------------------------------------
// State types
// ---------------------------------------------------------------------------

/** What identifies the filament in a tray. RFID spools: trayUuid. Others: the (filamentId, type, color) fingerprint. */
export interface TrayIdentity {
  trayUuid: string | null;
  tagUid: string | null;
  filamentId: string | null;
  trayIdName: string | null;
  type: string | null;
  subBrands: string | null;
  /** "#RRGGBBAA" */
  color: string | null;
  colors: string[];
}

export type OccupancySource = "exist_bits" | "state" | "fields" | "unknown";

export interface TrayState extends TrayIdentity {
  slot: SlotRef;
  /** null = not known yet (no exist bits, no state, no identity fields seen). */
  occupied: boolean | null;
  occupancySource: OccupancySource;
  /** Identity fields have been reported since the tray was created or last emptied. */
  fieldsSeen: boolean;
  stateBits: number | null;
  weightG: number | null;
  diameterMm: number | null;
  remainPct: number | null;
  remainG: number | null;
  isBbl: boolean | null;
  /** RFID read in progress for this slot (tray_reading_bits). */
  reading: boolean | null;
  readDone: boolean | null;
  printStatus: number | null;
  /** A tray event with settled = true was emitted for the current contents (so TraySettled isn't repeated). */
  settledAnnounced: boolean;
  updatedAt: number;
}

export interface UnitState {
  unit: number;
  kind: AmsUnitKind;
  kindSource: UnitKindSource;
  trayCount: number;
  info: number | null;
  /** Extruder the unit feeds (info bits 8-11). */
  extruder: number | null;
  remainEstimate: "legacy" | "accurate" | null;
  humidityLevel: number | null;
  humidityPct: number | null;
  tempC: number | null;
  serial: string | null;
  firmware: string | null;
  trays: TrayState[];
}

export interface TraySnapshot extends TrayIdentity {
  slot: SlotRef;
  remainPct: number | null;
  remainG: number | null;
  weightG: number | null;
}

export interface ExtruderState {
  id: number;
  slot: SlotRef | null;
  target: SlotRef | null;
  /** Filament sensor of this extruder (info bit 1). */
  hasFilament: boolean | null;
}

/** A nozzle as the printer reports it (raw type, decoded by src/lib/accessories/spec.ts). */
export interface NozzleState {
  id: number;
  diameterMm: number | null;
  type: string | null;
}

export interface PrintState {
  gcodeState: string | null;
  percent: number | null;
  remainingMin: number | null;
  layer: number | null;
  totalLayers: number | null;
  taskId: string | null;
  subtaskId: string | null;
  subtaskName: string | null;
  gcodeFile: string | null;
  printType: string | null;
  /** Slicer filament index -> slot, if the printer reported it (print.mapping or project_file). */
  mapping: (SlotRef | null)[] | null;
  mappingSource: "print.mapping" | "project_file" | null;
  /** A job is being tracked (started while we were listening, or found running). */
  active: boolean;
  startedAt: number | null;
  observedFromStart: boolean;
  startSnapshot: TraySnapshot[] | null;
  /** Highest progress / layer seen while active (a FAILED frame may reset mc_percent to 0). */
  lastActivePercent: number | null;
  lastActiveLayer: number | null;
  /** Every slot seen as the active tray while the job ran. */
  traysUsed: SlotRef[];
}

export interface PendingMapping {
  mapping: (SlotRef | null)[];
  taskId: string | null;
  subtaskId: string | null;
  at: number;
}

export interface PrinterStats {
  full: number;
  delta: number;
  other: number;
  ignored: number;
  invalid: number;
}

export interface PrinterState {
  version: typeof PRINTER_STATE_VERSION;
  serial: string;
  /** A full (msg 0) frame was applied since the last connection reset. Until then the AMS picture may be partial. */
  hasFullFrame: boolean;
  sessionStartedAt: number | null;
  firstMessageAt: number | null;
  lastMessageAt: number | null;
  lastFullAt: number | null;
  lastDeltaAt: number | null;
  /** Last frame that carried an ams block. */
  lastAmsAt: number | null;
  /** Cloud presence (client.connected / client.disconnected events). null = not reported yet. */
  online: boolean | null;
  onlineChangedAt: number | null;
  stats: PrinterStats;
  productName: string | null;
  firmware: string | null;
  amsStatus: AmsStatus | null;
  amsRfidStatus: number | null;
  /** Hex strings as reported (bigint isn't JSON-serializable). */
  bits: { amsExist: string | null; trayExist: string | null; trayIsBbl: string | null; trayReading: string | null; trayReadDone: string | null };
  flags: { insertFlag: boolean | null; powerOnFlag: boolean | null; calibrateRemainFlag: boolean | null; homeFlag: number | null };
  /** Units sorted by unit id; the external holder (unit EXTERNAL_UNIT_INDEX) when reported. */
  units: UnitState[];
  /** AMS modules from get_version (unit kind, serial, firmware), applied to units as they appear. */
  versionUnits: { unit: number; kind: Exclude<AmsUnitKind, "external">; serial: string | null; firmware: string | null }[];
  extruders: ExtruderState[];
  activeExtruder: number | null;
  /** Tray loaded in the (active) toolhead. */
  activeTray: SlotRef | null;
  activeTraySource: "extruder" | "tray_now" | null;
  targetTray: SlotRef | null;
  /** Legacy single-extruder filament sensor (hw_switch_state) or the active extruder's sensor. */
  extruderHasFilament: boolean | null;
  trayNowRaw: number | null;
  print: PrintState;
  pendingMapping: PendingMapping | null;
  /** Installed nozzle(s) as reported (print.nozzle_diameter / nozzle_type, device.nozzle.info[]). */
  nozzles: NozzleState[];
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

/**
 * How a tray event was observed:
 * - "initial": we knew nothing about this slot before (first frame after start, no persisted state).
 * - "catch_up": first full frame after a (re)connect; the change may have happened while we weren't listening.
 * - "live": seen as it happened.
 */
export type Observation = "initial" | "catch_up" | "live";

interface EventBase {
  serial: string;
  at: number;
}

interface TrayEventBase extends EventBase {
  slot: SlotRef;
  /** Occupied, RFID read finished, AMS not identifying, tray steady (where reported) and identity fields seen. */
  settled: boolean;
  observation: Observation;
}

export type IdentityField = keyof TrayIdentity;

export type PrinterEvent =
  | (TrayEventBase & { type: "TrayInserted"; identity: TrayIdentity; remainPct: number | null; remainG: number | null; weightG: number | null })
  | (TrayEventBase & { type: "TrayRemoved"; previous: TrayIdentity })
  | (TrayEventBase & {
      type: "TrayChanged";
      previous: TrayIdentity;
      identity: TrayIdentity;
      changed: IdentityField[];
      remainPct: number | null;
      remainG: number | null;
      weightG: number | null;
    })
  /** An occupied tray became settled without any identity change in the same frame. */
  | (TrayEventBase & { type: "TraySettled"; identity: TrayIdentity; remainPct: number | null; remainG: number | null; weightG: number | null })
  | (TrayEventBase & {
      type: "RemainChanged";
      trayUuid: string | null;
      fromPct: number | null;
      toPct: number | null;
      fromG: number | null;
      toG: number | null;
      weightG: number | null;
    })
  | (EventBase & {
      type: "PrintStarted";
      taskId: string | null;
      subtaskId: string | null;
      subtaskName: string | null;
      gcodeState: string;
      /** False when we joined a job already under way (first frame, or progress already past 1 %). */
      observedFromStart: boolean;
      percent: number | null;
      snapshot: TraySnapshot[];
      mapping: (SlotRef | null)[] | null;
      activeTray: SlotRef | null;
    })
  | (EventBase & { type: "PrintProgress"; taskId: string | null; percent: number | null; layer: number | null; totalLayers: number | null; gcodeState: string })
  | (EventBase & {
      type: "PrintEnded";
      /** FINISH / FAILED from gcode_state; UNKNOWN when the job vanished (IDLE without an end state, or a new task replaced it). */
      result: "FINISH" | "FAILED" | "UNKNOWN";
      endReason: "state" | "idle" | "new_task";
      taskId: string | null;
      subtaskId: string | null;
      subtaskName: string | null;
      startedAt: number | null;
      observedFromStart: boolean;
      lastPercent: number | null;
      lastLayer: number | null;
      totalLayers: number | null;
      startSnapshot: TraySnapshot[] | null;
      mapping: (SlotRef | null)[] | null;
      traysUsed: SlotRef[];
    })
  | (EventBase & { type: "ActiveTrayChanged"; from: SlotRef | null; to: SlotRef | null })
  /** A nozzle's reported size or type changed (or was reported for the first time). */
  | (EventBase & { type: "NozzleReported"; nozzle: number; diameterMm: number | null; nozzleType: string | null; previous: { diameterMm: number | null; nozzleType: string | null } | null })
  | (EventBase & { type: "PrinterOnlineChanged"; online: boolean });

export type PrinterEventType = PrinterEvent["type"];

// ---------------------------------------------------------------------------
// Construction
// ---------------------------------------------------------------------------

function emptyPrint(): PrintState {
  return {
    gcodeState: null,
    percent: null,
    remainingMin: null,
    layer: null,
    totalLayers: null,
    taskId: null,
    subtaskId: null,
    subtaskName: null,
    gcodeFile: null,
    printType: null,
    mapping: null,
    mappingSource: null,
    active: false,
    startedAt: null,
    observedFromStart: false,
    startSnapshot: null,
    lastActivePercent: null,
    lastActiveLayer: null,
    traysUsed: [],
  };
}

export function createPrinterState(serial: string): PrinterState {
  return {
    version: PRINTER_STATE_VERSION,
    serial,
    hasFullFrame: false,
    sessionStartedAt: null,
    firstMessageAt: null,
    lastMessageAt: null,
    lastFullAt: null,
    lastDeltaAt: null,
    lastAmsAt: null,
    online: null,
    onlineChangedAt: null,
    stats: { full: 0, delta: 0, other: 0, ignored: 0, invalid: 0 },
    productName: null,
    firmware: null,
    amsStatus: null,
    amsRfidStatus: null,
    bits: { amsExist: null, trayExist: null, trayIsBbl: null, trayReading: null, trayReadDone: null },
    flags: { insertFlag: null, powerOnFlag: null, calibrateRemainFlag: null, homeFlag: null },
    units: [],
    versionUnits: [],
    extruders: [],
    activeExtruder: null,
    activeTray: null,
    activeTraySource: null,
    targetTray: null,
    extruderHasFilament: null,
    trayNowRaw: null,
    print: emptyPrint(),
    pendingMapping: null,
    nozzles: [],
  };
}

/**
 * Call on every MQTT (re)connect: the AMS picture is kept, but it is no longer known to be complete
 * until the next full frame. The first full frame after this reports differences as "catch_up".
 */
export function markConnectionReset(state: PrinterState, at: number): PrinterState {
  return { ...state, hasFullFrame: false, sessionStartedAt: at };
}

/** Restore persisted state; anything unreadable or from another version/serial starts fresh. */
export function restorePrinterState(serial: string, value: unknown): PrinterState {
  if (value === null || typeof value !== "object") return createPrinterState(serial);
  const v = value as Partial<PrinterState>;
  if (v.version !== PRINTER_STATE_VERSION || v.serial !== serial || !Array.isArray(v.units) || typeof v.print !== "object" || v.print === null) {
    return createPrinterState(serial);
  }
  return { ...createPrinterState(serial), ...(structuredClone(v) as PrinterState), hasFullFrame: false };
}

// ---------------------------------------------------------------------------
// Tray helpers
// ---------------------------------------------------------------------------

function emptyIdentity(): TrayIdentity {
  return { trayUuid: null, tagUid: null, filamentId: null, trayIdName: null, type: null, subBrands: null, color: null, colors: [] };
}

function newTray(slot: SlotRef, at: number): TrayState {
  return {
    ...emptyIdentity(),
    slot,
    occupied: null,
    occupancySource: "unknown",
    fieldsSeen: false,
    stateBits: null,
    weightG: null,
    diameterMm: null,
    remainPct: null,
    remainG: null,
    isBbl: null,
    reading: null,
    readDone: null,
    printStatus: null,
    settledAnnounced: false,
    updatedAt: at,
  };
}

function clearTrayContents(t: TrayState): void {
  Object.assign(t, emptyIdentity());
  t.fieldsSeen = false;
  t.weightG = null;
  t.diameterMm = null;
  t.remainPct = null;
  t.remainG = null;
  t.printStatus = null;
}

export function trayIdentity(t: TrayIdentity): TrayIdentity {
  return {
    trayUuid: t.trayUuid,
    tagUid: t.tagUid,
    filamentId: t.filamentId,
    trayIdName: t.trayIdName,
    type: t.type,
    subBrands: t.subBrands,
    color: t.color,
    colors: [...t.colors],
  };
}

const IDENTITY_FIELDS: IdentityField[] = ["trayUuid", "tagUid", "filamentId", "trayIdName", "type", "subBrands", "color", "colors"];

export function identityDiff(a: TrayIdentity, b: TrayIdentity): IdentityField[] {
  return IDENTITY_FIELDS.filter((k) => (k === "colors" ? a.colors.join(",") !== b.colors.join(",") : a[k] !== b[k]));
}

/**
 * Fingerprint for trays without RFID (sticky manual assignment key): preset id, material type and color.
 * A change of any of these means "a different spool may be here now".
 */
export function trayFingerprint(t: Pick<TrayIdentity, "filamentId" | "type" | "color">): string {
  return [t.filamentId ?? "", t.type ?? "", t.color ?? ""].join("|");
}

function hasFilamentMetadata(t: TrayState): boolean {
  return t.filamentId !== null || (t.type !== null && t.type.toLowerCase() !== "empty");
}

/** Merge reported fields into a tray; a bare tray empties it. Marks fieldsSeen when any identity field was reported. */
function mergeTrayFields(t: TrayState, p: TrayPatch, at: number): void {
  t.updatedAt = at;
  if (p.bare) {
    clearTrayContents(t);
    t.stateBits = p.state ?? t.stateBits;
    t.occupied = false;
    t.occupancySource = "fields";
    return;
  }
  if (p.state !== undefined) t.stateBits = p.state;
  let identitySeen = false;
  const set = <K extends keyof TrayState>(k: K, v: TrayState[K] | undefined, identity = false) => {
    if (v === undefined) return;
    t[k] = v;
    if (identity) identitySeen = true;
  };
  set("filamentId", p.filamentId, true);
  set("type", p.type, true);
  set("subBrands", p.subBrands, true);
  set("color", p.color, true);
  set("colors", p.colors, true);
  set("tagUid", p.tagUid, true);
  set("trayUuid", p.trayUuid, true);
  set("trayIdName", p.trayIdName, true);
  set("weightG", p.weightG);
  set("diameterMm", p.diameterMm);
  set("remainPct", p.remainPct);
  set("remainG", p.remainG);
  set("printStatus", p.printStatus);
  if (identitySeen) t.fieldsSeen = true;
}

function findUnit(state: PrinterState, unit: number): UnitState | undefined {
  return state.units.find((u) => u.unit === unit);
}

export function findTray(state: PrinterState, slot: SlotRef): TrayState | undefined {
  return findUnit(state, slot.unit)?.trays.find((t) => t.slot.tray === slot.tray);
}

export function allTrays(state: PrinterState): TrayState[] {
  return state.units.flatMap((u) => u.trays);
}

/** True when a tray holds a spool whose identity can be acted on now (see TrayEventBase.settled). */
export function isTraySettled(state: PrinterState, t: TrayState): boolean {
  if (t.occupied !== true) return false;
  if (!t.fieldsSeen) return false;
  if (t.reading === true) return false;
  if (t.slot.unit !== EXTERNAL_UNIT_INDEX) {
    if (state.amsStatus?.rfidIdentifying) return false;
    if (t.stateBits !== null && !trayStateSteady(t.stateBits)) return false;
  }
  return true;
}

function resolveUnitKind(state: PrinterState, unit: number, info: number | null): { kind: AmsUnitKind; source: UnitKindSource } {
  const v = state.versionUnits.find((m) => m.unit === unit);
  if (v) return { kind: v.kind, source: "version" };
  const fromInfo = unitKindFromInfo(info);
  if (fromInfo) return { kind: fromInfo, source: "info" };
  if (isAmsHtId(unit)) return { kind: "ams_ht", source: "id" };
  return { kind: "ams", source: "default" };
}

function newUnit(state: PrinterState, unit: number): UnitState {
  const { kind, source } = resolveUnitKind(state, unit, null);
  const v = state.versionUnits.find((m) => m.unit === unit);
  return {
    unit,
    kind,
    kindSource: source,
    trayCount: trayCountFor(kind, unit),
    info: null,
    extruder: null,
    remainEstimate: null,
    humidityLevel: null,
    humidityPct: null,
    tempC: null,
    serial: v?.serial ?? null,
    firmware: v?.firmware ?? null,
    trays: [],
  };
}

function refreshUnitKind(state: PrinterState, u: UnitState): void {
  if (u.unit === EXTERNAL_UNIT_INDEX) return;
  const { kind, source } = resolveUnitKind(state, u.unit, u.info);
  u.kind = kind;
  u.kindSource = source;
  u.trayCount = Math.max(trayCountFor(kind, u.unit), ...u.trays.map((t) => t.slot.tray + 1));
  const v = state.versionUnits.find((m) => m.unit === u.unit);
  if (v) {
    u.serial = v.serial;
    u.firmware = v.firmware;
  }
}

function sortUnits(state: PrinterState): void {
  state.units.sort((a, b) => a.unit - b.unit);
  for (const u of state.units) u.trays.sort((a, b) => a.slot.tray - b.slot.tray);
}

/** Every tray of a known unit exists (occupancy unknown until reported), so an exist-bit flip always has a tray to land on. */
function ensureTrays(u: UnitState, at: number): void {
  for (let i = 0; i < u.trayCount; i++) {
    if (!u.trays.some((t) => t.slot.tray === i)) u.trays.push(newTray({ unit: u.unit, tray: i }, at));
  }
}

function applyUnitPatch(state: PrinterState, p: UnitPatch, at: number, replace: boolean): void {
  let u = findUnit(state, p.id);
  if (!u) {
    u = newUnit(state, p.id);
    state.units.push(u);
  }
  if (p.info !== undefined) {
    u.info = p.info;
    u.extruder = unitExtruderFromInfo(p.info);
    u.remainEstimate = remainEstimateVersionFromInfo(p.info);
  }
  if (p.humidityLevel !== undefined) u.humidityLevel = p.humidityLevel;
  if (p.humidityPct !== undefined) u.humidityPct = p.humidityPct;
  if (p.tempC !== undefined) u.tempC = p.tempC;
  refreshUnitKind(state, u);
  ensureTrays(u, at);
  if (p.trays === undefined) return;
  const maxTrays = u.kind === "ams_ht" ? 1 : 16;
  for (const tp of p.trays) {
    if (tp.id < 0 || tp.id >= maxTrays) continue;
    let t = u.trays.find((x) => x.slot.tray === tp.id);
    if (!t) {
      t = newTray({ unit: u.unit, tray: tp.id }, at);
      u.trays.push(t);
    } else if (replace && !tp.bare) {
      // Full frame: the tray object is complete, so start from a clean identity.
      clearTrayContents(t);
    }
    mergeTrayFields(t, tp, at);
  }
  refreshUnitKind(state, u);
}

function externalUnit(state: PrinterState): UnitState {
  let u = findUnit(state, EXTERNAL_UNIT_INDEX);
  if (!u) {
    u = {
      unit: EXTERNAL_UNIT_INDEX,
      kind: "external",
      kindSource: "id",
      trayCount: 1,
      info: null,
      extruder: null,
      remainEstimate: null,
      humidityLevel: null,
      humidityPct: null,
      tempC: null,
      serial: null,
      firmware: null,
      trays: [],
    };
    state.units.push(u);
  }
  return u;
}

function applyExternal(state: PrinterState, tray: number, p: TrayPatch, at: number, replace: boolean): void {
  const u = externalUnit(state);
  let t = u.trays.find((x) => x.slot.tray === tray);
  if (!t) {
    t = newTray({ unit: EXTERNAL_UNIT_INDEX, tray }, at);
    u.trays.push(t);
  } else if (replace && !p.bare) {
    clearTrayContents(t);
  }
  mergeTrayFields(t, p, at);
  u.trayCount = Math.max(1, ...u.trays.map((x) => x.slot.tray + 1));
}

/** Occupancy, RFID flags and stale-field clearing for every tray, after a frame was merged. */
function resolveOccupancy(state: PrinterState): void {
  const exist = parseHexBits(state.bits.trayExist);
  const bbl = parseHexBits(state.bits.trayIsBbl);
  const reading = parseHexBits(state.bits.trayReading);
  const readDone = parseHexBits(state.bits.trayReadDone);
  for (const u of state.units) {
    for (const t of u.trays) {
      if (u.unit === EXTERNAL_UNIT_INDEX) {
        // The external holder has no sensor: blank filament fields mean nothing is mounted.
        // vir_slot entries may carry a state bitfield (inferred for the P2S; its mock has none).
        if (t.stateBits !== null && t.stateBits > 0) {
          t.occupied = trayStatePresent(t.stateBits) && hasFilamentMetadata(t);
          t.occupancySource = "state";
        } else if (t.fieldsSeen || t.occupancySource === "fields") {
          t.occupied = hasFilamentMetadata(t);
          t.occupancySource = "fields";
        }
      } else {
        const idx = slotBitIndex(t.slot);
        const bit = bitIsSet(exist, idx);
        if (bit !== null) {
          t.occupied = bit;
          t.occupancySource = "exist_bits";
        } else if (t.stateBits !== null) {
          t.occupied = trayStatePresent(t.stateBits);
          t.occupancySource = "state";
        } else if (t.fieldsSeen || t.occupancySource === "fields") {
          t.occupied = hasFilamentMetadata(t);
          t.occupancySource = "fields";
        }
        t.isBbl = bitIsSet(bbl, idx) ?? t.isBbl;
        t.reading = bitIsSet(reading, idx) ?? t.reading;
        t.readDone = bitIsSet(readDone, idx) ?? t.readDone;
      }
      if (t.occupied === false) clearTrayContents(t);
    }
  }
}

function snapshotTrays(state: PrinterState): TraySnapshot[] {
  return allTrays(state)
    .filter((t) => t.occupied === true)
    .map((t) => ({ ...trayIdentity(t), slot: { ...t.slot }, remainPct: t.remainPct, remainG: t.remainG, weightG: t.weightG }));
}

// ---------------------------------------------------------------------------
// Applying parsed reports
// ---------------------------------------------------------------------------

function applyStatusPatch(state: PrinterState, s: StatusPatch, at: number): void {
  const full = s.frame === "full";

  // Print fields (scalar overwrite).
  const pr = state.print;
  if (s.gcodeState !== undefined) pr.gcodeState = s.gcodeState;
  if (s.percent !== undefined) pr.percent = s.percent;
  if (s.remainingMin !== undefined) pr.remainingMin = s.remainingMin;
  if (s.layer !== undefined) pr.layer = s.layer;
  if (s.totalLayers !== undefined) pr.totalLayers = s.totalLayers;
  if (s.taskId !== undefined) pr.taskId = s.taskId;
  if (s.subtaskId !== undefined) pr.subtaskId = s.subtaskId;
  if (s.subtaskName !== undefined) pr.subtaskName = s.subtaskName;
  if (s.gcodeFile !== undefined) pr.gcodeFile = s.gcodeFile;
  if (s.printType !== undefined) pr.printType = s.printType;
  if (s.mapping !== undefined) {
    pr.mapping = s.mapping.map((v) => decodeUnitTray(v));
    pr.mappingSource = "print.mapping";
  }

  if (s.amsStatus !== undefined) state.amsStatus = decodeAmsStatus(s.amsStatus);
  if (s.amsRfidStatus !== undefined) state.amsRfidStatus = s.amsRfidStatus;
  if (s.homeFlag !== undefined) state.flags.homeFlag = s.homeFlag;

  // AMS block.
  const a = s.ams;
  if (a) {
    state.lastAmsAt = at;
    if (a.units !== undefined) {
      if (full) {
        // A full frame is the whole AMS picture: units it doesn't list are gone.
        const listed = new Set(a.units.map((u) => u.id));
        state.units = state.units.filter((u) => u.unit === EXTERNAL_UNIT_INDEX || listed.has(u.unit));
      }
      for (const up of a.units) applyUnitPatch(state, up, at, full);
    }
    if (a.amsExistBits !== undefined) state.bits.amsExist = a.amsExistBits;
    if (a.trayExistBits !== undefined) state.bits.trayExist = a.trayExistBits;
    if (a.trayIsBblBits !== undefined) state.bits.trayIsBbl = a.trayIsBblBits;
    if (a.trayReadingBits !== undefined) state.bits.trayReading = a.trayReadingBits;
    if (a.trayReadDoneBits !== undefined) state.bits.trayReadDone = a.trayReadDoneBits;
    if (a.insertFlag !== undefined) state.flags.insertFlag = a.insertFlag;
    if (a.powerOnFlag !== undefined) state.flags.powerOnFlag = a.powerOnFlag;
    if (a.calibrateRemainFlag !== undefined) state.flags.calibrateRemainFlag = a.calibrateRemainFlag;
    if (a.trayNow !== undefined) state.trayNowRaw = a.trayNow;
  }

  // External spool(s), mapped by kind.
  if (s.virSlots !== undefined) {
    for (const v of s.virSlots) {
      applyExternal(state, v.id === VIRTUAL_SLOT_DEPUTY_ID ? EXTERNAL_TRAY_DEPUTY : EXTERNAL_TRAY_MAIN, v, at, full);
    }
  } else if (s.vtTray !== undefined) {
    applyExternal(state, EXTERNAL_TRAY_MAIN, s.vtTray, at, full);
  }

  // Extruders (newer printers) and the active tray.
  if (s.extruders !== undefined) {
    for (const e of s.extruders) {
      let ex = state.extruders.find((x) => x.id === e.id);
      if (!ex) {
        ex = { id: e.id, slot: null, target: null, hasFilament: null };
        state.extruders.push(ex);
        state.extruders.sort((x, y) => x.id - y.id);
      }
      if (e.snow !== undefined) ex.slot = decodeUnitTray(e.snow);
      if (e.star !== undefined) ex.target = decodeUnitTray(e.star);
      if (e.info !== undefined) ex.hasFilament = (e.info & 0x2) !== 0;
    }
  }
  if (s.extruderState !== undefined) state.activeExtruder = (s.extruderState >> 4) & 0xf;
  if (s.hwSwitchState !== undefined && state.extruders.every((e) => e.hasFilament === null)) {
    state.extruderHasFilament = s.hwSwitchState !== 0;
  }

  const activeEx = state.extruders.find((e) => e.id === (state.activeExtruder ?? 0)) ?? state.extruders[0];
  if (activeEx) {
    state.activeTray = activeEx.slot;
    state.targetTray = activeEx.target;
    state.activeTraySource = "extruder";
    if (activeEx.hasFilament !== null) state.extruderHasFilament = activeEx.hasFilament;
  } else if (state.trayNowRaw !== null) {
    state.activeTray = decodeTrayNow(state.trayNowRaw);
    state.activeTraySource = "tray_now";
    if (a?.trayTar !== undefined) state.targetTray = decodeTrayNow(a.trayTar);
  }

  resolveOccupancy(state);
  sortUnits(state);
}

function applyVersion(state: PrinterState, modules: { name: string; serial: string | null; firmware: string | null; productName: string | null }[]): void {
  for (const m of modules) {
    if (m.name === "ota") {
      state.firmware = m.firmware ?? state.firmware;
      state.productName = m.productName ?? state.productName;
      continue;
    }
    const unit = unitFromModuleName(m.name);
    if (!unit) continue;
    const entry = { unit: unit.unit, kind: unit.kind, serial: m.serial, firmware: m.firmware };
    const i = state.versionUnits.findIndex((v) => v.unit === unit.unit);
    if (i >= 0) state.versionUnits[i] = entry;
    else state.versionUnits.push(entry);
  }
  state.versionUnits.sort((a, b) => a.unit - b.unit);
  for (const u of state.units) refreshUnitKind(state, u);
}

// ---------------------------------------------------------------------------
// Event derivation
// ---------------------------------------------------------------------------

function trayEvents(prev: PrinterState, next: PrinterState, at: number, catchUp: boolean): PrinterEvent[] {
  const events: PrinterEvent[] = [];
  const prevTrays = new Map(allTrays(prev).map((t) => [slotKey(t.slot), t]));
  const nextTrays = new Map(allTrays(next).map((t) => [slotKey(t.slot), t]));
  const keys = new Set([...prevTrays.keys(), ...nextTrays.keys()]);
  const base = { serial: next.serial, at };

  for (const key of keys) {
    const p = prevTrays.get(key);
    const n = nextTrays.get(key);
    const slot = (n ?? p)!.slot;
    const prevOcc = p?.occupied ?? null;
    const nextOcc = n ? n.occupied : false; // A tray that disappeared with its unit is gone.
    const observation: Observation = prevOcc === null ? "initial" : catchUp ? "catch_up" : "live";
    const settledNow = n ? isTraySettled(next, n) : false;
    const announced = p?.settledAnnounced ?? false;
    if (n) n.settledAnnounced = settledNow;

    if (prevOcc !== true && nextOcc === true && n) {
      events.push({ ...base, type: "TrayInserted", slot: { ...slot }, settled: settledNow, observation, identity: trayIdentity(n), remainPct: n.remainPct, remainG: n.remainG, weightG: n.weightG });
      continue;
    }
    if (prevOcc === true && nextOcc !== true && p) {
      // nextOcc null can't happen for a known-occupied tray (occupancy never goes back to unknown), but be safe.
      if (nextOcc === false) events.push({ ...base, type: "TrayRemoved", slot: { ...slot }, settled: false, observation, previous: trayIdentity(p) });
      continue;
    }
    if (prevOcc === true && nextOcc === true && p && n) {
      const changed = identityDiff(p, n);
      if (changed.length > 0) {
        events.push({
          ...base,
          type: "TrayChanged",
          slot: { ...slot },
          settled: settledNow,
          observation,
          previous: trayIdentity(p),
          identity: trayIdentity(n),
          changed,
          remainPct: n.remainPct,
          remainG: n.remainG,
          weightG: n.weightG,
        });
        continue;
      }
      if (n) n.settledAnnounced = announced || settledNow;
      if (settledNow && !announced) {
        events.push({ ...base, type: "TraySettled", slot: { ...slot }, settled: true, observation, identity: trayIdentity(n), remainPct: n.remainPct, remainG: n.remainG, weightG: n.weightG });
      }
      if (p.remainPct !== n.remainPct || p.remainG !== n.remainG) {
        events.push({
          ...base,
          type: "RemainChanged",
          slot: { ...slot },
          settled: settledNow,
          observation,
          trayUuid: n.trayUuid,
          fromPct: p.remainPct,
          toPct: n.remainPct,
          fromG: p.remainG,
          toG: n.remainG,
          weightG: n.weightG,
        });
      }
    }
  }
  return events;
}

/** Merges reported nozzles into the state; returns an event per nozzle whose size or type changed. */
function applyNozzles(next: PrinterState, patch: StatusPatch, at: number): PrinterEvent[] {
  if (!patch.nozzles) return [];
  if (!Array.isArray(next.nozzles)) next.nozzles = [];
  const events: PrinterEvent[] = [];
  for (const n of patch.nozzles) {
    const prev = next.nozzles.find((x) => x.id === n.id);
    const merged: NozzleState = {
      id: n.id,
      diameterMm: n.diameterMm !== undefined ? n.diameterMm : (prev?.diameterMm ?? null),
      type: n.type !== undefined ? n.type : (prev?.type ?? null),
    };
    if (prev && prev.diameterMm === merged.diameterMm && prev.type === merged.type) continue;
    const previous = prev ? { diameterMm: prev.diameterMm, nozzleType: prev.type } : null;
    if (prev) Object.assign(prev, merged);
    else next.nozzles.push(merged);
    // A first report that says nothing (no size, no type) isn't news.
    if (!previous && merged.diameterMm === null && merged.type === null) continue;
    events.push({
      serial: next.serial,
      at,
      type: "NozzleReported",
      nozzle: merged.id,
      diameterMm: merged.diameterMm,
      nozzleType: merged.type,
      previous,
    });
  }
  next.nozzles.sort((a, b) => a.id - b.id);
  return events;
}

function startPrint(next: PrinterState, prevGcodeState: string | null, at: number, frameHadMapping: boolean): PrinterEvent {
  const pr = next.print;
  const gcodeState = pr.gcodeState!;
  const observedFromStart = prevGcodeState !== null && (gcodeState === "PREPARE" || (pr.percent ?? 0) <= 1);
  // A mapping left over from an earlier job must not be attributed to this one: keep it only if
  // the frame that started the job carried it. Later frames of the job may still report it.
  if (!frameHadMapping) {
    pr.mapping = null;
    pr.mappingSource = null;
  }
  // Adopt a project_file mapping that arrived shortly before the start (older firmware sends it only then).
  const pending = next.pendingMapping;
  if (pr.mapping === null && pending && at - pending.at <= PENDING_MAPPING_MAX_AGE_MS) {
    const idsMatch = (a: string | null, b: string | null) => a === null || b === null || a === b;
    if (idsMatch(pending.taskId, pr.taskId) && idsMatch(pending.subtaskId, pr.subtaskId)) {
      pr.mapping = pending.mapping;
      pr.mappingSource = "project_file";
    }
  }
  next.pendingMapping = null;
  pr.active = true;
  pr.startedAt = at;
  pr.observedFromStart = observedFromStart;
  pr.startSnapshot = snapshotTrays(next);
  pr.lastActivePercent = pr.percent;
  pr.lastActiveLayer = pr.layer;
  pr.traysUsed = next.activeTray ? [{ ...next.activeTray }] : [];
  return {
    serial: next.serial,
    at,
    type: "PrintStarted",
    taskId: pr.taskId,
    subtaskId: pr.subtaskId,
    subtaskName: pr.subtaskName,
    gcodeState,
    observedFromStart,
    percent: pr.percent,
    snapshot: pr.startSnapshot.map((s) => ({ ...s, slot: { ...s.slot }, colors: [...s.colors] })),
    mapping: pr.mapping ? pr.mapping.map((m) => (m ? { ...m } : null)) : null,
    activeTray: next.activeTray ? { ...next.activeTray } : null,
  };
}

function endPrint(
  next: PrinterState,
  ended: { taskId: string | null; subtaskId: string | null; subtaskName: string | null; mapping: (SlotRef | null)[] | null },
  result: "FINISH" | "FAILED" | "UNKNOWN",
  endReason: "state" | "idle" | "new_task",
  at: number,
): PrinterEvent {
  const pr = next.print;
  const event: PrinterEvent = {
    serial: next.serial,
    at,
    type: "PrintEnded",
    result,
    endReason,
    taskId: ended.taskId,
    subtaskId: ended.subtaskId,
    subtaskName: ended.subtaskName,
    startedAt: pr.startedAt,
    observedFromStart: pr.observedFromStart,
    lastPercent: pr.lastActivePercent,
    lastLayer: pr.lastActiveLayer,
    totalLayers: pr.totalLayers,
    startSnapshot: pr.startSnapshot,
    mapping: ended.mapping,
    traysUsed: pr.traysUsed.map((s) => ({ ...s })),
  };
  pr.active = false;
  pr.mapping = null;
  pr.mappingSource = null;
  pr.startedAt = null;
  pr.observedFromStart = false;
  pr.startSnapshot = null;
  pr.lastActivePercent = null;
  pr.lastActiveLayer = null;
  pr.traysUsed = [];
  return event;
}

function maxOf(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.max(a, b);
}

function printEvents(prev: PrinterState, next: PrinterState, at: number, frameHadMapping: boolean): PrinterEvent[] {
  const events: PrinterEvent[] = [];
  const pp = prev.print;
  const pr = next.print;
  const state = pr.gcodeState;
  const wasActive = pp.active;

  if (wasActive) {
    const prevIds = { taskId: pp.taskId, subtaskId: pp.subtaskId, subtaskName: pp.subtaskName, mapping: pp.mapping };
    // Fold this frame's progress into the running job before deciding whether it ended.
    const sameJob = !(
      (pp.taskId !== null && pr.taskId !== null && pp.taskId !== pr.taskId) ||
      (pp.subtaskId !== null && pr.subtaskId !== null && pp.subtaskId !== pr.subtaskId)
    );
    if (sameJob) {
      if (isActiveGcodeState(state) || isEndedGcodeState(state)) {
        pr.lastActivePercent = maxOf(pr.lastActivePercent, pr.percent);
        pr.lastActiveLayer = maxOf(pr.lastActiveLayer, pr.layer);
      }
      if (isEndedGcodeState(state)) {
        events.push(endPrint(next, { taskId: pr.taskId, subtaskId: pr.subtaskId, subtaskName: pr.subtaskName, mapping: pr.mapping }, state, "state", at));
        return events;
      }
      if (!isActiveGcodeState(state)) {
        events.push(endPrint(next, { taskId: pr.taskId, subtaskId: pr.subtaskId, subtaskName: pr.subtaskName, mapping: pr.mapping }, "UNKNOWN", "idle", at));
        return events;
      }
    } else {
      // Another job replaced the one we were tracking without an end state reaching us.
      const newMapping = frameHadMapping ? { mapping: pr.mapping, source: pr.mappingSource } : null;
      events.push(endPrint(next, prevIds, "UNKNOWN", "new_task", at));
      if (newMapping) {
        pr.mapping = newMapping.mapping;
        pr.mappingSource = newMapping.source;
      }
      if (isActiveGcodeState(state)) events.push(startPrint(next, pp.gcodeState, at, frameHadMapping));
      return events;
    }

    // Still running.
    if (next.activeTray && !pr.traysUsed.some((s) => sameSlot(s, next.activeTray))) pr.traysUsed.push({ ...next.activeTray });
    if (pp.percent !== pr.percent || pp.layer !== pr.layer || pp.totalLayers !== pr.totalLayers) {
      events.push({ serial: next.serial, at, type: "PrintProgress", taskId: pr.taskId, percent: pr.percent, layer: pr.layer, totalLayers: pr.totalLayers, gcodeState: state! });
    }
    return events;
  }

  if (isActiveGcodeState(state)) events.push(startPrint(next, pp.gcodeState, at, frameHadMapping));
  return events;
}

// ---------------------------------------------------------------------------
// Public entry points
// ---------------------------------------------------------------------------

export interface ApplyResult {
  state: PrinterState;
  events: PrinterEvent[];
  report: ParsedReport;
}

/**
 * Apply one parsed report to a printer's state. Returns a new state object (the input is not mutated)
 * and the events the transition produced, in this order: online, tray events, active tray, nozzles, print events.
 */
export function applyReport(prev: PrinterState, report: ParsedReport, receivedAt: number): ApplyResult {
  const next = structuredClone(prev);
  const at = receivedAt;
  const events: PrinterEvent[] = [];

  switch (report.kind) {
    case "invalid":
      next.stats.invalid++;
      return { state: next, events, report };
    case "ignored":
      next.stats.ignored++;
      next.lastMessageAt = at;
      next.firstMessageAt ??= at;
      return { state: next, events, report };
    case "connection":
      next.stats.other++;
      next.lastMessageAt = at;
      next.firstMessageAt ??= at;
      if (next.online !== report.online) {
        next.online = report.online;
        next.onlineChangedAt = at;
        events.push({ serial: next.serial, at, type: "PrinterOnlineChanged", online: report.online });
      }
      return { state: next, events, report };
    case "version":
      next.stats.other++;
      next.lastMessageAt = at;
      next.firstMessageAt ??= at;
      applyVersion(next, report.modules);
      return { state: next, events, report };
    case "project_file": {
      next.stats.other++;
      next.lastMessageAt = at;
      next.firstMessageAt ??= at;
      if (report.amsMapping) {
        const mapping = report.amsMapping.map((v) => decodeFlatSlot(v));
        if (next.print.active && next.print.mappingSource !== "print.mapping") {
          next.print.mapping = mapping;
          next.print.mappingSource = "project_file";
        } else if (!next.print.active) {
          next.pendingMapping = { mapping, taskId: report.taskId, subtaskId: report.subtaskId, at };
        }
      }
      return { state: next, events, report };
    }
    case "status": {
      const patch = report.patch;
      const catchUp = patch.frame === "full" && !prev.hasFullFrame && prev.lastMessageAt !== null;
      next.lastMessageAt = at;
      next.firstMessageAt ??= at;
      if (patch.frame === "full") {
        next.stats.full++;
        next.lastFullAt = at;
        next.hasFullFrame = true;
      } else {
        next.stats.delta++;
        next.lastDeltaAt = at;
      }
      // A status frame proves the printer is reachable.
      if (next.online !== true) {
        const wasKnown = next.online !== null;
        next.online = true;
        next.onlineChangedAt = at;
        if (wasKnown) events.push({ serial: next.serial, at, type: "PrinterOnlineChanged", online: true });
      }
      applyStatusPatch(next, patch, at);
      events.push(...trayEvents(prev, next, at, catchUp));
      if (!sameSlot(prev.activeTray, next.activeTray)) {
        events.push({ serial: next.serial, at, type: "ActiveTrayChanged", from: prev.activeTray ? { ...prev.activeTray } : null, to: next.activeTray ? { ...next.activeTray } : null });
      }
      events.push(...applyNozzles(next, patch, at));
      events.push(...printEvents(prev, next, at, patch.mapping !== undefined));
      return { state: next, events, report };
    }
  }
}

/** Parse and apply in one step. `prev` undefined starts a fresh state for `serial`. */
export function ingestReport(prev: PrinterState | undefined, serial: string, payload: unknown, receivedAt: number): ApplyResult {
  return applyReport(prev ?? createPrinterState(serial), parseReport(payload), receivedAt);
}

/**
 * In-memory holder for several printers, for the worker: `apply(serial, payload, receivedAt)` returns
 * the events. Still pure apart from its own map; persistence is the caller's job (`get` / `restore`).
 */
export class PrinterStateStore {
  private readonly states = new Map<string, PrinterState>();

  apply(serial: string, payload: unknown, receivedAt: number): ApplyResult {
    const result = ingestReport(this.states.get(serial), serial, payload, receivedAt);
    this.states.set(serial, result.state);
    return result;
  }

  get(serial: string): PrinterState | undefined {
    return this.states.get(serial);
  }

  serials(): string[] {
    return [...this.states.keys()];
  }

  /** Load persisted state (validated; unreadable values start fresh). */
  restore(serial: string, value: unknown): PrinterState {
    const state = restorePrinterState(serial, value);
    this.states.set(serial, state);
    return state;
  }

  /** See markConnectionReset. */
  connectionReset(serial: string, at: number): void {
    const s = this.states.get(serial) ?? createPrinterState(serial);
    this.states.set(serial, markConnectionReset(s, at));
  }

  delete(serial: string): void {
    this.states.delete(serial);
  }
}
