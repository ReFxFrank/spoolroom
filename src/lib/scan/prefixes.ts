// Brand barcode prefixes: guessing the brand of a code nobody knows yet, and learning a prefix when
// The owner tells us which brand an unknown GTIN belongs to. A prefix is only a hint that preselects
// the brand on the learn sheet; the owner can always change it.
import "server-only";
import { isNull } from "drizzle-orm";
import { brands, type Brand } from "@/db/schema/inventory";
import { BAMBU_BRAND_KEY, BAMBU_BRAND_NAME, brandKey } from "@/lib/catalog/normalize";
import { BAMBU_GTIN_PREFIXES } from "@/lib/catalog/types";
import { getBrand, mergeBrandPrefixes } from "@/lib/inventory/brands";
import type { DbLike } from "@/lib/inventory/db";
import type { NormalizedRetailCode } from "./gtin";

/** Digits of a learned prefix: the first 7 of the GTIN-13 (a common GS1 company-prefix length). */
export const LEARNED_PREFIX_LENGTH = 7;

/** The digit strings a brand prefix may be written against: the GTIN-13, its UPC-A, an EAN-8. */
export function prefixTargets(retail: NormalizedRetailCode): string[] {
  if (retail.kind !== "gtin") return [];
  if (retail.gtin13) return retail.gtin13[0] === "0" ? [retail.gtin13, retail.gtin13.slice(1)] : [retail.gtin13];
  return [retail.code];
}

function covers(prefixes: readonly unknown[] | null | undefined, targets: readonly string[]): boolean {
  return (prefixes ?? []).some(
    (p) => typeof p === "string" && /^\d+$/.test(p) && targets.some((t) => t.startsWith(p)),
  );
}

/** True when the code falls in one of Bambu Lab's GTIN blocks (BAMBU_GTIN_PREFIXES). */
export function isBambuGtin(retail: NormalizedRetailCode): boolean {
  return covers(BAMBU_GTIN_PREFIXES, prefixTargets(retail));
}

/**
 * The non-archived brand whose barcodePrefixes start the code, longest prefix first (ties: brand
 * name). Prefixes may be written against the 13-digit form ("6975337") or, for UPC-A, the
 * 12-digit form ("850012"). Works for any brand that has prefixes saved.
 */
export function guessBrand(db: DbLike, retail: NormalizedRetailCode): { id: number; name: string } | null {
  const targets = prefixTargets(retail);
  if (!targets.length) return null;
  const rows = db
    .select({ id: brands.id, name: brands.name, prefixes: brands.barcodePrefixes })
    .from(brands)
    .where(isNull(brands.archivedAt))
    .all();
  let best: { id: number; name: string; len: number } | null = null;
  for (const b of rows) {
    for (const prefix of b.prefixes ?? []) {
      if (typeof prefix !== "string" || !/^\d+$/.test(prefix)) continue;
      if (!targets.some((t) => t.startsWith(prefix))) continue;
      if (!best || prefix.length > best.len || (prefix.length === best.len && b.name.localeCompare(best.name) < 0)) {
        best = { id: b.id, name: b.name, len: prefix.length };
      }
    }
  }
  return best ? { id: best.id, name: best.name } : null;
}

/** A guessed brand. `id` is null when it's Bambu Lab by its GTIN blocks and the owner has no such brand yet. */
export interface BrandGuess {
  id: number | null;
  name: string;
}

/**
 * Brand for a code nobody knows yet: the owner's own brand prefixes first (any brand), then Bambu
 * Lab's GTIN blocks, as the owner's own Bambu Lab brand when the owner has one (found by name, case
 * ignored), else the plain name. Null when nothing matches.
 */
export function guessBrandForCode(db: DbLike, retail: NormalizedRetailCode): BrandGuess | null {
  const own = guessBrand(db, retail);
  if (own) return own;
  if (!isBambuGtin(retail)) return null;
  const mine = db
    .select({ id: brands.id, name: brands.name })
    .from(brands)
    .where(isNull(brands.archivedAt))
    .all()
    .find((b) => brandKey(b.name) === BAMBU_BRAND_KEY);
  return mine ? { id: mine.id, name: mine.name } : { id: null, name: BAMBU_BRAND_NAME };
}

/**
 * The prefix the learn sheet may offer to remember for an unknown code ("Codes starting with
 * 6912345 are <Brand>"): the first 7 digits of a valid GTIN-13 (UPC-A included, as its 13-digit
 * form). Null for EAN-8, GTIN-14, raw codes and Bambu Lab's own GTIN blocks (already known).
 */
export function prefixCandidate(retail: NormalizedRetailCode): string | null {
  if (retail.kind !== "gtin" || !retail.gtin13 || retail.gtin13.length !== 13) return null;
  if (isBambuGtin(retail)) return null;
  return retail.gtin13.slice(0, LEARNED_PREFIX_LENGTH);
}

/**
 * After the owner learned an unknown code under a brand: appends the code's 7-digit prefix to that
 * brand when none of its prefixes covers the code yet. Skipped (returns null) for Bambu Lab (its
 * GTIN blocks come from the catalog), archived or missing brands, codes without a prefix
 * candidate, and brands at the prefix cap. Returns the updated brand when a prefix was added.
 */
export function learnBrandPrefix(db: DbLike, brandId: number, retail: NormalizedRetailCode): Brand | null {
  const prefix = prefixCandidate(retail);
  if (!prefix) return null;
  const brand = getBrand(db, brandId);
  if (!brand || brand.archivedAt || brandKey(brand.name) === BAMBU_BRAND_KEY) return null;
  if (covers(brand.barcodePrefixes, prefixTargets(retail))) return null;
  const before = (brand.barcodePrefixes ?? []).length;
  const updated = mergeBrandPrefixes(db, brand.id, [prefix]);
  return (updated.barcodePrefixes ?? []).length > before ? updated : null;
}
