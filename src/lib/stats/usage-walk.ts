/**
 * The one counting rule for "grams used" (pure, client-safe): Stats (src/lib/stats/service.ts) and
 * the runs-out forecast (src/lib/forecast/**) both walk usage events through this, so they can't
 * drift (docs/how-it-works.md "Phase 6: stats", "Runs-out forecast").
 *
 * Events are walked per spool in time order:
 * - a drop in remaining is use at the time it happened, whatever wrote it;
 * - a rise is a correction, never use: it takes grams back from that spool's most recent earlier use
 *   first (last in, first out), and anything left over is dropped;
 * - "initial" events set the starting weight and are never use;
 * - each event records only its own change (grams_delta; derived from consecutive remaining_g when
 *   missing), so a booking and a later weigh-in are never counted twice.
 */

/** One usage event as the walk needs it. */
export interface UsageWalkEvent {
  spoolId: number;
  productId: number;
  kind: string;
  occurredAt: Date;
  gramsDelta: number | null;
  remainingG: number | null;
}

/** One spool's use at one moment, after corrections (grams > 0). */
export interface UseAt {
  spoolId: number;
  productId: number;
  /** Epoch ms of the event that recorded the use. */
  at: number;
  grams: number;
}

/**
 * Grams used per spool and event over the given history. `events` must be ordered by spool, then
 * occurredAt, then id (the order the SQL in the callers asks for).
 */
export function walkUsage(events: readonly UsageWalkEvent[]): UseAt[] {
  const out: UseAt[] = [];
  let spoolId = -1;
  let stack: UseAt[] = [];
  let prevRemaining: number | null = null;
  const flush = () => {
    for (const e of stack) if (e.grams > 1e-9) out.push(e);
    stack = [];
  };
  for (const e of events) {
    if (e.spoolId !== spoolId) {
      flush();
      spoolId = e.spoolId;
      prevRemaining = null;
    }
    if (e.kind === "initial") {
      prevRemaining = e.remainingG ?? prevRemaining;
      continue;
    }
    const delta = e.gramsDelta ?? (e.remainingG !== null && prevRemaining !== null ? e.remainingG - prevRemaining : null);
    prevRemaining = e.remainingG ?? (prevRemaining !== null && delta !== null ? prevRemaining + delta : null);
    if (delta === null || delta === 0) continue;
    if (delta < 0) {
      stack.push({ spoolId: e.spoolId, productId: e.productId, at: e.occurredAt.getTime(), grams: -delta });
      continue;
    }
    // A correction upward: take the grams back from the most recent use, then older ones.
    let credit = delta;
    while (credit > 0 && stack.length) {
      const top = stack[stack.length - 1];
      const take = Math.min(top.grams, credit);
      top.grams -= take;
      credit -= take;
      if (top.grams <= 1e-9) stack.pop();
    }
  }
  flush();
  return out;
}
