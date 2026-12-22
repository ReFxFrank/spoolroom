/** Pure helpers for pulling a Sheet down by its handle. */

/** A finger on the handle: where it went down, and how fast it moves now (px per ms, down is positive). */
export type Pull = { startY: number; lastY: number; lastAt: number; speed: number };

export function startPull(y: number, at: number): Pull {
  return { startY: y, lastY: y, lastAt: at, speed: 0 };
}

/** The next state for a move to `y`. The speed is smoothed, so one jumpy event can't close the sheet. */
export function movePull(pull: Pull, y: number, at: number): Pull {
  const dt = at - pull.lastAt;
  if (dt <= 0) return { ...pull, lastY: y };
  const now = (y - pull.lastY) / dt;
  return { startY: pull.startY, lastY: y, lastAt: at, speed: pull.speed * 0.4 + now * 0.6 };
}

/** How far the sheet follows the finger: only down, a sheet never lifts off the bottom edge. */
export function pullOffset(pull: Pull): number {
  return Math.max(0, pull.lastY - pull.startY);
}

/**
 * Letting go closes the sheet when it was pulled a third of its height (at most 180px), or flicked
 * down. A finger that rested before letting go (`at` well after the last move) is no flick.
 */
export function pullCloses(pull: Pull, sheetHeight: number, at: number): boolean {
  const offset = pullOffset(pull);
  if (offset >= Math.min(sheetHeight / 3, 180)) return true;
  return offset > 24 && pull.speed > 0.5 && at - pull.lastAt < 80;
}
