import { describe, expect, it } from "vitest";
import {
  BULK_CONFIRM_THRESHOLD,
  EMPTY_SELECTION,
  bulkMoveMessage,
  bulkMovePreview,
  bulkUndoMessage,
  checkState,
  rangeIds,
  selectionReducer,
  setMany,
  toggleAll,
  type MovableSpool,
  type SelectionState,
} from "./selection-logic";

const VIEW = [10, 11, 12, 13, 14, 15];

function toggle(state: SelectionState, id: number, checked: boolean, range = false, orderedIds = VIEW) {
  return selectionReducer(state, { type: "toggle", id, checked, range, orderedIds });
}

describe("selection", () => {
  it("toggles single rows and remembers the anchor", () => {
    let s = toggle(EMPTY_SELECTION, 12, true);
    s = toggle(s, 14, true);
    expect(s.selected).toEqual([12, 14]);
    expect(s.anchor).toBe(14);
    s = toggle(s, 12, false);
    expect(s.selected).toEqual([14]);
    expect(s.anchor).toBe(12);
  });

  it("Shift-click selects the range from the anchor, in view order, both directions", () => {
    let s = toggle(EMPTY_SELECTION, 11, true);
    s = toggle(s, 14, true, true);
    expect(s.selected).toEqual([11, 12, 13, 14]);
    expect(s.anchor).toBe(11);
    // Re-extending from the same anchor upward, then deselecting a range.
    s = toggle(s, 10, true, true);
    expect([...s.selected].sort()).toEqual([10, 11, 12, 13, 14]);
    s = toggle(s, 13, false, true); // anchor 11 .. 13 off
    expect(s.selected).toEqual([14, 10]);
  });

  it("a range without a usable anchor is just the clicked row", () => {
    expect(rangeIds(VIEW, null, 13)).toEqual([13]);
    expect(rangeIds(VIEW, 99, 13)).toEqual([13]);
    expect(rangeIds(VIEW, 15, 99)).toEqual([]);
    expect(rangeIds(VIEW, 15, 12)).toEqual([12, 13, 14, 15]);
    expect(toggle(EMPTY_SELECTION, 13, true, true).selected).toEqual([13]);
  });

  it("select all visible: header state goes none -> some (indeterminate) -> all, and back", () => {
    expect(checkState([], VIEW)).toBe("none");
    expect(checkState([12], VIEW)).toBe("some");
    expect(checkState(VIEW, VIEW)).toBe("all");
    expect(checkState([1, 2], [])).toBe("none");
    const all = toggleAll([12], VIEW);
    expect(checkState(all, VIEW)).toBe("all");
    expect(toggleAll(all, VIEW)).toEqual([]);
    // Ids outside the view stay selected when the header toggles the view.
    expect(toggleAll([99, ...VIEW], VIEW)).toEqual([99]);
  });

  it("group checkbox selects and clears one group without touching others", () => {
    let s = selectionReducer(EMPTY_SELECTION, { type: "set", ids: [10, 11], checked: true });
    s = selectionReducer(s, { type: "set", ids: [13, 14], checked: true });
    expect(checkState(s.selected, [13, 14, 15])).toBe("some");
    s = selectionReducer(s, { type: "set", ids: [10, 11], checked: false });
    expect(s.selected).toEqual([13, 14]);
  });

  it("select all matching covers the whole filtered result, keeping the order picked", () => {
    const matching = Array.from({ length: 40 }, (_, i) => i + 100);
    const s = selectionReducer({ ...EMPTY_SELECTION, selected: [120] }, { type: "set", ids: matching, checked: true });
    expect(s.selected).toHaveLength(40);
    expect(s.selected[0]).toBe(120);
    expect(setMany([1, 2], [2, 3], true)).toEqual([1, 2, 3]);
  });

  it("a view change drops selected ids that are no longer shown and counts them", () => {
    let s = toggle(EMPTY_SELECTION, 10, true);
    s = toggle(s, 13, true, true); // 10..13
    s = selectionReducer(s, { type: "view", visibleIds: [11, 13, 20] });
    expect(s.selected).toEqual([11, 13]);
    expect(s.hiddenCleared).toBe(2);
    expect(s.anchor).toBeNull();
    // Same view again: nothing changes (same object, so React skips a render).
    expect(selectionReducer(s, { type: "view", visibleIds: [11, 13, 20] })).toBe(s);
    // The next pick clears the notice.
    expect(toggle(s, 20, true, false, [11, 13, 20]).hiddenCleared).toBe(0);
    expect(selectionReducer(s, { type: "clear" })).toEqual(EMPTY_SELECTION);
  });
});

describe("bulk move preview", () => {
  const spool = (id: number, status: MovableSpool["status"], locationId: number | null): MovableSpool => ({
    id,
    code: `S-${String(id).padStart(4, "0")}`,
    status,
    locationId,
  });

  it("counts what moves, what is already there, and loaded or archived spools", () => {
    const p = bulkMovePreview([spool(1, "sealed", null), spool(2, "sealed", 7), spool(3, "loaded", 50), spool(4, "archived", null)], 7);
    expect(p).toEqual({ toMove: 3, alreadyThere: 1, loaded: 1, archived: 1, needsConfirm: true });
  });

  it("asks to confirm only above the threshold or for loaded / archived spools", () => {
    const few = Array.from({ length: BULK_CONFIRM_THRESHOLD }, (_, i) => spool(i + 1, "sealed", null));
    expect(bulkMovePreview(few, 7).needsConfirm).toBe(false);
    expect(bulkMovePreview([...few, spool(99, "open", null)], 7).needsConfirm).toBe(true);
    // Spools already there don't count toward the threshold.
    expect(bulkMovePreview([...few, spool(99, "open", 7)], 7).needsConfirm).toBe(false);
    // A loaded spool that is already in the target isn't moved, so no confirm.
    expect(bulkMovePreview([spool(1, "loaded", 7)], 7).needsConfirm).toBe(false);
    expect(bulkMovePreview([spool(1, "loaded", 7)], null)).toMatchObject({ toMove: 1, loaded: 1, needsConfirm: true });
  });

  it("writes the toast messages", () => {
    expect(bulkMoveMessage({ moved: 23, skipped: 0, locationName: "Storage Room", allAlreadyThere: false })).toBe(
      "Moved 23 spools to Storage Room",
    );
    expect(bulkMoveMessage({ moved: 1, skipped: 2, locationName: "Shelf", allAlreadyThere: false })).toBe(
      "Moved 1 spool to Shelf. 2 stayed put.",
    );
    expect(bulkMoveMessage({ moved: 3, skipped: 0, locationName: null, allAlreadyThere: false })).toBe(
      "Cleared the location of 3 spools",
    );
    expect(bulkMoveMessage({ moved: 0, skipped: 3, locationName: "Shelf", allAlreadyThere: true })).toBe(
      "Nothing to move: already in Shelf",
    );
    expect(
      bulkMoveMessage({ moved: 0, skipped: 1, locationName: "Slot 1", allAlreadyThere: false, firstSkipMessage: "S-0002 is already in Slot 1. Unload it first." }),
    ).toBe("Nothing moved. S-0002 is already in Slot 1. Unload it first.");
    expect(bulkUndoMessage(23, 0)).toBe("Moved 23 spools back");
    expect(bulkUndoMessage(21, 2)).toBe("Moved 21 spools back. 2 stayed where they were.");
    expect(bulkUndoMessage(0, 1)).toBe("Couldn't undo: that spool has changed since.");
  });
});
