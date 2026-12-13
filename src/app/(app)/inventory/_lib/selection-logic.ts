/**
 * Inventory multi-select and bulk move helpers. Pure (client-safe, unit tested).
 *
 * The selection is a set of spool ids plus an anchor (the last row clicked without Shift) for
 * Shift-click ranges. The list on /inventory is not paginated, so the spools in view are every
 * spool matching the filters: "select all" in the header and "Select all N matching" pick the same
 * ids, the full filtered result the server rendered.
 *
 * When the view changes (filter, search, sort, grouping), ids that are no longer in it are
 * deselected, and the number dropped is kept so the bar can say so. Nothing hidden is ever moved.
 */
import type { SpoolStatus } from "@/db/schema/inventory";

export interface SelectionState {
  /** Selected spool ids, in the order they were selected. */
  selected: readonly number[];
  /** Last row toggled without Shift: one end of a Shift-click range. */
  anchor: number | null;
  /** How many selected spools the last view change dropped (they are no longer shown). */
  hiddenCleared: number;
}

export const EMPTY_SELECTION: SelectionState = { selected: [], anchor: null, hiddenCleared: 0 };

export type SelectionAction =
  /** One row's checkbox. With `range`, every row between the anchor and this one gets `checked`. */
  | { type: "toggle"; id: number; checked: boolean; range?: boolean; orderedIds: readonly number[] }
  /** Header, group or "select all matching": these ids all become `checked`. */
  | { type: "set"; ids: readonly number[]; checked: boolean }
  | { type: "clear" }
  /** The view now shows exactly these ids: drop the rest. */
  | { type: "view"; visibleIds: readonly number[] };

/** Adds or removes ids, keeping the existing order and appending new ones. */
export function setMany(selected: readonly number[], ids: readonly number[], checked: boolean): number[] {
  if (checked) {
    const have = new Set(selected);
    const out = [...selected];
    for (const id of ids) {
      if (!have.has(id)) {
        have.add(id);
        out.push(id);
      }
    }
    return out;
  }
  const drop = new Set(ids);
  return selected.filter((id) => !drop.has(id));
}

/**
 * Ids from `anchor` to `target` inclusive, in view order. Without a usable anchor (none yet, or
 * no longer shown) the range is just the target.
 */
export function rangeIds(orderedIds: readonly number[], anchor: number | null, target: number): number[] {
  const to = orderedIds.indexOf(target);
  if (to === -1) return [];
  const from = anchor === null ? -1 : orderedIds.indexOf(anchor);
  if (from === -1) return [target];
  const [lo, hi] = from <= to ? [from, to] : [to, from];
  return orderedIds.slice(lo, hi + 1);
}

/** Header / group checkbox state for a set of ids. An empty set reads as "none". */
export function checkState(selected: readonly number[], ids: readonly number[]): "none" | "some" | "all" {
  if (ids.length === 0) return "none";
  const have = new Set(selected);
  let n = 0;
  for (const id of ids) if (have.has(id)) n += 1;
  return n === 0 ? "none" : n === ids.length ? "all" : "some";
}

/** What clicking a header or group checkbox does: select all of `ids` unless all are selected. */
export function toggleAll(selected: readonly number[], ids: readonly number[]): number[] {
  return setMany(selected, ids, checkState(selected, ids) !== "all");
}

