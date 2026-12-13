// Which slots a print uses (pure): the AMS follow holds exactly these back, and the booking decides
// from when an anchor already includes a slot's share.
import { describe, expect, it } from "vitest";
import type { PrintSnapshotSlot, PrintTimelineEntry } from "@/db/schema/printer-sync";
import { firstActiveAt, jobSlots, markSlotsActive, markSlotsMapped, shareAnchorSince } from "../print-slots";

const START = 1_800_000_000_000;

function snap(tray: number, spoolId: number | null = null, unit = 0): PrintSnapshotSlot {
  return { unit, tray, flat: unit * 4 + tray, locationId: null, spoolId, trayUuid: null, filamentId: null, type: "PLA", color: null };
}

const entry = (at: number, unit: number | null, tray: number | null): PrintTimelineEntry => ({ at, percent: null, unit, tray });

describe("print slots", () => {
  const loaded = [snap(0, 1), snap(1, 2), snap(2, 3), snap(3, 4)];

  it("a job with no active tray and no mapping has no tray information (the AMS follow then holds the whole printer)", () => {
    expect(jobSlots({ snapshot: loaded, timeline: [] })).toEqual([]);
    expect(jobSlots({ snapshot: loaded, timeline: [entry(START, null, null)] })).toEqual([]);
  });

  it("the slots loaded at the start are not 'used'; active trays, marks and the slicer mapping are", () => {
    const marked = markSlotsActive(loaded, [{ unit: 0, tray: 0 }], START);
    expect(jobSlots({ snapshot: marked, timeline: [] })).toEqual([{ unit: 0, tray: 0 }]);
    const mapped = markSlotsMapped(marked, [{ unit: 0, tray: 0 }, null, { unit: 0, tray: 2 }]);
    expect(jobSlots({ snapshot: mapped, timeline: [entry(START + 5, 0, 3)] })).toEqual([
      { unit: 0, tray: 0 },
      { unit: 0, tray: 2 },
      { unit: 0, tray: 3 },
    ]);
  });

  it("marking keeps a slot's first time and adds the external holder (or any unlisted slot) without a spool", () => {
    let s = markSlotsActive(loaded, [{ unit: 0, tray: 2 }], START + 10);
    s = markSlotsActive(s, [{ unit: 0, tray: 2 }, { unit: 254, tray: 0 }], START + 20);
    expect(s.find((x) => x.tray === 2 && x.unit === 0)).toMatchObject({ spoolId: 3, activeFrom: START + 10 });
    expect(s.find((x) => x.unit === 254)).toMatchObject({ unit: 254, tray: 0, flat: 254, spoolId: null, activeFrom: START + 20 });
    expect(loaded.some((x) => "activeFrom" in x)).toBe(false); // the input is not changed
  });

  it("first active time: the mark, else the timeline (jobs recorded before marks existed)", () => {
    const marked = markSlotsActive(loaded, [{ unit: 0, tray: 2 }], START + 10);
    expect(firstActiveAt({ snapshot: marked, timeline: [] }, { unit: 0, tray: 2 })).toBe(START + 10);
    expect(firstActiveAt({ snapshot: loaded, timeline: [entry(START + 7, 0, 2), entry(START + 9, 0, 2)] }, { unit: 0, tray: 2 })).toBe(START + 7);
    expect(firstActiveAt({ snapshot: loaded, timeline: [] }, { unit: 0, tray: 1 })).toBeNull();
  });

  it("an anchor counts from the slot's first time as active for a print seen from its start; from the start otherwise", () => {
    const snapshot = markSlotsMapped(markSlotsActive(loaded, [{ unit: 0, tray: 0 }], START), [{ unit: 0, tray: 1 }]);
    const timeline = [entry(START, 0, 0), entry(START + 500, 0, 2)];
    const seen = { snapshot, timeline, startedAt: START, observedFromStart: true };
    expect(shareAnchorSince(seen, { unit: 0, tray: 0 })).toBe(START);
    expect(shareAnchorSince(seen, { unit: 0, tray: 2 })).toBe(START + 500); // joined mid-way
    expect(shareAnchorSince(seen, { unit: 0, tray: 1 })).toBe(START); // mapped: held from the start
    expect(shareAnchorSince(seen, { unit: 0, tray: 3 })).toBe(START); // never seen active
    // SPOOLROOM joined the print mid-way: a slot may have been used before it was listening.
    expect(shareAnchorSince({ ...seen, observedFromStart: false }, { unit: 0, tray: 2 })).toBe(START);
  });
});
