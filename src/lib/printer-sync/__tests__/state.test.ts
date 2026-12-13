import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { EXTERNAL_UNIT_INDEX } from "../ams-model";
import {
  applyReport,
  createPrinterState,
  findTray,
  ingestReport,
  isTraySettled,
  markConnectionReset,
  PrinterStateStore,
  restorePrinterState,
  trayFingerprint,
  type PrinterEvent,
  type PrinterState,
} from "../state";
import { parseReport } from "../parse";
import {
  delta,
  insertRead,
  insertStart,
  P1S_SERIAL,
  p1sFull,
  printFailedResetPercent,
  printFinish,
  printPrepare,
  printRunning,
  remainDrop,
  removeSlot1,
  RFID_A,
  RFID_A_TRAY,
  RFID_B,
} from "../__fixtures__/p1s-scenario";

const FIX = path.resolve(import.meta.dirname, "../__fixtures__");
const fixture = (name: string) => JSON.parse(readFileSync(path.join(FIX, name), "utf8")) as { report: unknown; version?: unknown };

/** Feed frames in order, collecting every event. */
function run(serial: string, frames: unknown[], start = 1_000_000, step = 1_000, initial?: PrinterState) {
  let state = initial;
  const all: PrinterEvent[] = [];
  const perFrame: PrinterEvent[][] = [];
  frames.forEach((f, i) => {
    const r = ingestReport(state, serial, f, start + i * step);
    state = r.state;
    all.push(...r.events);
    perFrame.push(r.events);
  });
  return { state: state!, events: all, perFrame };
}

const ofType = <T extends PrinterEvent["type"]>(events: PrinterEvent[], type: T) =>
  events.filter((e): e is Extract<PrinterEvent, { type: T }> => e.type === type);

describe("P2S + AMS 2 Pro full frame", () => {
  const { report, version } = fixture("p2s-full.json");
  const { state, events } = run("TEST-P2S-0001", [version, report]);

  it("builds the unit, trays, external holder and active tray", () => {
    expect(state.hasFullFrame).toBe(true);
    expect(state.productName).toBe("Bambu Lab P2S");
    expect(state.units.map((u) => [u.unit, u.kind, u.kindSource, u.trayCount])).toEqual([
      [0, "ams2_pro", "version", 4],
      [EXTERNAL_UNIT_INDEX, "external", "id", 1],
    ]);
    expect(state.units[0].serial).toBe("TEST-P2S-AMS-0001");
    expect(state.units[0].humidityPct).toBe(16);
    const t0 = findTray(state, { unit: 0, tray: 0 })!;
    expect(t0).toMatchObject({ occupied: true, occupancySource: "exist_bits", trayUuid: "C234B32CD1C14E0587B0CF6BF8753D0F", filamentId: "GFA01", remainPct: 41, isBbl: true, reading: false });
    expect(isTraySettled(state, t0)).toBe(true);
    // Third-party tray: occupied, no RFID identity, fingerprint from preset/type/color.
    const t3 = findTray(state, { unit: 0, tray: 3 })!;
    expect(t3).toMatchObject({ occupied: true, trayUuid: null, filamentId: "GFG99", type: "PETG" });
    expect(trayFingerprint(t3)).toBe("GFG99|PETG|#FFFFFFFF");
    // External holder (vir_slot 255) is empty: blank fields.
    expect(findTray(state, { unit: EXTERNAL_UNIT_INDEX, tray: 0 })).toMatchObject({ occupied: false, occupancySource: "fields" });
    // Active tray from device.extruder snow (3 -> unit 0 tray 3), filament sensor on.
    expect(state.activeTray).toEqual({ unit: 0, tray: 3 });
    expect(state.activeTraySource).toBe("extruder");
    expect(state.extruderHasFilament).toBe(true);
    expect(state.amsStatus).toMatchObject({ main: 3 });
  });

  it("reports initial trays and joins the running print mid-way with its mapping", () => {
    const inserted = ofType(events, "TrayInserted");
    expect(inserted).toHaveLength(4);
    expect(inserted.every((e) => e.observation === "initial")).toBe(true);
    // ams_status main 3 is "assist", not RFID identifying; P2S trays carry state 11 (steady).
    expect(inserted.every((e) => e.settled)).toBe(true);
    const started = ofType(events, "PrintStarted");
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ taskId: "6456", observedFromStart: false, percent: 64, mapping: [{ unit: 0, tray: 3 }], activeTray: { unit: 0, tray: 3 } });
    expect(started[0].snapshot.map((s) => s.slot.tray)).toEqual([0, 1, 2, 3]);
    expect(state.print).toMatchObject({ active: true, mappingSource: "print.mapping", traysUsed: [{ unit: 0, tray: 3 }] });
  });
});

