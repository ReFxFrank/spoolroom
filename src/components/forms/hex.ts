/**
 * Hex color text-field helpers for ColorInput. Pure, client-safe.
 * Stored hex values are uppercase "#RRGGBB" (see the conventions in docs/development.md).
 */

const HEX_INPUT_RE = /^#?([0-9A-F]{3}|[0-9A-F]{6})$/i;

/** "#00ae42", "00AE42", "#0a4" -> "#00AE42" / "#00AA44". Anything else (including "") -> null. */
export function normalizeHexInput(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const m = HEX_INPUT_RE.exec(raw.trim());
  if (!m) return null;
  let h = m[1].toUpperCase();
  if (h.length === 3) h = h.replace(/./g, (c) => c + c);
  return `#${h}`;
}

export type HexDraftStatus = "empty" | "valid" | "invalid";

export function hexDraftStatus(raw: string | null | undefined): HexDraftStatus {
  if (raw == null || raw.trim() === "") return "empty";
  return normalizeHexInput(raw) ? "valid" : "invalid";
}

/** What the user sees while typing: no spaces, uppercase, at most "#RRGGBB" long. */
export function uppercaseHexDraft(raw: string): string {
  return raw.replace(/\s+/g, "").toUpperCase().slice(0, 7);
}

/**
 * Value submitted with the form: normalized when valid, "" when empty, and the
 * raw draft when invalid so the server-side schema reports the error.
 */
export function hexSubmitValue(raw: string): string {
  const status = hexDraftStatus(raw);
  if (status === "empty") return "";
  return normalizeHexInput(raw) ?? raw.trim();
}
