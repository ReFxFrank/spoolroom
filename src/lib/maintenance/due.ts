/**
 * Due computation for maintenance jobs (pure, client-safe).
 *
 * Hours used since a job was last done, against its interval:
 * - overdue: used >= interval
 * - due soon: used >= 90 % of the interval
 * - ok: otherwise
 */

export const DUE_SOON_FRACTION = 0.9;

export const DUE_STATES = ["overdue", "due_soon", "ok"] as const;
export type DueState = (typeof DUE_STATES)[number];

export function dueState(usedHours: number, intervalHours: number): DueState {
  if (!(intervalHours > 0)) return "ok";
  if (usedHours >= intervalHours) return "overdue";
  if (usedHours >= intervalHours * DUE_SOON_FRACTION) return "due_soon";
  return "ok";
}

export const DUE_LABEL: Readonly<Record<DueState, string>> = {
  overdue: "Overdue",
  due_soon: "Due soon",
  ok: "OK",
};

/** Sort key: overdue first, then due soon, then by how much of the interval is used. */
export function dueRank(state: DueState, usedHours: number, intervalHours: number): number {
  const base = state === "overdue" ? 0 : state === "due_soon" ? 1 : 2;
  return base * 1000 - Math.min(999, (usedHours / Math.max(intervalHours, 1e-9)) * 100);
}

/**
 * Where counting starts: the later of the last time it was done and the baseline (creation, or
 * The owner's correction of "hours since last done"). From the last done time it starts at 0 hours;
 * from the baseline at hoursAtBaseline.
 */
export function countingFrom(task: { baselineAt: number; hoursAtBaseline: number }, lastDoneAt: number | null): { from: number; startHours: number } {
  if (lastDoneAt !== null && lastDoneAt >= task.baselineAt) return { from: lastDoneAt, startHours: 0 };
  return { from: task.baselineAt, startHours: task.hoursAtBaseline };
}
