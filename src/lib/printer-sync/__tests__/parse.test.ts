import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseReport, type StatusPatch } from "../parse";

const FIX = path.resolve(import.meta.dirname, "../__fixtures__");
const fixture = (name: string) => JSON.parse(readFileSync(path.join(FIX, name), "utf8")) as { report: unknown; version?: unknown };

function status(payload: unknown): StatusPatch {
  const r = parseReport(payload);
  if (r.kind !== "status") throw new Error(`expected status, got ${r.kind}`);
  return r.patch;
}

describe("parseReport: input handling", () => {
  it("accepts a Buffer, a JSON string or an object", () => {
    const obj = { print: { command: "push_status", msg: 1, mc_percent: 5 } };
    expect(status(Buffer.from(JSON.stringify(obj))).percent).toBe(5);
    expect(status(JSON.stringify(obj)).percent).toBe(5);
    expect(status(obj).percent).toBe(5);
  });
  it("never throws on junk", () => {
    expect(parseReport("{not json").kind).toBe("invalid");
    expect(parseReport(Buffer.from([0xff, 0x00])).kind).toBe("invalid");
    expect(parseReport(null).kind).toBe("invalid");
    expect(parseReport([1, 2]).kind).toBe("invalid");
    expect(parseReport(42).kind).toBe("invalid");
    expect(parseReport({}).kind).toBe("ignored");
    expect(parseReport({ print: "nope" }).kind).toBe("ignored");
  });
  it("ignores print commands other than push_status / project_file", () => {
    expect(parseReport({ print: { command: "gcode_line", param: "G28" } })).toEqual({ kind: "ignored", reason: "print.gcode_line" });
    expect(parseReport({ print: { command: "extrusion_cali_get" } }).kind).toBe("ignored");
  });
  it("reads cloud presence events", () => {
    expect(parseReport({ event: { event: "client.connected" } })).toEqual({ kind: "connection", online: true });
    expect(parseReport({ event: { event: "client.disconnected" } })).toEqual({ kind: "connection", online: false });
  });
});

describe("parseReport: leniency", () => {
  it("tolerates string numbers, ignores unknown keys and drops unreadable values", () => {
    const p = status({
      print: {
        command: "push_status",
        msg: "1",
        mc_percent: "42",
        layer_num: "17",
        total_layer_num: 200,
        gcode_state: "running",
        brand_new_firmware_field: { x: 1 },
        ams_status: "not a number",
        ams: {
          tray_now: "6",
          tray_exist_bits: "f",
          ams: [
            { id: "1", humidity: "9", humidity_raw: "33", temp: "27.5", info: "1003", tray: [{ id: 0, tray_weight: "1000", remain: "61", remain_g: 612, tray_diameter: "1.75" }, "junk", { no_id: true }] },
            { id: "x" },
          ],
        },
      },
    });
    expect(p.frame).toBe("delta");
    expect(p.percent).toBe(42);
    expect(p.layer).toBe(17);
    expect(p.totalLayers).toBe(200);
    expect(p.gcodeState).toBe("RUNNING");
    expect(p.amsStatus).toBeUndefined();
    expect(p.ams?.trayNow).toBe(6);
    expect(p.ams?.units).toHaveLength(1);
    const u = p.ams!.units![0];
    expect(u).toMatchObject({ id: 1, info: 0x1003, humidityPct: 33, tempC: 27.5 });
    expect(u.humidityLevel).toBeUndefined(); // 9 is outside the 1-5 level range
    expect(u.trays).toEqual([{ id: 0, bare: false, weightG: 1000, remainPct: 61, remainG: 612, diameterMm: 1.75 }]);
    expect(Object.keys(p)).not.toContain("brand_new_firmware_field");
  });
  it("maps 'no value' markers to null and keeps absent fields undefined", () => {
    const p = status({
      print: {
        command: "push_status",
        task_id: "0",
        subtask_id: "",
        ams: {
          ams: [
            {
              id: "0",
              tray: [
                { id: "0", remain: -1, remain_g: -1, tray_weight: "0", tray_diameter: "0.00", tag_uid: "0000000000000000", tray_uuid: "00000000000000000000000000000000", tray_id_name: "", tray_info_idx: "GFL99", tray_type: "PLA", tray_sub_brands: "", tray_color: "d357feff", cols: ["d357feff", "bad"] },
                { id: "1" },
              ],
            },
          ],
        },
      },
    });
    expect(p.taskId).toBeNull();
    expect(p.subtaskId).toBeNull();
    expect(p.gcodeState).toBeUndefined();
    const [t0, t1] = p.ams!.units![0].trays!;
    expect(t0).toEqual({
      id: 0,
      bare: false,
      remainPct: null,
      remainG: null,
      weightG: null,
      diameterMm: null,
      tagUid: null,
      trayUuid: null,
      trayIdName: null,
      filamentId: "GFL99",
      type: "PLA",
      subBrands: null,
      color: "#D357FEFF",
      colors: ["#D357FEFF"],
    });
    expect(t1).toEqual({ id: 1, bare: true });
  });
  it("reads layer info nested under 3D (P2S)", () => {
    expect(status({ print: { command: "push_status", "3D": { layer_num: 3, total_layer_num: 9 } } })).toMatchObject({ layer: 3, totalLayers: 9 });
  });
  it("rejects out-of-range progress", () => {
    expect(status({ print: { command: "push_status", mc_percent: 140 } }).percent).toBeUndefined();
  });
});

