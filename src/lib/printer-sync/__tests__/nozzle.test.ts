// The nozzle a printer reports (print.nozzle_diameter / nozzle_type, device.nozzle.info[]): parsed
// from fixture frames, merged into the printer state with a NozzleReported event on change, stored by
// the domain, and compared with the hotend SPOOLROOM has installed (the "which hotend?" check).
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { printerNozzleReports } from "@/db/schema/accessories";
import { dismissNozzleCheck, nozzleReports, openNozzleChecks } from "@/lib/accessories/nozzle";
import { createAccessories, installAccessory } from "@/lib/accessories/service";
import { describeReportedNozzle, nozzleDisagrees, parseNozzleType } from "@/lib/accessories/spec";
import { createPrinter } from "@/lib/inventory/locations";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { PrinterSyncDomain } from "../domain";
import { parseReport, type StatusPatch } from "../parse";
import { createPrinterState, ingestReport, restorePrinterState } from "../state";
import { P1S_SERIAL, p1sFull } from "../__fixtures__/p1s-scenario";

const FIX = path.resolve(import.meta.dirname, "../__fixtures__");
const fixture = (name: string) => JSON.parse(readFileSync(path.join(FIX, name), "utf8")) as { report: unknown };

function status(payload: unknown): StatusPatch {
  const r = parseReport(payload);
  if (r.kind !== "status") throw new Error(`expected status, got ${r.kind}`);
  return r.patch;
}

const delta = (fields: Record<string, unknown>) => ({ print: { command: "push_status", msg: 1, sequence_id: "9", ...fields } });

describe("parsing the reported nozzle", () => {
  it("reads print.nozzle_diameter / nozzle_type (P1 series, ha-bambulab P1P fixture)", () => {
    expect(status(fixture("p1p-full.json").report).nozzles).toEqual([{ id: 0, diameterMm: 0.4, type: "hardened_steel" }]);
  });

  it("reads device.nozzle.info[] (P2S fixture), whose fields win over the flat ones", () => {
    expect(status(fixture("p2s-full.json").report).nozzles).toEqual([{ id: 0, diameterMm: 0.4, type: "HS01" }]);
    const both = status(delta({ nozzle_diameter: "0.4", nozzle_type: "stainless_steel", device: { nozzle: { info: [{ id: 0, diameter: 0.6, type: "HH01" }] } } }));
    expect(both.nozzles).toEqual([{ id: 0, diameterMm: 0.6, type: "HH01" }]);
  });

  it("reads both nozzles of a dual-nozzle printer (H2D fixture)", () => {
    expect(status(fixture("dual-nozzle-external-active.json").report).nozzles).toEqual([
      { id: 0, diameterMm: 0.4, type: "HS01" },
      { id: 1, diameterMm: 0.4, type: "HS01" },
    ]);
  });

  it("is defensive: missing fields stay undefined, junk and zero become null, no nozzle block means no patch", () => {
    expect(status(delta({ mc_percent: 3 })).nozzles).toBeUndefined();
    expect(status(delta({ nozzle_diameter: "0.6" })).nozzles).toEqual([{ id: 0, diameterMm: 0.6 }]);
    expect(status(delta({ nozzle_diameter: "0", nozzle_type: "" })).nozzles).toEqual([{ id: 0, diameterMm: null, type: null }]);
    expect(status(delta({ nozzle_diameter: "abc" })).nozzles).toBeUndefined();
    expect(status(delta({ device: { nozzle: { info: [{ id: -1, diameter: 0.4 }, { diameter: 0.4 }, "x"] } } })).nozzles).toBeUndefined();
  });

  it("decodes the type words and codes, and never guesses", () => {
    expect(parseNozzleType("hardened_steel")).toEqual({ material: "hardened_steel", materialName: "hardened steel", flow: "standard" });
    expect(parseNozzleType("stainless_steel").material).toBe("stainless_steel");
    expect(parseNozzleType("HS01")).toEqual({ material: "hardened_steel", materialName: "hardened steel", flow: "standard" });
    expect(parseNozzleType("HS00").material).toBe("stainless_steel");
    expect(parseNozzleType("HH01")).toMatchObject({ material: "hardened_steel", flow: "high_flow" });
    expect(parseNozzleType("HS05")).toEqual({ material: "other", materialName: "tungsten carbide", flow: "standard" });
    expect(parseNozzleType("HU01").flow).toBe("tpu_high_flow");
    expect(parseNozzleType("HS99")).toEqual({ material: null, materialName: null, flow: "standard" });
    expect(parseNozzleType("whatever")).toEqual({ material: null, materialName: null, flow: null });
    expect(parseNozzleType(null).material).toBeNull();
    expect(describeReportedNozzle(0.4, "HS01")).toBe("0.4 mm hardened steel");
    expect(describeReportedNozzle(0.4, "HH01")).toBe("0.4 mm high-flow hardened steel");
    expect(describeReportedNozzle(0.6, null)).toBe("0.6 mm (type not reported)");
  });

  it("compares a report with the installed hotend", () => {
    const hot = { id: 1, nozzleDiameterMm: 0.4, nozzleMaterial: "hardened_steel" as const };
    expect(nozzleDisagrees({ diameterMm: 0.4, material: "hardened_steel" }, hot)).toBe(false);
    expect(nozzleDisagrees({ diameterMm: 0.4, material: null }, hot)).toBe(false);
    expect(nozzleDisagrees({ diameterMm: 0.6, material: "hardened_steel" }, hot)).toBe(true);
    expect(nozzleDisagrees({ diameterMm: 0.4, material: "stainless_steel" }, hot)).toBe(true);
    expect(nozzleDisagrees({ diameterMm: 0.4, material: "hardened_steel" }, null)).toBe(true);
    expect(nozzleDisagrees({ diameterMm: null, material: "hardened_steel" }, null)).toBe(false);
  });
});

