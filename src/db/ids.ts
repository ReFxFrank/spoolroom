/**
 * Short human spool IDs ("S-0042").
 *
 * The database stores both the integer `seq` (unique, used for ordering and for
 * allocating the next number) and the derived `code` text (unique, used for
 * lookups from scanned QR labels). A CHECK constraint on `spools` keeps the two in
 * step, using the same format as `formatSpoolCode` below.
 *
 * Pure functions only: safe to import from client components (label previews,
 * scanner resolution) as well as from server code.
 */

export const SPOOL_CODE_PREFIX = "S-";
/** Minimum digits after the prefix; larger numbers simply grow ("S-10000"). */
export const SPOOL_CODE_MIN_DIGITS = 4;

const SPOOL_CODE_PATTERN = /^S-?(\d{1,9})$/i;

/** 42 -> "S-0042". Throws on non-positive or non-integer input. */
export function formatSpoolCode(seq: number): string {
  if (!Number.isSafeInteger(seq) || seq < 1) {
    throw new RangeError(`Spool seq must be a positive integer, got ${seq}`);
  }
  return `${SPOOL_CODE_PREFIX}${String(seq).padStart(SPOOL_CODE_MIN_DIGITS, "0")}`;
}

/**
 * Parses a spool code typed or scanned by a human. Accepts "S-0042", "s-42",
 * "S0042" and surrounding whitespace. Returns the seq, or null if the input is not
 * a spool code. Does not accept URLs; strip the `/s/` path segment first.
 */
export function parseSpoolCode(input: string): number | null {
  const match = SPOOL_CODE_PATTERN.exec(input.trim());
  if (!match) return null;
  const seq = Number.parseInt(match[1], 10);
  return seq >= 1 ? seq : null;
}

/** Normalizes any accepted spool code spelling to the canonical stored form. */
export function normalizeSpoolCode(input: string): string | null {
  const seq = parseSpoolCode(input);
  return seq === null ? null : formatSpoolCode(seq);
}
