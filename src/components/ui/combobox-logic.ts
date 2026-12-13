/** Pure helpers for Combobox (and anything else that filters a list as you type). */

export const COMBOBOX_MAX_RESULTS = 50;

export type LimitedResults<T> = { visible: T[]; total: number; truncated: boolean };

/** Caps rendered results so a long catalog never renders thousands of rows. */
export function limitResults<T>(items: readonly T[], max = COMBOBOX_MAX_RESULTS): LimitedResults<T> {
  const visible = items.length > max ? items.slice(0, max) : items.slice();
  return { visible, total: items.length, truncated: items.length > max };
}

/**
 * Next active option index for arrow keys, wrapping at both ends.
 * -1 means "nothing active" (empty list, or before the first move).
 */
export function moveActiveIndex(current: number, delta: number, length: number): number {
  if (length <= 0) return -1;
  if (current < 0 || current >= length) return delta >= 0 ? 0 : length - 1;
  return (((current + delta) % length) + length) % length;
}

/** Lowercased whitespace tokens of a query. */
export function queryTokens(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

/**
 * Generic "every token appears somewhere" filter, order preserved.
 * An empty query returns every item.
 */
export function filterByTokens<T>(items: readonly T[], query: string, getText: (item: T) => string): T[] {
  const tokens = queryTokens(query);
  if (tokens.length === 0) return items.slice();
  return items.filter((item) => {
    const text = getText(item).toLowerCase();
    return tokens.every((t) => text.includes(t));
  });
}
