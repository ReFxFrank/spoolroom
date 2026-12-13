import "server-only";
import type { DbLike } from "@/lib/inventory/db";
import { listPurchases } from "@/lib/inventory/purchases";
import { getSettings } from "@/lib/inventory/settings";

/** Vendors seen before (most recent first), plus the default vendor, for the vendor field's suggestions. */
export function vendorSuggestions(db: DbLike): string[] {
  const seen = new Map<string, string>();
  for (const p of listPurchases(db)) {
    const key = p.vendor.trim().toLowerCase();
    if (!seen.has(key)) seen.set(key, p.vendor);
  }
  const fallback = getSettings(db).default_vendor.trim();
  if (fallback && !seen.has(fallback.toLowerCase())) seen.set(fallback.toLowerCase(), fallback);
  return [...seen.values()].slice(0, 50);
}
