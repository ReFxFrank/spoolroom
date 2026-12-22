import { describe, expect, it } from "vitest";
import type { PrinterCardView } from "@/lib/printer-sync/view";
import { homeNeeds, listed, type LowStaple, type NeedsInput } from "./needs";

const none: NeedsInput = { printers: [], questions: 0, drift: 0, nozzles: [], lowStaples: [], upkeep: [], reorder: [], dried: [], toDry: [] };

const warning = { spoolCode: "S-0066", slotLabel: "AMS 1 slot 2", slotKey: "0:1", neededG: 47, leftG: 40, backup: null, atPercent: 90, text: "S-0066 may run out around 90 %" };
const slot = (tray: number, o: object = {}) => ({ key: `0:${tray}`, shortLabel: `Slot ${tray + 1}`, locationId: 20 + tray, spool: null, drift: null, ...o });
const printer = (o: object = {}) =>
  ({ serial: "B", name: "Basement P2S", print: { runoutWarnings: [warning] }, units: [{ slots: [slot(0), slot(1), slot(2), slot(3)] }], ...o }) as unknown as PrinterCardView;

const low = (o: Partial<LowStaple> = {}): LowStaple => ({ label: "PLA Matte Charcoal", productId: 3, sealed: 1, remainingG: 1640.7, ordered: 0, daysLeft: null, onSale: false, ...o });
const task = (id: number, state: "due_soon" | "overdue") => ({ id, title: `Job ${id}`, targetName: "P1S", usedHours: 62.6, intervalHours: 50, state });

describe("homeNeeds", () => {
  it("is empty when nothing waits", () => expect(homeNeeds(none)).toEqual([]));

  it("puts the most urgent first", () => {
    const keys = homeNeeds({
      printers: [printer()],
      questions: 1,
      drift: 2,
      nozzles: [{ printerId: 1, printerName: "P1S", reported: "0.4 mm hardened steel", installedTitle: null }],
      lowStaples: [low()],
      upkeep: [task(1, "due_soon"), task(2, "overdue")],
      reorder: [{ specKey: "h", title: "0.4 mm hotend", inStock: [], minInStock: 1 }],
      dried: [{ key: "d", spools: [{ code: "S-0044", colorName: "Lake Blue" }] }],
      toDry: [{ spool: { code: "S-0012", colorName: "Dark Green" }, flag: { days: 34, from: "opened" } }],
    }).map((n) => n.key);
    expect(keys).toEqual(["runout:B:0:1", "questions", "nozzle:1", "drift", "staples", "upkeep:2", "upkeep:1", "reorder:h", "dried:d", "dry"]);
  });

  it("a spool that may run out: where, how much, and the way to its slot", () => {
    const [n] = homeNeeds({ ...none, printers: [printer()] });
    expect(n).toMatchObject({
      title: "S-0066 may run out around 90 %",
      sub: "Basement P2S, slot 2. Needs about 47 g, about 40 g left",
      hot: true,
      action: { label: "Swap", href: "/printers?slot=21" },
    });
    const backup = { ...warning, backup: { code: "S-0070", slotLabel: "AMS 1 slot 3" } };
    expect(homeNeeds({ ...none, printers: [printer({ print: { runoutWarnings: [backup] } })] })[0].sub).toMatch(/S-0070 may take over$/);
  });

  it("names the AMS when the printer has several", () => {
    const p = printer({ units: [{ slots: [slot(0), slot(1)] }, { slots: [slot(4), slot(5)] }] });
    expect(homeNeeds({ ...none, printers: [p] })[0].sub).toMatch(/^Basement P2S, AMS 1 slot 2\./);
  });

  it("counts questions", () => {
    expect(homeNeeds({ ...none, questions: 1 })[0].title).toBe("1 question about your printers");
    expect(homeNeeds({ ...none, questions: 3 })[0].title).toBe("3 questions about your printers");
  });

  it("one spool that doesn't match the AMS by name, several by code", () => {
    const off = (tray: number) => slot(tray, { spool: { code: `S-${tray}`, colorName: "Jade", remainingG: 500 }, drift: { drifting: true, amsG: 300, driftG: 200 } });
    const quiet = { print: null };
    expect(homeNeeds({ ...none, drift: 1, printers: [printer({ ...quiet, units: [{ slots: [slot(0), off(1)] }] })] })).toMatchObject([
      { title: "S-1 doesn't match the AMS", sub: "Jade, 500 g here, 300 g in the AMS", action: { label: "Check", href: "/printers?slot=21" } },
    ]);
    expect(homeNeeds({ ...none, drift: 3, printers: [printer({ ...quiet, units: [{ slots: [off(0), off(1), off(2)] }] })] })).toMatchObject([
      { title: "3 spools don't match the AMS", sub: "S-0, S-1 and 1 more", action: { href: "/printers" } },
    ]);
  });

  it("one low staple by name, several in one row, each product once in the link", () => {
    expect(homeNeeds({ ...none, lowStaples: [low({ ordered: 2, onSale: true })] })).toMatchObject([
      { title: "PLA Matte Charcoal is low", sub: "1 sealed, 1,640 g on hand. 2 on order. On sale", action: { label: "Reorder", href: "/reorder?product=3" } },
    ]);
    const several = [low(), low({ label: "PLA Matte Charcoal, any brand" }), low({ label: "PETG White", productId: null }), low({ label: "ABS Red", productId: 9 })];
    expect(homeNeeds({ ...none, lowStaples: several })[0]).toMatchObject({ title: "4 staples are low", action: { href: "/reorder?product=3,9" } });
  });

  it("only what is overdue is hot, and a job with time left is not there", () => {
    const rows = homeNeeds({ ...none, upkeep: [task(1, "due_soon"), task(2, "overdue"), { ...task(3, "overdue"), state: "ok" }] });
    expect(rows.map((n) => [n.title, n.hot])).toEqual([["Job 2", true], ["Job 1", false]]);
    expect(rows[0].sub).toBe("Overdue. P1S, 62.6 h of 50 h");
  });

  it("one spool to dry by name, several as a number", () => {
    const wet = (code: string, colorName: string) => ({ spool: { code, colorName }, flag: { days: 34, from: "opened" as const } });
    expect(homeNeeds({ ...none, toDry: [wet("S-0012", "Dark Green")] })[0]).toMatchObject({ title: "Dry S-0012 Dark Green", sub: "Open 34 days, not dried" });
    expect(homeNeeds({ ...none, toDry: [wet("S-1", "Red"), wet("S-2", "Blue")] })[0]).toMatchObject({ title: "2 open spools need drying", sub: "Red and Blue" });
  });
});

it("listed", () => {
  expect(listed([])).toBe("");
  expect(listed(["a"])).toBe("a");
  expect(listed(["a", "b"])).toBe("a and b");
  expect(listed(["a", "b", "c", "d"])).toBe("a, b and 2 more");
});