describe("multi-AMS with an AMS HT", () => {
  const { report, version } = fixture("multi-ams-ht-full.json");
  const { state } = run("TEST-HT", [report, version]);

  it("models AMS, AMS 2 Pro and AMS HT units (HT ids >= 0x80, one tray, bit 16)", () => {
    expect(state.units.map((u) => [u.unit, u.kind, u.trayCount])).toEqual([
      [0, "ams", 4],
      [1, "ams", 4],
      [2, "ams2_pro", 4],
      [128, "ams_ht", 1],
      [EXTERNAL_UNIT_INDEX, "external", 1],
    ]);
    expect(findTray(state, { unit: 2, tray: 0 })).toMatchObject({ occupied: false, filamentId: null, trayUuid: null });
    expect(findTray(state, { unit: 2, tray: 1 })).toMatchObject({ occupied: true, type: "ABS" });
    expect(findTray(state, { unit: 128, tray: 0 })).toMatchObject({ occupied: true, occupancySource: "exist_bits", type: "PA-CF" });
    expect(state.activeTray).toBeNull();
  });
});

describe("dual-nozzle printer with the external spool active", () => {
  const { state } = run("TEST-DUAL", [fixture("dual-nozzle-external-active.json").report]);
  it("maps vir_slot 255/254 to the external holder's main/deputy positions by kind", () => {
    const ext = state.units.find((u) => u.unit === EXTERNAL_UNIT_INDEX)!;
    expect(ext.trays.map((t) => [t.slot.tray, t.type, t.occupied])).toEqual([
      [0, "TPU", true],
      [1, "PLA", true],
    ]);
    // snow 0xFF00 on the active (right) extruder = external main.
    expect(state.activeTray).toEqual({ unit: EXTERNAL_UNIT_INDEX, tray: 0 });
  });
});