describe("parseReport: real payload shapes (ha-bambulab mocks, MIT)", () => {
  it("P2S full frame: AMS 2 Pro, vir_slot external, extruder snow, print.mapping", () => {
    const p = status(fixture("p2s-full.json").report);
    expect(p.frame).toBe("full");
    expect(p.gcodeState).toBe("RUNNING");
    expect(p).toMatchObject({ percent: 64, layer: 170, totalLayers: 305, taskId: "6456", subtaskId: null, subtaskName: "Rear Dry Pod AMS 2 PRO", mapping: [3], amsStatus: 768 });
    const unit = p.ams!.units![0];
    expect(unit.info).toBe(0x1003);
    expect(unit.trays).toHaveLength(4);
    expect(unit.trays![0]).toMatchObject({ state: 11, filamentId: "GFA01", trayIdName: "A01-W2", trayUuid: "C234B32CD1C14E0587B0CF6BF8753D0F", tagUid: "8A41A5A600000100", remainPct: 41, weightG: 1000, color: "#FFFFFFFF" });
    expect(unit.trays![2]).toMatchObject({ filamentId: "GFL99", trayUuid: null, tagUid: null, remainPct: null, weightG: null });
    expect(p.vtTray).toBeUndefined();
    expect(p.virSlots).toEqual([expect.objectContaining({ id: 255, filamentId: null, type: null, color: "#00000000" })]);
    expect(p.extruders).toEqual([{ id: 0, snow: 3, spre: 3, star: 3, info: 78 }]);
    expect(p.extruderState).toBe(1);
    expect(p.ams).toMatchObject({ trayExistBits: "f", trayNow: 3, trayReadingBits: "0" });
  });
  it("get_version modules", () => {
    const r = parseReport(fixture("p2s-full.json").version);
    expect(r.kind).toBe("version");
    if (r.kind !== "version") return;
    expect(r.modules.find((m) => m.name === "n3f/0")).toMatchObject({ serial: "TEST-P2S-AMS-0001", firmware: "03.00.21.29", productName: "AMS 2 Pro (1)" });
    expect(r.modules.find((m) => m.name === "ota")).toMatchObject({ productName: "Bambu Lab P2S", firmware: "01.01.00.00" });
  });
  it("P1-series full frame: vt_tray, no tray state, string ids", () => {
    const p = status(fixture("p1p-full.json").report);
    expect(p.frame).toBe("full");
    expect(p.gcodeState).toBe("FAILED");
    expect(p.vtTray).toMatchObject({ id: 254, filamentId: "P9816594", type: "PLA", color: "#161616FF" });
    expect(p.ams!.units![0].trays![0].state).toBeUndefined();
    expect(p.extruders).toBeUndefined();
    expect(p.hwSwitchState).toBe(1);
  });
});

describe("parseReport: project_file", () => {
  it("reads the flat-slot ams_mapping and task ids", () => {
    const r = parseReport({ print: { command: "project_file", task_id: "123", subtask_id: "456", subtask_name: "Bracket", ams_mapping: [0, "5", -1], use_ams: true, url: "https://example.invalid/x.3mf" } });
    expect(r).toEqual({ kind: "project_file", taskId: "123", subtaskId: "456", subtaskName: "Bracket", amsMapping: [0, 5, -1], useAms: true });
  });
});
