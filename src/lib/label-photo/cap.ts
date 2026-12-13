/**
 * The hard monthly spend cap: the month window, the pre-call check and the in-process lock.
 *
 * Month = calendar month in UTC: the cap resets at 00:00 UTC on the 1st (7 or 8 pm the evening
 * before in New York). Before every call, month-to-date estimated spend plus a worst-case
 * reservation for this call must stay within the cap. Calls run one at a time behind
 * labelPhotoLock, so two parallel requests can't both pass the check before either is logged.
 * (SPOOLROOM runs as one Node process; the lock is per process by design.)
 */
import "server-only";

/** [start, end) of the UTC calendar month containing `now`, in epoch ms. */
export function monthWindowUtc(now: Date): { start: number; end: number } {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  return { start: Date.UTC(y, m, 1), end: Date.UTC(y, m + 1, 1) };
}

/** "January 1": the day the cap resets, as the owner reads it. */
export function formatResetDay(resetsAt: number): string {
  return new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", timeZone: "UTC" }).format(new Date(resetsAt));
}

export function overCapMessage(resetsAt: number): string {
  return `Monthly limit reached — label reading is off until ${formatResetDay(resetsAt)}.`;
}

export interface CapCheck {
  allowed: boolean;
  spentCents: number;
  reservationCents: number;
  capCents: number;
  resetsAt: number;
}

/** Whether a call with this reservation still fits under the cap. */
export function checkCap(input: { spentCents: number; reservationCents: number; capCents: number; now: Date }): CapCheck {
  const { end } = monthWindowUtc(input.now);
  return {
    allowed: input.spentCents + input.reservationCents <= input.capCents,
    spentCents: input.spentCents,
    reservationCents: input.reservationCents,
    capCents: input.capCents,
    resetsAt: end,
  };
}

/** A FIFO async mutex: runExclusive() queues; `busy` tells a caller to refuse instead of queueing. */
export class AsyncLock {
  #tail: Promise<void> = Promise.resolve();
  #held = 0;

  /** True while a holder runs or waiters are queued. */
  get busy(): boolean {
    return this.#held > 0;
  }

  async runExclusive<T>(fn: () => Promise<T> | T): Promise<T> {
    this.#held++;
    const previous = this.#tail;
    let release!: () => void;
    this.#tail = new Promise<void>((resolve) => (release = resolve));
    try {
      await previous;
      return await fn();
    } finally {
      this.#held--;
      release();
    }
  }
}

/** The one lock every label read in this process goes through. */
export const labelPhotoLock = new AsyncLock();
