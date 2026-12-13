import { normalizeSpoolCode } from "@/db/ids";

/** decodeURIComponent that returns null instead of throwing on a malformed escape. */
export function safeDecode(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/** Canonical spool code ("S-0042") from a route segment ("s42", "S-42", "S%2D0042"), or null. */
export function codeFromSegment(segment: string): string | null {
  const decoded = safeDecode(segment);
  return decoded === null ? null : normalizeSpoolCode(decoded);
}
