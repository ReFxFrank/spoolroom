/**
 * Which print names get translated, and the lookup helpers the screens use. Pure (no I/O, no
 * server-only), so client code and tests can use it.
 *
 * Rule: every name with a word in it is asked about once, whatever its script (the owner, 2026-12-22:
 * French names should be translated too). A name with a letter outside the Latin script (Han, kana,
 * Hangul, Cyrillic, Greek, Arabic, Thai, ...) is certainly not English; for a Latin one ("Boule de
 * noël") nothing here guesses the language, the model says whether it is already English, and such a
 * name is stored as its own translation, so it is never asked again and never shown twice.
 * Digits, punctuation, symbols, emoji and one- or two-letter bits ("M3 x 20mm") are no words.
 */

/** Longest name that is translated or looked up (longer names are cut here, the same way everywhere). */
export const MAX_NAME_LENGTH = 200;
/** Longest English title kept. */
export const MAX_ENGLISH_LENGTH = 80;

const NON_LATIN_LETTER = /(?!\p{Script=Latin})\p{L}/u;
/** Three letters in a row: the shortest thing worth asking about in a Latin-script name. */
const LATIN_WORD = /(?:\p{Script=Latin}\p{M}*){3}/u;

/** The name as stored and looked up: whitespace collapsed, trimmed, cut to MAX_NAME_LENGTH. */
export function normalizeName(name: string | null | undefined): string {
  return (name ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_NAME_LENGTH).trim();
}

/** True when the name has a letter outside the Latin script: it can't be English already. */
export function hasOtherScript(name: string | null | undefined): boolean {
  return NON_LATIN_LETTER.test(normalizeName(name));
}

/** True when the name is worth asking about: a letter in another script, or a word in Latin letters. */
export function needsTranslation(name: string | null | undefined): boolean {
  const n = normalizeName(name);
  return NON_LATIN_LETTER.test(n) || LATIN_WORD.test(n);
}

/** Letters and digits only, lower case: "Cable_clip" and "Cable Clip" say the same thing. */
function folded(s: string): string {
  return s.toLocaleLowerCase("en-US").replace(/[^\p{L}\p{M}\p{N}]+/gu, "");
}

/** normalized source name -> English title (only translated names). */
export type EnglishMap = ReadonlyMap<string, string>;

export const NO_ENGLISH: EnglishMap = new Map();

/**
 * The English title to show next to a name, or null: not needed, not translated yet, or the
 * translation says the same thing as the name (which is how an already English name is stored).
 */
export function englishFor(map: EnglishMap, name: string | null | undefined): string | null {
  if (!needsTranslation(name)) return null;
  const english = map.get(normalizeName(name));
  if (!english) return null;
  if (folded(english) === folded(normalizeName(name))) return null;
  return english;
}

/** Cleans what the model answered into a title: one line, no wrapping quotes, at most 80 characters. */
export function cleanEnglishTitle(raw: string | null | undefined): string | null {
  let t = (raw ?? "").replace(/\s+/g, " ").trim();
  t = t.replace(/^["'`“”‘’«»]+|["'`“”‘’«»]+$/g, "").trim();
  if (!t) return null;
  if (t.length > MAX_ENGLISH_LENGTH) t = t.slice(0, MAX_ENGLISH_LENGTH).replace(/\s+\S*$/, "").trim() || t.slice(0, MAX_ENGLISH_LENGTH);
  return t;
}