describe("P1S session: deltas, inserts, removals, remain, print lifecycle", () => {
  it("full frame: occupancy from tray_exist_bits, vt_tray external, tray_now", () => {
    const { state, events } = run(P1S_SERIAL, [p1sFull()]);
    expect(state.units.map((u) => [u.unit, u.kind, u.kindSource])).toEqual([
      [0, "ams", "default"],
      [EXTERNAL_UNIT_INDEX, "external", "id"],
    ]);
    expect(findTray(state, { unit: 0, tray: 0 })).toMatchObject({ occupied: true, trayUuid: RFID_A.uuid, tagUid: RFID_A.tagUid, remainPct: 80, weightG: 1000, stateBits: null });
    expect(findTray(state, { unit: 0, tray: 2 })).toMatchObject({ occupied: false });
    expect(findTray(state, { unit: EXTERNAL_UNIT_INDEX, tray: 0 })).toMatchObject({ occupied: false });
    expect(state.activeTray).toBeNull();
    expect(state.activeTraySource).toBe("tray_now");
    expect(state.flags.homeFlag! & 0x80).toBe(0x80);
    expect(ofType(events, "TrayInserted").map((e) => e.slot.tray)).toEqual([0, 1, 3]);
    expect(ofType(events, "PrintStarted")).toHaveLength(0);
  });

  it("RFID insert: unsettled insert while reading, then a settled TrayChanged with the identity", () => {
    const { perFrame, state } = run(P1S_SERIAL, [p1sFull(), insertStart(), insertRead()]);
    const [ins] = perFrame[1];
    expect(ins).toMatchObject({ type: "TrayInserted", slot: { unit: 0, tray: 2 }, settled: false, observation: "live" });
    expect(ins.type === "TrayInserted" && ins.identity.trayUuid).toBeNull();
    const changed = perFrame[2].find((e) => e.type === "TrayChanged");
    expect(changed).toMatchObject({ slot: { unit: 0, tray: 2 }, settled: true, observation: "live", remainPct: 95, weightG: 1000 });
    if (changed?.type !== "TrayChanged") throw new Error();
    expect(changed.identity).toMatchObject({ trayUuid: RFID_B.uuid, tagUid: RFID_B.tagUid, filamentId: "GFA01", trayIdName: "A01-K01", subBrands: "PLA Matte", color: "#000000FF" });
    expect(changed.changed).toEqual(expect.arrayContaining(["trayUuid", "tagUid", "filamentId"]));
    expect(findTray(state, { unit: 0, tray: 2 })?.isBbl).toBe(true);
  });

  it("insert that is still being identified is never settled (ams_status main 2)", () => {
    const { perFrame } = run(P1S_SERIAL, [p1sFull(), delta({ ams_status: 0x0200, ams: { tray_exist_bits: "f", ams: [{ id: "0", tray: [RFID_A_TRAY(2, 50)] }] } })]);
    const ins = perFrame[1].find((e) => e.type === "TrayInserted");
    expect(ins).toMatchObject({ settled: false });
    // Once identification ends, a TraySettled follows (identity unchanged).
    const after = ingestReport(run(P1S_SERIAL, [p1sFull(), delta({ ams_status: 0x0200, ams: { tray_exist_bits: "f", ams: [{ id: "0", tray: [RFID_A_TRAY(2, 50)] }] } })]).state, P1S_SERIAL, delta({ ams_status: 0 }), 9_999_999);
    expect(after.events).toEqual([expect.objectContaining({ type: "TraySettled", slot: { unit: 0, tray: 2 }, settled: true })]);
  });

  it("removal: bare tray + exist bit clear -> TrayRemoved with the previous identity, fields cleared", () => {
    const { perFrame, state } = run(P1S_SERIAL, [p1sFull(), removeSlot1()]);
    expect(perFrame[1]).toEqual([expect.objectContaining({ type: "TrayRemoved", slot: { unit: 0, tray: 1 }, previous: expect.objectContaining({ filamentId: "GFG99", type: "PETG" }) })]);
    expect(findTray(state, { unit: 0, tray: 1 })).toMatchObject({ occupied: false, filamentId: null, type: null, color: null, fieldsSeen: false });
  });

  it("exist bit clearing alone also clears a stale tray (no lingering spool)", () => {
    const { state, perFrame } = run(P1S_SERIAL, [p1sFull(), delta({ ams: { tray_exist_bits: "a" } })]);
    expect(perFrame[1].map((e) => e.type)).toEqual(["TrayRemoved"]);
    expect(findTray(state, { unit: 0, tray: 0 })).toMatchObject({ occupied: false, trayUuid: null, remainPct: null });
  });

  it("third-party spool swapped for another color in place -> TrayChanged on the fingerprint", () => {
    const swap = delta({ ams: { ams: [{ id: "0", tray: [{ id: "3", tray_info_idx: "GFL99", tray_type: "PLA", tray_color: "FF0000FF", cols: ["FF0000FF"], tray_uuid: "00000000000000000000000000000000", tag_uid: "0000000000000000" }] }] } });
    const { perFrame } = run(P1S_SERIAL, [p1sFull(), swap]);
    expect(perFrame[1]).toEqual([expect.objectContaining({ type: "TrayChanged", slot: { unit: 0, tray: 3 }, changed: ["color", "colors"] })]);
  });

  it("flipped RFID spool (other tag, same tray_uuid) reports only a tag_uid change", () => {
    const flipped = { ...RFID_A_TRAY(0, 80), tag_uid: RFID_A.tagUidOtherSide };
    const { perFrame } = run(P1S_SERIAL, [p1sFull(), delta({ ams: { ams: [{ id: "0", tray: [flipped] }] } })]);
    expect(perFrame[1]).toEqual([expect.objectContaining({ type: "TrayChanged", changed: ["tagUid"], identity: expect.objectContaining({ trayUuid: RFID_A.uuid }) })]);
  });

  it("print: PREPARE starts (observed from start), progress, remain drop, FAILED keeps the last progress", () => {
    const frames = [p1sFull(), printPrepare(), printRunning(10, 12), remainDrop(79), printRunning(37, 44), printFailedResetPercent()];
    const { events, state } = run(P1S_SERIAL, frames);
    const [started] = ofType(events, "PrintStarted");
    expect(started).toMatchObject({ taskId: "700001", subtaskId: "700002", subtaskName: "Cable clip", observedFromStart: true, mapping: null });
    expect(started.snapshot.map((s) => [s.slot.tray, s.trayUuid])).toEqual([
      [0, RFID_A.uuid],
      [1, null],
      [3, null],
    ]);
    expect(ofType(events, "ActiveTrayChanged")).toEqual([expect.objectContaining({ from: null, to: { unit: 0, tray: 0 } })]);
    expect(ofType(events, "PrintProgress").map((e) => e.percent)).toEqual([10, 37]);
    expect(ofType(events, "RemainChanged")).toEqual([expect.objectContaining({ slot: { unit: 0, tray: 0 }, trayUuid: RFID_A.uuid, fromPct: 80, toPct: 79, settled: true })]);
    const [ended] = ofType(events, "PrintEnded");
    expect(ended).toMatchObject({ result: "FAILED", endReason: "state", taskId: "700001", lastPercent: 37, lastLayer: 44, totalLayers: 120, traysUsed: [{ unit: 0, tray: 0 }], observedFromStart: true });
    expect(ended.startSnapshot).toHaveLength(3);
    expect(state.print).toMatchObject({ active: false, gcodeState: "FAILED", startSnapshot: null, traysUsed: [] });
  });

  it("print: FINISH ends once; repeated FINISH frames do nothing", () => {
    const { events } = run(P1S_SERIAL, [p1sFull(), printPrepare(), printRunning(50, 60), printFinish(), printFinish(), delta({ gcode_state: "IDLE" })]);
    const ended = ofType(events, "PrintEnded");
    expect(ended).toHaveLength(1);
    expect(ended[0]).toMatchObject({ result: "FINISH", lastPercent: 100, lastLayer: 120 });
  });

  it("print: a job that vanishes to IDLE ends as UNKNOWN (needs review)", () => {
    const { events } = run(P1S_SERIAL, [p1sFull(), printPrepare(), printRunning(20, 20), delta({ gcode_state: "IDLE", mc_percent: 0 })]);
    expect(ofType(events, "PrintEnded")).toEqual([expect.objectContaining({ result: "UNKNOWN", endReason: "idle", lastPercent: 20 })]);
  });

  it("print: a new task id while running ends the old job as UNKNOWN and starts the new one", () => {
    const { events } = run(P1S_SERIAL, [p1sFull(), printPrepare(), printRunning(30, 30), delta({ gcode_state: "RUNNING", task_id: "800001", subtask_id: "800002", mc_percent: 2 })]);
    expect(events.filter((e) => e.type === "PrintEnded" || e.type === "PrintStarted").map((e) => [e.type, "taskId" in e ? e.taskId : null])).toEqual([
      ["PrintStarted", "700001"],
      ["PrintEnded", "700001"],
      ["PrintStarted", "800001"],
    ]);
    expect(ofType(events, "PrintEnded")[0]).toMatchObject({ result: "UNKNOWN", endReason: "new_task", lastPercent: 30 });
  });

  it("print: a task id that only arrives after PREPARE is not a new job", () => {
    const { events } = run(P1S_SERIAL, [p1sFull(), delta({ gcode_state: "PREPARE", task_id: "0" }), delta({ task_id: "700001", gcode_state: "RUNNING", mc_percent: 1 }), printFinish()]);
    expect(ofType(events, "PrintStarted")).toHaveLength(1);
    expect(ofType(events, "PrintEnded")).toEqual([expect.objectContaining({ result: "FINISH", taskId: "700001" })]);
  });

  it("print: a project_file ams_mapping seen just before the start is attached to the job", () => {
    const projectFile = { print: { command: "project_file", task_id: "700001", subtask_id: "700002", ams_mapping: [3, 0, -1] } };
    const { events } = run(P1S_SERIAL, [p1sFull(), projectFile, printPrepare(), printFinish()]);
    const mapping = [{ unit: 0, tray: 3 }, { unit: 0, tray: 0 }, null];
    expect(ofType(events, "PrintStarted")[0].mapping).toEqual(mapping);
    expect(ofType(events, "PrintEnded")[0].mapping).toEqual(mapping);
  });

  it("print: a stale project_file mapping (older than 10 min) is not attached", () => {
    const projectFile = { print: { command: "project_file", task_id: "1", ams_mapping: [3] } };
    const { events } = run(P1S_SERIAL, [p1sFull(), projectFile, printPrepare()], 0, 11 * 60 * 1000);
    expect(ofType(events, "PrintStarted")[0].mapping).toBeNull();
  });

  it("first frame mid-print: started but not observed from start", () => {
    const { events } = run(P1S_SERIAL, [delta({ gcode_state: "RUNNING", mc_percent: 40, task_id: "5" })]);
    expect(ofType(events, "PrintStarted")[0]).toMatchObject({ observedFromStart: false, percent: 40 });
  });
});

