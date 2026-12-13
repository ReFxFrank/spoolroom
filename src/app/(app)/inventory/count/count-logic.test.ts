import { describe, expect, it } from "vitest";
import {
  addedMessage,
  canUndo,
  codeRange,
  COUNT_UNDO_WINDOW_MS,
  countStatus,
  UNDO_CLOCK_SKEW_MS,
  mergeRecentProductIds,
  parseStoredEntries,
  SESSION_MAX_AGE_MS,
  sessionSpoolCount,
  shortProductLabel,
  type CountEntry,
} from "./count-logic";

const entry = (over: Partial<CountEntry> = {}): CountEntry => ({
  key: "1",
  spoolIds: [1],
  codes: ["S-0001"],
  productId: 5,
  shortLabel: "PLA Basic Jade White",
  brandName: "Bambu Lab",
  colorName: "Jade White",
  storeHex: "#FFFFFF",
  colorHexes: [],
  fill: "full",
  status: "sealed",
  locationLabel: null,
  createdAt: 1_000_000,
  ...over,
});

describe("starting inventory helpers", () => {
  it("derives the status from fill and slot", () => {
    expect(countStatus("full", false)).toBe("sealed");
    expect(countStatus("three_quarters", false)).toBe("open");
    expect(countStatus("quarter", false)).toBe("open");
    expect(countStatus("full", true)).toBe("loaded");
    expect(countStatus("half", true)).toBe("loaded");
  });

  it("labels products by line or material plus color (third-party has no line)", () => {
    expect(shortProductLabel({ line: "PLA Basic", material: "PLA", colorName: "Jade White" })).toBe("PLA Basic Jade White");
    expect(shortProductLabel({ line: null, material: "PETG", colorName: "Teal" })).toBe("PETG Teal");
    expect(shortProductLabel({ line: "  ", material: "PLA", colorName: "Teal" })).toBe("PLA Teal");
  });

  it("writes the toast text", () => {
    expect(addedMessage(entry())).toBe("Added S-0001 · PLA Basic Jade White");
    expect(addedMessage(entry({ codes: ["S-0007", "S-0008", "S-0009"] }))).toBe(
      "Added 3 spools S-0007–S-0009 · PLA Basic Jade White",
    );
    expect(codeRange([])).toBe("");
  });

  it("merges recent products, session first, without repeats", () => {
    expect(mergeRecentProductIds([3, 1, 3], [1, 2, 4, 5, 6, 7, 8], 6)).toEqual([3, 1, 2, 4, 5, 6]);
    expect(mergeRecentProductIds([], [])).toEqual([]);
  });

  it("offers undo only inside the window", () => {
    const e = entry({ createdAt: 10_000 });
    expect(canUndo(e, 10_000)).toBe(true);
    expect(canUndo(e, 10_000 + COUNT_UNDO_WINDOW_MS - 1)).toBe(true);
    expect(canUndo(e, 10_000 + COUNT_UNDO_WINDOW_MS)).toBe(false);
    expect(canUndo(null, 10_000)).toBe(false);
  });

  it("offers undo right after an add even when the client clock is behind the server's", () => {
    const e = entry({ createdAt: 100_000 });
    // The page's "now" can predate the server stamp (last tick, or a slow clock).
    expect(canUndo(e, 100_000 - 25_000)).toBe(true);
    expect(canUndo(e, 100_000 - UNDO_CLOCK_SKEW_MS + 1)).toBe(true);
    expect(canUndo(e, 100_000 - UNDO_CLOCK_SKEW_MS)).toBe(false);
  });

  it("counts spools across entries", () => {
    expect(sessionSpoolCount([entry(), entry({ spoolIds: [2, 3, 4] })])).toBe(4);
  });

  it("reads the stored session list defensively", () => {
    const now = 2_000_000;
    const good = entry({ createdAt: now - 1000 });
    const old = entry({ key: "2", createdAt: now - SESSION_MAX_AGE_MS - 1 });
    expect(parseStoredEntries(JSON.stringify([good, old, { key: 3 }, null]), now)).toEqual([good]);
    expect(parseStoredEntries("not json", now)).toEqual([]);
    expect(parseStoredEntries('{"a":1}', now)).toEqual([]);
    expect(parseStoredEntries(null, now)).toEqual([]);
  });
});
