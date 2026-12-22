import { describe, expect, it } from "vitest";
import type { PrintCardView, PrinterCardView, SlotView } from "@/lib/printer-sync/view";
import { firstChoice, homePrinter, openingOf, type LastPrint } from "./print";

const NOW = new Date(2026, 11, 22, 17, 16).getTime();
const MIN = 60_000;

const slot = (o: Partial<SlotView> = {}): SlotView =>
  ({
    key: "0:0",
    unit: 0,
    tray: 0,
    label: "AMS 1 slot 1",
    shortLabel: "Slot 1",
    locationId: 11,
    active: true,
    loaded: true,
    reading: { occupied: true, type: "PLA", hex: "#101010", catalogColorName: null },
    spool: { id: 1, code: "S-0064", colorName: "Scarlet Red", swatchHex: "#DE4343", remainingG: 412 },
    markedEmpty: null,
    drift: null,
    drawing: { kind: "filament", hexes: ["#DE4343"], fill: 0.4, finish: "matte", format: "spool" },
    ...o,
  }) as SlotView;

const print = (o: Partial<PrintCardView> = {}): PrintCardView => ({
  gcodeState: "RUNNING",
  percent: 62,
  layer: 148,
  totalLayers: 239,
  remainingMin: 84,
  readyAt: NOW + 84 * MIN,
  jobId: 7,
  name: "Planter, spiral",
  nameEnglish: null,
  active: true,
  runout: [],
  runoutWarnings: [],
  ...o,
});

const printer = (o: Partial<PrinterCardView> = {}): PrinterCardView =>
  ({
    serial: "A",
    name: "P1S",
    online: true,
    source: "live",
    lastMessageAt: NOW - 5 * MIN,
    savedAt: null,
    units: [{ unit: 0, label: "AMS 1", slots: [slot()] }],
    print: print(),
    ...o,
  }) as PrinterCardView;

const last = (o: Partial<LastPrint> = {}): LastPrint => ({
  jobId: 5,
  serial: "A",
  name: "Hook",
  nameEnglish: null,
  outcome: "finished",
  endedAt: NOW - 180 * MIN,
  durationMs: 125 * MIN,
  lastPercent: 99,
  grams: 164,
  spool: { code: "S-0031", colorName: "Dawn", hexes: ["#E94B3C", "#F2A93B"], finish: "silk", fill: 0.6, remainingG: 612 },
  ...o,
});

describe("a print under way", () => {
  it("says how far, when it is ready, and what it prints from", () => {
    const p = homePrinter(printer(), null, NOW);
    expect(p).toMatchObject({
      state: "printing",
      busy: true,
      big: { value: "62", unit: "%", label: "62 percent done" },
      when: "Ready 6:40 PM",
      left: "1 h 24 min left",
      note: "Layer 148 of 239",
      tab: "1 h 24 min",
      doing: "Printing, 62%",
      title: "Planter, spiral",
      href: "/prints/7",
      filament: { name: "Scarlet Red", hexes: ["#DE4343"], value: "412 g left", note: "S-0064", href: "/inventory/S-0064" },
      scene: { kind: "print", hexes: ["#DE4343"], fill: 0.4, pct: 0.62, run: 1 },
    });
  });

  it("stands still while paused, without a ready time", () => {
    const p = homePrinter(printer({ print: print({ gcodeState: "PAUSE", readyAt: null }) }), null, NOW);
    expect(p).toMatchObject({ state: "paused", when: "Paused", tab: "Paused", big: { value: "62" }, scene: { run: 0, pct: 0.62 } });
  });

  it("says it once when there is no percent yet", () => {
    const p = homePrinter(printer({ print: print({ gcodeState: "PREPARE", percent: null, layer: null, readyAt: null }) }), null, NOW);
    expect(p).toMatchObject({ state: "preparing", big: { value: "Preparing" }, when: null, note: null, doing: "Preparing", scene: { pct: 0, run: 0 } });
  });

  it("promises nothing when the printer doesn't answer", () => {
    const offline = homePrinter(printer({ online: false, print: print({ readyAt: null }) }), null, NOW);
    expect(offline).toMatchObject({ state: "silent", when: "Offline", left: null, note: "Last report 5 min ago", tab: "Offline", scene: { run: 0 } });
    const saved = homePrinter(printer({ source: "saved", print: print({ readyAt: null }) }), null, NOW);
    expect(saved).toMatchObject({ state: "silent", when: "No signal", tab: "No signal" });
  });

  it("shows what the AMS reports for a tray nobody knows, and leads to its slot", () => {
    const unknown = slot({ spool: null, reading: { occupied: true, type: "PETG", hex: "#8A8D8F", catalogColorName: null } as SlotView["reading"] });
    const p = homePrinter(printer({ units: [{ slots: [unknown] }] as unknown as PrinterCardView["units"] }), null, NOW);
    expect(p.filament).toMatchObject({ name: "AMS color", hexes: ["#8A8D8F"], value: "Not linked yet", href: "/printers?slot=11" });
  });

  it("doesn't make up a filament when no slot is in use", () => {
    const p = homePrinter(printer({ units: [] }), null, NOW);
    expect(p.filament).toBeNull();
    expect(p.scene).toMatchObject({ hexes: [], fill: 0 });
  });
});

