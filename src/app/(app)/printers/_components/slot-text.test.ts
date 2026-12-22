import { describe, expect, it } from "vitest";
import type { RunoutWarningView, SlotView, UnitView } from "@/lib/printer-sync/view";
import { amsSays, bayText, isTray, slotFromQuery, slotNotes, slotWords } from "./slot-text";

const spool = { id: 1, code: "S-0064", status: "loaded", colorName: "Scarlet Red", swatchHex: "#DE4343", remainingG: 410 } as SlotView["spool"];
const reading = (x: object = {}) => ({ occupied: true, settled: true, rfid: false, type: "PETG", subBrands: null, hex: "#8A8D8F", catalogColorName: null, colorCode: null, remainPct: null, remainG: null, weightG: null, observedAt: 0, ...x }) as SlotView["reading"];
const slot = (x: Partial<SlotView> = {}) =>
  ({ key: "0:1", unit: 0, tray: 1, label: "AMS 1 slot 2", shortLabel: "Slot 2", locationId: 5, spool: null, reading: null, markedEmpty: null, drift: null, promptKind: null, ...x }) as SlotView;
const unit = (slots: SlotView[], kind: UnitView["kind"] = "ams"): UnitView => ({ unit: 0, kind, label: "AMS 1", kindLabel: "AMS", humidityLevel: null, humidityPct: null, tempC: null, slots });

describe("bayText", () => {
  it("shows the spool on record with its hex and code", () => {
    expect(bayText(slot({ spool }))).toEqual({ grams: 410, name: "Scarlet Red", quiet: false, color: { name: "Scarlet Red", hex: "#DE4343" }, note: "S-0064" });
  });

  it("asks about a tray nobody has named, with what the AMS says of it", () => {
    expect(bayText(slot({ reading: reading() }))).toMatchObject({ grams: null, name: "Which spool is this?", color: { hex: "#8A8D8F" }, note: "PETG" });
    expect(bayText(slot({ reading: reading(), promptKind: "claim" })).name).toBe("Is this one of your spools?");
    expect(bayText(slot({ reading: reading({ settled: false }) }))).toMatchObject({ name: "Reading the spool…" });
  });

  it("tells marked empty, empty and not reported apart", () => {
    expect(bayText(slot({ reading: reading(), markedEmpty: { id: 2, code: "S-0042", colorName: "Ember", swatchHex: "#E2561A" } }))).toMatchObject({ name: "Marked empty", note: "S-0042" });
    expect(bayText(slot({ reading: reading({ occupied: false }) }))).toMatchObject({ name: "Empty", quiet: true, color: null });
    expect(bayText(slot())).toMatchObject({ name: "Not reported yet", quiet: true });
  });
});

it("names a slot no longer than it has to", () => {
  expect(slotWords({ label: "AMS 1 slot 2" }, true)).toBe("slot 2");
  expect(slotWords({ label: "AMS 1 slot 2" }, false)).toBe("AMS 1 slot 2");
  expect(slotWords({ label: "External spool" }, true)).toBe("the external holder");
  expect(isTray({ kind: "ams2_pro" })).toBe(true);
  expect(isTray({ kind: "ams_ht" })).toBe(false);
});

describe("slotNotes", () => {
  const warning: RunoutWarningView = { spoolCode: "S-0064", slotLabel: "AMS 1 slot 2", slotKey: "0:1", neededG: 47, leftG: 40, backup: null, atPercent: 90, text: "S-0064 may run out around 90 %" };

  it("is silent when nothing is wrong", () => {
    expect(slotNotes(unit([slot({ spool, reading: reading() }), slot({ key: "0:2" })]), [], true)).toEqual([]);
  });

  it("puts what may stop the print first and never promises the backup", () => {
    const drift = { amsG: 260, amsPercent: 26, drifting: true } as SlotView["drift"];
    const notes = slotNotes(unit([slot({ key: "0:0", spool, drift }), slot({ spool })]), [{ ...warning, backup: { code: "S-0062", slotLabel: "AMS 1 slot 3" } }], true);
    expect(notes.map((n) => [n.act, n.hot])).toEqual([
      ["swap", true],
      ["weigh", false],
    ]);
    expect(notes[0].sub).toBe("Needs about 47 g, about 40 g left (SPOOLROOM's estimate). S-0062 in slot 3 may take over.");
    expect(notes[1]).toMatchObject({ title: "S-0064 doesn't match the AMS", sub: "410 g here, 260 g in the AMS (26%)." });
  });

  it("says when a slot on record is empty and when an empty spool is still in", () => {
    expect(slotNotes(unit([slot({ spool, reading: reading({ occupied: false }) })]), [], true)[0]).toMatchObject({ act: "look", title: "The AMS reports slot 2 empty" });
    expect(slotNotes(unit([slot({ reading: reading(), markedEmpty: { id: 2, code: "S-0042", colorName: "Ember", swatchHex: null } })]), [], true)[0]).toMatchObject({ act: "put-back", title: "S-0042 is marked empty" });
  });
});

it("says what the AMS says, only of a tray with something in it", () => {
  expect(amsSays(slot({ reading: reading({ remainPct: 62, remainG: 620 }) }))).toContain("62%");
  expect(amsSays(slot({ reading: reading({ occupied: false }) }))).toBeNull();
  expect(amsSays(slot())).toBeNull();
});

it("reads the slot from the address, or nothing", () => {
  expect(slotFromQuery("42")).toBe(42);
  for (const bad of [null, undefined, "", "-1", "4.2", "abc", "12345678901"]) expect(slotFromQuery(bad)).toBeNull();
});