describe("delta-only start (no pushall: listen-only mode)", () => {
  it("builds what it can from deltas and leaves unknown slots unknown", () => {
    const { state, events } = run(P1S_SERIAL, [
      delta({ ams: { ams: [{ id: "0", humidity: "3", tray: [{ id: "1", remain: 50 }] }] } }),
      delta({ ams: { ams: [{ id: "0", tray: [RFID_A_TRAY(0, 70)] }] } }),
    ]);
    expect(state.hasFullFrame).toBe(false);
    expect(findTray(state, { unit: 0, tray: 1 })).toMatchObject({ occupied: null, occupancySource: "unknown", remainPct: 50 });
    expect(findTray(state, { unit: 0, tray: 0 })).toMatchObject({ occupied: true, occupancySource: "fields" });
    expect(findTray(state, { unit: 0, tray: 3 })).toMatchObject({ occupied: null });
    expect(events).toEqual([expect.objectContaining({ type: "TrayInserted", slot: { unit: 0, tray: 0 }, observation: "initial" })]);
    // An exist-bit frame later resolves every slot, including those never described.
    const r = ingestReport(state, P1S_SERIAL, delta({ ams: { tray_exist_bits: "9" } }), 5_000_000);
    expect(findTray(r.state, { unit: 0, tray: 3 })).toMatchObject({ occupied: true, occupancySource: "exist_bits", fieldsSeen: false });
    expect(r.events.map((e) => [e.type, "slot" in e ? e.slot.tray : null, "settled" in e ? e.settled : null])).toEqual([["TrayInserted", 3, false]]);
  });
});