describe("between prints", () => {
  const idle = printer({ print: null });

  it("shows the last print, finished", () => {
    expect(homePrinter(idle, last(), NOW)).toMatchObject({
      state: "done",
      busy: false,
      big: { value: "Done" },
      when: "3 h ago",
      note: "Took 2 h 5 min, 164 g",
      doing: "Idle",
      href: "/prints/5",
      filament: { note: "S-0031", value: "612 g left" },
      scene: { pct: 1, run: 0, hexes: ["#E94B3C", "#F2A93B"] },
    });
  });

  it("shows how far a failed one got, and leaves out grams nobody knows", () => {
    expect(homePrinter(idle, last({ outcome: "failed", lastPercent: 47, grams: null }), NOW)).toMatchObject({
      state: "failed",
      big: { value: "Failed" },
      note: "At 47%. Took 2 h 5 min",
      scene: { pct: 0.47 },
    });
    expect(homePrinter(idle, last({ outcome: "failed", lastPercent: null, grams: null, durationMs: null }), NOW).note).toBeNull();
  });

  it("doesn't call a print done whose end wasn't seen", () => {
    expect(homePrinter(idle, last({ outcome: "unknown", grams: null }), NOW)).toMatchObject({ state: "idle", big: { value: "Idle" }, note: "End not seen" });
  });

  it("without any print: idle, or waiting for the first report", () => {
    expect(homePrinter(idle, null, NOW)).toMatchObject({ state: "idle", title: "No prints yet", tab: "Idle", href: null });
    const waiting = printer({ print: null, source: "none", online: null, units: [], lastMessageAt: null });
    expect(homePrinter(waiting, null, NOW)).toMatchObject({ state: "waiting", title: "Waiting for the printer's first report", doing: "No report yet" });
  });

  it("takes a print that just ended from the history", () => {
    expect(homePrinter(printer({ print: print({ gcodeState: "FINISH" }) }), last(), NOW).state).toBe("done");
  });
});

describe("which printer Home opens with", () => {
  const at = (serial: string, o: Partial<PrinterCardView>) => homePrinter(printer({ serial, ...o }), null, NOW);
  const idle = at("idle", { print: null });
  const paused = at("paused", { print: print({ gcodeState: "PAUSE" }) });

  it("the first that prints, else one that is busy, else the first", () => {
    expect(firstChoice([idle, paused, at("runs", {})]).serial).toBe("runs");
    expect(firstChoice([idle, paused]).serial).toBe("paused");
    expect(firstChoice([idle]).serial).toBe("idle");
  });
});

it("opens from nearly empty, but never from further than the print is", () => {
  expect(openingOf({ kind: "print", hexes: [], fill: 1, pct: 0.62 })).toMatchObject({ pct: 0.02, send: 0, run: 0 });
  expect(openingOf({ kind: "print", hexes: [], fill: 1, pct: 0 }).pct).toBe(0);
});
