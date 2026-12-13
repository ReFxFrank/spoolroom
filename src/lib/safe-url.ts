/**
 * External links (store, source, brand website). Pure, client-safe.
 *
 * Only http(s) URLs become clickable. Forms already require https?:// but a restored backup or a
 * future importer could store anything (javascript:, data:), so every renderer goes through this.
 */
const HTTP_URL = /^https?:\/\/[^\s]+$/i;

/** True for an absolute http(s) URL without whitespace. */
export function isHttpUrl(value: string | null | undefined): value is string {
  if (typeof value !== "string" || !HTTP_URL.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/** The URL when it is safe to use as an external href, else null (render it as plain text). */
export function safeExternalHref(value: string | null | undefined): string | null {
  return isHttpUrl(value) ? value : null;
}
