import { describe, expect, it } from "vitest";
import type { PrintCardView, PrinterCardView, PrintJobView } from "@/lib/printer-sync/view";
import { newestEnded, printerHead, printUnderWay, type EndedPrint } from "./printer-head";

const NOW = new Date(2026, 11, 22, 12, 0).getTime();
const HOUR = 3_600_000;

const print = (x: Partial<PrintCardView> = {}): PrintCardView => ({
  gcodeState: "RUNNING",
  percent: 41.4,
  layer: 90,
  totalLayers: 210,
  remainingMin: 95,
  readyAt: NOW + 95 * 60_000,
  jobId: 7,
  name: "Bracket",
  nameEnglish: null,
  active: true,
  runout: [],
  runoutWarnings: [],
  ...x,
});

const printer = (x: Partial<PrinterCardView> = {}): PrinterCardView => ({
  serial: "A",
  name: "P1S",
  productName: "P1S",
  online: true,
  linkedPrinter: { id: 1, name: "P1S" },
  bound: true,
  source: "live",
  hasFullFrame: true,
  hasAmsData: true,
  lastMessageAt: NOW - 1000,
  lastFullAt: NOW,
  savedAt: null,
  units: [],
  print: null,
  setupPromptId: null,
  ...x,
});

const ended = (x: Partial<EndedPrint> = {}): EndedPrint => ({ jobId: 3, name: "Lid", nameEnglish: null, result: "FINISH", startedAt: NOW - 5 * HOUR, endedAt: NOW - 3 * HOUR, lastPercent: 100, ...x });

describe("printerHead", () => {
  it("leads with the percent while something prints", () => {
    const h = printerHead(printer({ print: print() }), null, NOW);
    expect(h).toMatchObject({ word: "Printing", big: { value: "41", unit: "%" }, percent: 41, title: "Bracket", href: "/prints/7", note: "Layer 90 of 210", stale: false });
    expect(h.when).toMatch(/^Ready 1:35/);
    expect(h.left).toBe("1 h 35 min left");
  });

  it("says Paused where the ready time stood, once", () => {
    expect(printerHead(printer({ print: print({ gcodeState: "PAUSE" }) }), null, NOW)).toMatchObject({ word: null, when: "Paused", percent: 41 });
  });

  it("has no percent and no time while it prepares", () => {
    expect(printerHead(printer({ print: print({ gcodeState: "PREPARE", percent: 0 }) }), null, NOW)).toMatchObject({ word: null, big: { value: "Preparing" }, percent: null, left: null, note: null });
  });

  it("promises nothing for a printer that doesn't answer", () => {
    const h = printerHead(printer({ online: false, source: "saved", lastMessageAt: NOW - 2 * HOUR, print: print() }), null, NOW);
    expect(h).toMatchObject({ stale: true, percent: 41, when: "Offline", left: null, note: "Last report 2 h ago" });
    expect(printerHead(printer({ source: "saved", print: print() }), null, NOW).when).toBe("No signal");
  });

  it("names the last print and how it went at rest", () => {
    expect(printerHead(printer(), ended(), NOW)).toMatchObject({ big: { value: "Idle" }, percent: null, title: "Lid", href: "/prints/3", when: "Finished 3 h ago" });
    expect(printerHead(printer({ print: print({ gcodeState: "FAILED", active: false, name: "Lid" }) }), ended({ result: "FAILED", lastPercent: 63 }), NOW)).toMatchObject({
      big: { value: "Failed" },
      when: "Failed or cancelled at 63%, 3 h ago",
    });
  });

  it("doesn't take another print on record for the one the printer names", () => {
    expect(printerHead(printer({ print: print({ gcodeState: "FINISH", active: false, name: "Bracket" }) }), ended(), NOW)).toMatchObject({ big: { value: "Done" }, title: "Bracket", href: null, when: "Finished" });
  });

  it("waits for a first report", () => {
    expect(printerHead(printer({ source: "none", online: null }), null, NOW)).toMatchObject({ big: { value: "Waiting" }, title: null, when: null });
  });
});

it("knows a print under way", () => {
  expect(printUnderWay(printer())).toBe(false);
  expect(printUnderWay(printer({ print: print() }))).toBe(true);
  expect(printUnderWay(printer({ print: print({ gcodeState: "FINISH" }) }))).toBe(false);
});

it("finds each printer's newest ended print", () => {
  const job = (jobId: number, serial: string, startedAt: number, endedAt: number | null) => ({ ...ended({ jobId, startedAt, endedAt }), serial }) as PrintJobView;
  const newest = newestEnded([job(1, "A", 1, 10), job(2, "A", 20, null), job(3, "B", 1, 5)]);
  expect([...newest].map(([serial, j]) => [serial, j.jobId])).toEqual([
    ["A", 2],
    ["B", 3],
  ]);
});