describe("timestamps, counters and connection handling", () => {
  it("tracks full/delta times and counts per message type", () => {
    const frames = [p1sFull(), delta({ mc_percent: 1 }), { info: { command: "get_version", module: [] } }, { print: { command: "gcode_line" } }, "garbage", { event: { event: "client.disconnected" } }];
    const { state, events } = run(P1S_SERIAL, frames, 100, 10);
    expect(state.stats).toEqual({ full: 1, delta: 1, other: 2, ignored: 1, invalid: 1 });
    expect(state).toMatchObject({ firstMessageAt: 100, lastFullAt: 100, lastDeltaAt: 110, lastAmsAt: 100, lastMessageAt: 150, online: false, onlineChangedAt: 150 });
    expect(events.at(-1)).toMatchObject({ type: "PrinterOnlineChanged", online: false });
    // The next status frame brings it back online.
    const back = ingestReport(state, P1S_SERIAL, delta({}), 200);
    expect(back.events).toEqual([expect.objectContaining({ type: "PrinterOnlineChanged", online: true })]);
  });

  it("after a connection reset the first full frame reports differences as catch_up", () => {
    const first = run(P1S_SERIAL, [p1sFull()]).state;
    const reset = markConnectionReset(first, 2_000_000);
    expect(reset.hasFullFrame).toBe(false);
    const full = p1sFull();
    full.print.ams.tray_exist_bits = "a"; // slot 0 emptied while we weren't listening
    full.print.ams.ams[0].tray[0] = { id: "0" } as never;
    const r = ingestReport(reset, P1S_SERIAL, full, 2_000_100);
    expect(r.events).toEqual([expect.objectContaining({ type: "TrayRemoved", slot: { unit: 0, tray: 0 }, observation: "catch_up" })]);
    expect(r.state.hasFullFrame).toBe(true);
  });

  it("a full frame drops units it no longer lists", () => {
    const { state } = run("TEST-HT", [fixture("multi-ams-ht-full.json").report]);
    const reduced = fixture("multi-ams-ht-full.json").report as { print: { ams: { ams: { id: string }[] } } };
    reduced.print.ams.ams = reduced.print.ams.ams.filter((u) => u.id !== "128");
    const r = ingestReport(state, "TEST-HT", reduced, 9_000_000);
    expect(r.state.units.map((u) => u.unit)).not.toContain(128);
    expect(r.events).toEqual([expect.objectContaining({ type: "TrayRemoved", slot: { unit: 128, tray: 0 } })]);
  });
});

