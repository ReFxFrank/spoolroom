/**
 * Spool status flow. Pure (client-safe).
 *
 * Forward: ordered -> sealed -> open -> loaded -> empty -> archived.
 * Shortcuts and corrections that happen in real life:
 *   ordered -> open      opened straight out of the box
 *   sealed  -> loaded    straight into the AMS
 *   loaded  -> open      unloaded from the printer
 *   open    -> empty     ran out off the printer (or never loaded)
 *   empty   -> open      marked empty by mistake
 *   archived -> sealed | open | empty   restore (the status before archiving is not stored)
 *   any non-archived -> archived
 * Not allowed: going back to ordered, open -> sealed (a seal can't be restored), sealed -> empty.
 */
import type { RemainingSource, SpoolStatus } from "@/db/schema/inventory";

export const SPOOL_TRANSITIONS: Readonly<Record<SpoolStatus, readonly SpoolStatus[]>> = {
  ordered: ["sealed", "open", "archived"],
  sealed: ["open", "loaded", "archived"],
  open: ["loaded", "empty", "archived"],
  loaded: ["open", "empty", "archived"],
  empty: ["open", "archived"],
  archived: ["sealed", "open", "empty"],
};

export function canTransition(from: SpoolStatus, to: SpoolStatus): boolean {
  return from !== to && (SPOOL_TRANSITIONS[from]?.includes(to) ?? false);
}

/** Generic button label for moving to a status. */
export const STATUS_ACTION_LABEL: Readonly<Record<SpoolStatus, string>> = {
  ordered: "Mark ordered",
  sealed: "Mark received",
  open: "Mark opened",
  loaded: "Mark loaded",
  empty: "Mark empty",
  archived: "Archive",
};

/** Label for a specific move; corrections read differently from the forward flow. */
export function statusActionLabel(from: SpoolStatus, to: SpoolStatus): string {
  if (from === "loaded" && to === "open") return "Mark unloaded";
  if (from === "empty" && to === "open") return "Not empty after all";
  if (from === "archived") {
    return to === "sealed" ? "Restore as sealed" : to === "open" ? "Restore as open" : "Restore as empty";
  }
  return STATUS_ACTION_LABEL[to];
}

export interface SpoolDates {
  receivedAt?: Date | null;
  openedAt?: Date | null;
  emptiedAt?: Date | null;
  archivedAt?: Date | null;
}

export type TransitionPatch = Partial<{
  status: SpoolStatus;
  receivedAt: Date | null;
  openedAt: Date | null;
  emptiedAt: Date | null;
  archivedAt: Date | null;
  remainingG: number;
  remainingSource: RemainingSource;
}>;

/**
 * Column changes for a status move. Dates of the step are stamped with `now` only when not
 * already set (pass the spool's current dates as `current`; without it every relevant date is
 * stamped). Throws on an illegal move so callers can't skip canTransition by accident.
 *
 * - -> sealed: receivedAt
 * - -> open / loaded: openedAt, plus receivedAt when coming from ordered/sealed and missing
 * - -> empty: emptiedAt, remainingG 0, remainingSource "manual"
 * - empty -> open: clears emptiedAt (it was a mistake)
 * - -> archived: archivedAt; leaving archived clears archivedAt, and restoring as open clears
 *   emptiedAt, as sealed clears openedAt and emptiedAt too (changeSpoolStatus resets the grams)
 */
export function transitionPatch(
  from: SpoolStatus,
  to: SpoolStatus,
  now: Date,
  current: SpoolDates = {},
): TransitionPatch {
  if (!canTransition(from, to)) throw new RangeError(`A spool can't go from ${from} to ${to}`);
  const patch: TransitionPatch = { status: to };
  const stamp = (key: keyof SpoolDates) => {
    if (current[key] === null || current[key] === undefined) patch[key] = now;
  };

  switch (to) {
    case "sealed":
      stamp("receivedAt");
      if (from === "archived") {
        // Restored as sealed: it was never opened or emptied.
        patch.openedAt = null;
        patch.emptiedAt = null;
      }
      break;
    case "open":
    case "loaded":
      if (from === "ordered" || from === "sealed") stamp("receivedAt");
      stamp("openedAt");
      if (from === "empty" || from === "archived") patch.emptiedAt = null;
      break;
    case "empty":
      stamp("emptiedAt");
      patch.remainingG = 0;
      patch.remainingSource = "manual";
      break;
    case "archived":
      stamp("archivedAt");
      break;
    case "ordered":
      break;
  }
  if (from === "archived") patch.archivedAt = null;
  return patch;
}
