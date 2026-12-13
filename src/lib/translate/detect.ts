/**
 * Which print names get translated, and the lookup helpers the screens use. Pure (no I/O, no
 * server-only), so client code and tests can use it.
 *
 * Rule: a name needs a translation when it contains a letter that is not in the Latin script
 * (Han, Hiragana, Katakana, Hangul, Cyrillic, Greek, Arabic, Hebrew, Thai, Devanagari, ...).
 * Latin-script names are never translated, even when they are not English ("Halter", "Support
 * téléphone"): telling a German or French word from an English one would be a guess, and a wrong
 * "translation" of a name is worse than none. Digits, punctuation, symbols and emoji are ignored.
 */

/** Longest name that is translated or looked up (longer names are cut here, the same way everywhere). */
export const MAX_NAME_LENGTH = 200;
/** Longest English title kept. */
export const MAX_ENGLISH_LENGTH = 80;

const NON_LATIN_LETTER = /(?!\p{Script=Latin})\p{L}/u;

/** The name as stored and looked up: whitespace collapsed, trimmed, cut to MAX_NAME_LENGTH. */
export function normalizeName(name: string | null | undefined): string {
  return (name ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_NAME_LENGTH).trim();
}

/** True when the name has a letter outside the Latin script. */
export function needsTranslation(name: string | null | undefined): boolean {
  const n = normalizeName(name);
  return n !== "" && NON_LATIN_LETTER.test(n);
}

/** normalized source name -> English title (only translated names). */
export type EnglishMap = ReadonlyMap<string, string>;

export const NO_ENGLISH: EnglishMap = new Map();

/**
 * The English title to show next to a name, or null: not needed, not translated yet, or the
 * translation says the same thing as the name.
 */
export function englishFor(map: EnglishMap, name: string | null | undefined): string | null {
  if (!needsTranslation(name)) return null;
  const english = map.get(normalizeName(name));
  if (!english) return null;
  if (english.trim().toLocaleLowerCase("en-US") === normalizeName(name).toLocaleLowerCase("en-US")) return null;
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
