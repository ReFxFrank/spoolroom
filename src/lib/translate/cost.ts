/**
 * Name translation: model, limits and the pre-call reservation. Pure (no I/O). Prices live in
 * src/lib/label-photo/cost.ts (one table for everything that spends through the shared log).
 */
import { TRANSLATE_MODEL, usageCostCents } from "@/lib/label-photo/cost";

export { TRANSLATE_MODEL };
/** max_tokens per translation (thinking counts toward it; a titled name needs a few dozen). */
export const TRANSLATE_MAX_TOKENS = 1024;
/** Generous input size of one request (system prompt + a name of up to 200 characters). */
export const TRANSLATE_INPUT_TOKEN_ESTIMATE = 800;
/** Translations per rolling hour (separate from the label read limit, same spend log and cap). */
export const TRANSLATE_HOURLY_LIMIT = 120;
/** Failed tries per name before it is left alone. */
export const TRANSLATE_MAX_ATTEMPTS = 4;
/** Wait after the 1st, 2nd and 3rd failed try of a name (ms): 10 min, 1 h, 6 h. */
export const TRANSLATE_BACKOFF_MS: readonly number[] = [10 * 60_000, 60 * 60_000, 6 * 60 * 60_000];
/** How long the whole worker rests after a failure that is not about the name (rate limit, outage...). */
export const TRANSLATE_PAUSE_MS = 5 * 60_000;
/** ... and after a rejected key. */
export const TRANSLATE_AUTH_PAUSE_MS = 30 * 60_000;

/** Worst case of one translation, reserved against the monthly cap before the call (US cents). */
export function translateReservationCents(): number {
  return usageCostCents({ input_tokens: TRANSLATE_INPUT_TOKEN_ESTIMATE, output_tokens: TRANSLATE_MAX_TOKENS }, TRANSLATE_MODEL);
}

/** Wait before the next try of a name that has failed `attempts` times, or null when it is given up. */
export function backoffAfter(attempts: number): number | null {
  if (attempts >= TRANSLATE_MAX_ATTEMPTS) return null;
  return TRANSLATE_BACKOFF_MS[Math.max(0, attempts - 1)] ?? TRANSLATE_BACKOFF_MS[TRANSLATE_BACKOFF_MS.length - 1];
}
