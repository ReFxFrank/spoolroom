// Pure helpers for the spool label route (/s/S-0042). Client-safe; no DB.
import { normalizeSpoolCode } from "@/db/ids";

/** Query flag the detail page reads to put the label quick actions (weigh-in, move, mark empty) first. */
export const FROM_LABEL_PARAM = "from";
export const FROM_LABEL_VALUE = "label";

/**
 * Canonical spool code from the /s/ route segment: case-insensitive, with or without the dash or
 * leading zeros ("s-42", "S0042", "S%2D0042" all give "S-0042"). Null for anything else, including
 * a malformed percent escape.
 */
export function labelSegmentToCode(segment: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    return null;
  }
  return normalizeSpoolCode(decoded);
}

/** Where a scanned label lands: the spool's detail page with ?from=label. */
export function labelRedirectPath(code: string): string {
  return `/inventory/${encodeURIComponent(code)}?${FROM_LABEL_PARAM}=${FROM_LABEL_VALUE}`;
}