describe("purity and persistence", () => {
  it("does not mutate the previous state", () => {
    const s0 = run(P1S_SERIAL, [p1sFull()]).state;
    const before = JSON.stringify(s0);
    applyReport(s0, parseReport(removeSlot1()), 5);
    applyReport(s0, parseReport(printPrepare()), 6);
    expect(JSON.stringify(s0)).toBe(before);
  });

  it("round-trips through JSON and keeps tracking an active print after a restart", () => {
    const { state } = run(P1S_SERIAL, [p1sFull(), printPrepare(), printRunning(60, 70)]);
    const restored = restorePrinterState(P1S_SERIAL, JSON.parse(JSON.stringify(state)));
    expect(restored.hasFullFrame).toBe(false);
    expect(restored.print.active).toBe(true);
    const r = ingestReport(restored, P1S_SERIAL, printFinish(), 9_000_000);
    expect(r.events).toEqual(expect.arrayContaining([expect.objectContaining({ type: "PrintEnded", result: "FINISH", taskId: "700001" })]));
  });

  it("starts fresh from unreadable or foreign persisted state", () => {
    expect(restorePrinterState(P1S_SERIAL, null)).toEqual(createPrinterState(P1S_SERIAL));
    expect(restorePrinterState(P1S_SERIAL, { version: 999 })).toEqual(createPrinterState(P1S_SERIAL));
    const other = run("OTHER", [p1sFull()]).state;
    expect(restorePrinterState(P1S_SERIAL, other)).toEqual(createPrinterState(P1S_SERIAL));
  });

  it("PrinterStateStore keeps one state per serial", () => {
    const store = new PrinterStateStore();
    store.apply(P1S_SERIAL, p1sFull(), 1);
    store.apply("TEST-P2S-0001", fixture("p2s-full.json").report, 2);
    expect(store.serials().sort()).toEqual([P1S_SERIAL, "TEST-P2S-0001"].sort());
    const r = store.apply(P1S_SERIAL, removeSlot1(), 3);
    expect(r.events.map((e) => e.type)).toEqual(["TrayRemoved"]);
    store.connectionReset(P1S_SERIAL, 4);
    expect(store.get(P1S_SERIAL)?.hasFullFrame).toBe(false);
  });
});