describe("printer state", () => {
  it("emits NozzleReported on the first report and on a change, not on repeats", () => {
    let s = ingestReport(undefined, "TEST", fixture("p1p-full.json").report, 1);
    expect(s.state.nozzles).toEqual([{ id: 0, diameterMm: 0.4, type: "hardened_steel" }]);
    expect(s.events.filter((e) => e.type === "NozzleReported")).toEqual([
      { serial: "TEST", at: 1, type: "NozzleReported", nozzle: 0, diameterMm: 0.4, nozzleType: "hardened_steel", previous: null },
    ]);
    s = ingestReport(s.state, "TEST", delta({ nozzle_diameter: "0.4", nozzle_type: "hardened_steel" }), 2);
    expect(s.events.some((e) => e.type === "NozzleReported")).toBe(false);
    s = ingestReport(s.state, "TEST", delta({ nozzle_diameter: "0.6" }), 3);
    expect(s.events.filter((e) => e.type === "NozzleReported")).toEqual([
      { serial: "TEST", at: 3, type: "NozzleReported", nozzle: 0, diameterMm: 0.6, nozzleType: "hardened_steel", previous: { diameterMm: 0.4, nozzleType: "hardened_steel" } },
    ]);
  });

  it("restores older saved state (without nozzles) as 'none reported yet'", () => {
    const saved = JSON.parse(JSON.stringify(createPrinterState("TEST"))) as Record<string, unknown>;
    delete saved.nozzles;
    expect(restorePrinterState("TEST", saved).nozzles).toEqual([]);
  });
});

describe("domain: storing the report and asking which hotend is installed", () => {
  let t: TestDb;
  let clock: number;
  let domain: PrinterSyncDomain;
  beforeEach(() => {
    t = openTestDb();
    clock = 1_800_000_000_000;
    domain = new PrinterSyncDomain({ getDb: () => t.db, now: () => clock, setTimer: () => ({}), clearTimer: () => {} });
  });
  afterEach(() => {
    domain.stop();
    t.close();
  });

  function feed(payload: unknown) {
    domain.handleReport(P1S_SERIAL, payload, clock);
    clock += 1000;
  }

  it("stores the report; the check opens on a mismatch, closes when the right hotend is installed, and 'keep as is' sticks until something changes", () => {
    const frame = p1sFull() as { print: Record<string, unknown> };
    frame.print.nozzle_diameter = "0.4";
    frame.print.nozzle_type = "hardened_steel";
    // Not linked to a SPOOLROOM printer yet: stored, but no check.
    feed(frame);
    expect(t.db.select().from(printerNozzleReports).all()).toEqual([
      expect.objectContaining({ serial: P1S_SERIAL, extruder: 0, diameterMm: 0.4, material: "hardened_steel", rawType: "hardened_steel" }),
    ]);
    expect(nozzleReports(t.db)).toEqual([]);

    const p = createPrinter(t.db, { name: "Garage P1S", model: "P1S", serial: P1S_SERIAL });
    // Nothing installed: ask.
    expect(openNozzleChecks(t.db)).toEqual([expect.objectContaining({ printerId: p.id, reported: "0.4 mm hardened steel", installedId: null, knownDiameterMm: 0.4 })]);

    const [stainless] = createAccessories(t.db, { kind: "hotend", nozzleDiameterMm: 0.4, nozzleMaterial: "stainless_steel" }, null).created;
    const [hardened] = createAccessories(t.db, { kind: "hotend", nozzleDiameterMm: 0.4, nozzleMaterial: "hardened_steel" }, null).created;
    installAccessory(t.db, { accessoryId: stainless.id, printerId: p.id }, null);
    expect(openNozzleChecks(t.db)[0]).toMatchObject({ installedId: stainless.id, installedTitle: "0.4 mm stainless steel hotend" });
    installAccessory(t.db, { accessoryId: hardened.id, printerId: p.id }, null);
    expect(openNozzleChecks(t.db)).toEqual([]);

    // The printer now reports a 0.6: ask again; "keep as is" hides it until the report changes.
    feed(delta({ nozzle_diameter: "0.6" }));
    expect(openNozzleChecks(t.db)).toHaveLength(1);
    dismissNozzleCheck(t.db, p.id);
    expect(openNozzleChecks(t.db)).toEqual([]);
    feed(delta({ nozzle_diameter: "0.6" })); // same report: still hidden
    expect(openNozzleChecks(t.db)).toEqual([]);
    feed(delta({ nozzle_diameter: "0.8" }));
    expect(openNozzleChecks(t.db)).toEqual([expect.objectContaining({ reported: "0.8 mm hardened steel" })]);
  });
});
