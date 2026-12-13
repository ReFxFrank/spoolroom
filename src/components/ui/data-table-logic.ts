/** Pure helpers for data-table sort links. */

export type SearchParamsInput =
  | URLSearchParams
  | Record<string, string | readonly string[] | undefined>
  | null
  | undefined;

/**
 * Builds `pathname?…` with one param set (or removed when value is null/""),
 * keeping every other param. Used for sortable headers and filter chips:
 *
 *   hrefWithParam("/inventory", searchParams, "sort", "remaining_asc")
 */
export function hrefWithParam(
  pathname: string,
  params: SearchParamsInput,
  key: string,
  value: string | null | undefined,
): string {
  const next = new URLSearchParams();
  if (params instanceof URLSearchParams) {
    for (const [k, v] of params) next.append(k, v);
  } else if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined) continue;
      if (typeof v === "string") next.append(k, v);
      else for (const item of v) next.append(k, item);
    }
  }
  next.delete(key);
  if (value != null && value !== "") next.set(key, value);
  const qs = next.toString();
  return qs ? `${pathname}?${qs}` : pathname;
}