export function selectionReducer(state: SelectionState, action: SelectionAction): SelectionState {
  switch (action.type) {
    case "toggle": {
      const ids = action.range ? rangeIds(action.orderedIds, state.anchor, action.id) : [action.id];
      if (ids.length === 0) return state;
      return {
        selected: setMany(state.selected, ids, action.checked),
        // A range keeps its anchor, so Shift-clicking again re-extends from the same row.
        anchor: action.range && state.anchor !== null && action.orderedIds.includes(state.anchor) ? state.anchor : action.id,
        hiddenCleared: 0,
      };
    }
    case "set":
      return { selected: setMany(state.selected, action.ids, action.checked), anchor: state.anchor, hiddenCleared: 0 };
    case "clear":
      return EMPTY_SELECTION;
    case "view": {
      const visible = new Set(action.visibleIds);
      const kept = state.selected.filter((id) => visible.has(id));
      const dropped = state.selected.length - kept.length;
      if (dropped === 0 && (state.anchor === null || visible.has(state.anchor))) return state;
      return {
        selected: kept,
        anchor: state.anchor !== null && visible.has(state.anchor) ? state.anchor : null,
        hiddenCleared: dropped > 0 ? dropped : state.hiddenCleared,
      };
    }
  }
}

// ---------------------------------------------------------------------------
// Bulk move preview
// ---------------------------------------------------------------------------

/** Above this many spools, "Move to…" asks once more before moving. */
export const BULK_CONFIRM_THRESHOLD = 20;

export interface MovableSpool {
  id: number;
  code: string;
  status: SpoolStatus;
  locationId: number | null;
}

export interface BulkMovePreview {
  /** Spools that will actually move (not already there). */
  toMove: number;
  /** Already in the target: left alone. */
  alreadyThere: number;
  /** Loaded spools that leave their printer slot and become open. */
  loaded: number;
  /** Archived spools: they stay archived, only the location changes. */
  archived: number;
  /** True when the confirm step is needed: over the threshold, or any loaded or archived spool moves. */
  needsConfirm: boolean;
}

/**
 * What a bulk move to `targetId` (null = no location) will do, with moveSpools' skip rule
 * ("already there"). Printer slots aren't offered for more than one spool, so the slot rules
 * don't need a preview.
 */
export function bulkMovePreview(spools: readonly MovableSpool[], targetId: number | null): BulkMovePreview {
  let toMove = 0;
  let loaded = 0;
  let archived = 0;
  for (const s of spools) {
    if (s.locationId === targetId) continue;
    toMove += 1;
    if (s.status === "loaded") loaded += 1;
    if (s.status === "archived") archived += 1;
  }
  return {
    toMove,
    alreadyThere: spools.length - toMove,
    loaded,
    archived,
    needsConfirm: toMove > BULK_CONFIRM_THRESHOLD || loaded > 0 || archived > 0,
  };
}

/** "1 spool" / "23 spools". */
export function spoolCount(n: number): string {
  return `${n} ${n === 1 ? "spool" : "spools"}`;
}

/**
 * Toast text after a bulk move: "Moved 23 spools to Storage Room", "Cleared the location of 3
 * spools", plus how many stayed put. With nothing moved: why (the first skip's own message
 * unless every spool was already there).
 */
export function bulkMoveMessage(r: {
  moved: number;
  skipped: number;
  locationName: string | null;
  allAlreadyThere: boolean;
  firstSkipMessage?: string;
}): string {
  if (r.moved === 0) {
    if (r.allAlreadyThere || !r.firstSkipMessage) {
      return r.locationName ? `Nothing to move: already in ${r.locationName}` : "Nothing to move: no location already";
    }
    return `Nothing moved. ${r.firstSkipMessage}`;
  }
  const head = r.locationName
    ? `Moved ${spoolCount(r.moved)} to ${r.locationName}`
    : `Cleared the location of ${spoolCount(r.moved)}`;
  return r.skipped === 0 ? head : `${head}. ${r.skipped} stayed put.`;
}

/** Toast text after Undo: "Moved 23 spools back", plus how many stayed. */
export function bulkUndoMessage(movedBack: number, skipped: number): string {
  if (movedBack === 0) return skipped === 1 ? "Couldn't undo: that spool has changed since." : "Couldn't undo: those spools have changed since.";
  const head = `Moved ${spoolCount(movedBack)} back`;
  return skipped === 0 ? head : `${head}. ${skipped} stayed where ${skipped === 1 ? "it was" : "they were"}.`;
}
