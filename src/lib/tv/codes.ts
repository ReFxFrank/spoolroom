/**
 * TV pairing codes and token formats (pure, client-safe: Settings › People › TVs normalizes what
 * The owner types with the same rules the server uses). Contract: docs/tv-api.md.
 */
/**
 * 22 characters, none that read alike (no 0 O Q 1 I L 2 Z 5 S 6 G 8 B). Same string as the SQL CHECK
 * in src/db/schema/tv.ts (kept apart so this module stays free of Drizzle; a test pins them equal).
 */
export const TV_PAIR_ALPHABET = "ACDEFHJKMNPRTUVWXY3479";

export const PAIR_CODE_LENGTH = 6;

/** TV token: "sptv_" + 32 random bytes base64url (43 characters). */
export const TV_TOKEN_PREFIX = "sptv_";
/** Poll token: "sptvp_" + 32 random bytes base64url. */
export const POLL_TOKEN_PREFIX = "sptvp_";

const TV_TOKEN_RE = /^sptv_[A-Za-z0-9_-]{43}$/;
const POLL_TOKEN_RE = /^sptvp_[A-Za-z0-9_-]{43}$/;

export function isTvTokenFormat(value: unknown): value is string {
  return typeof value === "string" && TV_TOKEN_RE.test(value);
}

export function isPollTokenFormat(value: unknown): value is string {
  return typeof value === "string" && POLL_TOKEN_RE.test(value);
}

/**
 * What the owner typed, as a code: uppercase, spaces, dashes and dots dropped. Returns null unless the
 * result is exactly 6 characters from the alphabet (so "acd 479", "ACD-479" and " acd479 " all
 * work, and a mistyped 0 for O is refused instead of matching something else).
 */
export function normalizePairCode(input: unknown): string | null {
  if (typeof input !== "string" || input.length > 40) return null;
  const code = input.toUpperCase().replace(/[\s\-.·_]/g, "");
  if (code.length !== PAIR_CODE_LENGTH) return null;
  for (const ch of code) if (!TV_PAIR_ALPHABET.includes(ch)) return null;
  return code;
}

/** "ACD479" -> "ACD 479" (how the TV shows it). */
export function formatPairCode(code: string): string {
  return code.length === PAIR_CODE_LENGTH ? `${code.slice(0, 3)} ${code.slice(3)}` : code;
}
