// Shopping list: pure, client-safe types and helpers (no DB, no server-only imports).

import type { ShoppingItemSource } from "@/db/schema/shopping";
import type { PictureRef } from "@/lib/pictures/types";

/** One open item as the Shopping screen shows it. */
export interface ShoppingListItem {
  id: number;
  source: ShoppingItemSource;
  title: string;
  quantity: number;
  /** A safe http(s) store link: the manual item's own, else its product's store_url; null when none. */
  storeUrl: string | null;
  note: string | null;
  checked: boolean;
  productId: number | null;
  /** Swatch for product items (color name always shown next to it). */
  swatch: { colorName: string; hex: string | readonly string[] | null } | null;
  /** The product's picture and what its drawing needs (never replaces the swatch); null for non-filament items. */
  thumb: { storeHex: string | null; colorHexes: string[]; format: "spool" | "refill" | "bulk"; picture: PictureRef | null } | null;
  /** "0 sealed · keep 1" for automatic items, null for manual ones. */
  detail: string | null;
  /** Any-brand staple items (subject "group:<id>"): what to buy and what else fits; null otherwise. */
  suggestion: ShoppingSuggestion | null;
  createdAt: number;
}

/**
 * What an any-brand staple's item suggests: the matching product bought most recently (the item's
 * product, with its store link) and the other products of the same type and color.
 */
export interface ShoppingSuggestion {
  groupId: number;
  /** "Bambu Lab PLA Matte Charcoal"; null when no product matches yet. */
  buyLabel: string | null;
  /** The other matching products (any brand), most recently bought first. */
  others: { productId: number; label: string; storeUrl: string | null }[];
}

/** Suggested quantity for an automatic item: what it takes to get back to the minimum (at least 1). */
export function autoQuantity(minimum: number, have: number): number {
  return Math.max(1, Math.min(999, Math.round(minimum) - Math.round(have)));
}

/**
 * "Copy as text": one line per item still to buy (checked items are left out unless every item is
 * checked), with the quantity and the store link when there is one.
 *
 *   SPOOLROOM shopping list
 *   - 2 × Bambu Lab PLA Basic Jade White: https://us.store.bambulab.com/...
 *   - 1 × 0.4 mm hardened steel hotend
 */
export function shoppingListText(items: readonly Pick<ShoppingListItem, "title" | "quantity" | "storeUrl" | "checked" | "note">[]): string {
  const open = items.filter((i) => !i.checked);
  const list = open.length > 0 ? open : items;
  if (list.length === 0) return "SPOOLROOM shopping list: nothing to buy.";
  const lines = list.map((i) => {
    let line = `- ${i.quantity} × ${i.title.trim()}`;
    if (i.note?.trim()) line += ` (${i.note.trim()})`;
    if (i.storeUrl) line += `: ${i.storeUrl}`;
    return line;
  });
  return ["SPOOLROOM shopping list", ...lines].join("\n");
}

// ---------------------------------------------------------------------------
// Staple rules (sealed count and/or grams)
// ---------------------------------------------------------------------------

/** One staple's rule and stock, as listLowStock reads it (src/lib/inventory/summary.ts). */
export interface StapleStock {
  /** Sealed spools on hand. */
  sealed: number;
  /** Open + loaded spools (printing, but no spare). */
  inUse: number;
  /** Keep at least this many sealed; 0 = no sealed-count limit. */
  minSealed: number;
  /** Grams left on the sealed, open and loaded spools (the figures Home and Inventory show). */
  remainingG: number;
  /** Remind me under this many grams; null = no grams limit. */
  minGrams: number | null;
  /** Spools on order (status "ordered"): not on hand, but they cover the shopping list. */
  ordered: number;
  /** Grams on those ordered spools. */
  orderedG: number;
  /** The product's net filament weight per spool (grams); a non-positive value means unknown. */
  netWeightG: number;
}

/** Below the sealed-count limit (on hand only; ordered spools don't count). */
export function sealedLow(s: Pick<StapleStock, "sealed" | "minSealed">): boolean {
  return s.minSealed > 0 && s.sealed < s.minSealed;
}

/** Below the grams limit (on hand only; ordered spools don't count). */
export function gramsLow(s: Pick<StapleStock, "remainingG" | "minGrams">): boolean {
  return s.minGrams !== null && s.minGrams > 0 && s.remainingG < s.minGrams;
}

export function stapleLow(s: StapleStock): boolean {
  return sealedLow(s) || gramsLow(s);
}

/**
 * Whole spools still to buy once what is on order arrives: enough for the sealed count, and enough
 * whole spools (by the product's net weight) to get back to the grams limit; the larger of the two.
 * 0 = nothing to buy (not low, or enough is on order). A grams rule on a product without a usable
 * net weight suggests 1 (the detail asks for the spool weight). At most 999.
 */
export function stapleShortfall(s: StapleStock): number {
  let need = 0;
  if (s.minSealed > 0) need = Math.max(need, Math.round(s.minSealed) - Math.round(s.sealed) - Math.round(s.ordered));
  if (s.minGrams !== null && s.minGrams > 0) {
    const missing = s.minGrams - s.remainingG - s.orderedG;
    if (missing > 1e-6) need = Math.max(need, s.netWeightG > 0 ? Math.ceil(missing / s.netWeightG - 1e-9) : 1);
  }
  return Math.max(0, Math.min(999, need));
}

/** "320 g" (whole grams; grams are stored with a decimal, the rule reads in whole grams). */
function g(n: number): string {
  return `${Math.round(Math.max(0, n)).toLocaleString("en-US")} g`;
}

/**
 * What a low staple's shopping item says under its title: the limits that tripped, then what is on
 * order. "0 sealed, 1 in use · keep 1", "320 g of 500 g", "320 g of 500 g · 1 on order".
 */
export function stapleDetail(s: StapleStock): string {
  const parts: string[] = [];
  if (sealedLow(s)) parts.push(`${s.sealed} sealed${s.inUse > 0 ? `, ${s.inUse} in use` : ""} · keep ${s.minSealed}`);
  if (gramsLow(s)) parts.push(`${g(Math.floor(s.remainingG))} of ${g(s.minGrams!)}`);
  if (gramsLow(s) && !(s.netWeightG > 0)) parts.push("add the spool weight");
  if (s.ordered > 0) parts.push(`${s.ordered} on order`);
  return parts.join(" · ");
}

/**
 * An any-brand staple's item detail: the same words as a product staple, summed across brands, and
 * "no matching product" when nothing in the catalog has that type and color (never "add the spool
 * weight": the weight comes from the suggested product).
 */
export function stapleGroupDetail(s: StapleStock & { suggested: unknown }): string {
  const base = stapleDetail({ ...s, netWeightG: s.netWeightG > 0 ? s.netWeightG : 1 });
  return s.suggested ? base : [base, "no matching product in the catalog"].filter(Boolean).join(" · ");
}

/**
 * A low-stock alert's body: "320 g left, under your 500 g. It's on the shopping list." The sealed
 * part keeps its Phase 6 wording ("0 sealed, 1 in use · keep 1").
 */
export function stapleAlertBody(s: StapleStock): string {
  const parts: string[] = [];
  if (sealedLow(s)) parts.push(`${s.sealed} sealed${s.inUse > 0 ? `, ${s.inUse} in use` : ""} · keep ${s.minSealed}`);
  if (gramsLow(s)) parts.push(`${g(Math.floor(s.remainingG))} left, under your ${g(s.minGrams!)}`);
  const covered = stapleShortfall(s) === 0;
  const tail = covered
    ? `${s.ordered} on order, enough to cover it.`
    : s.ordered > 0
      ? `${s.ordered} on order; the rest is on the shopping list.`
      : "It's on the shopping list.";
  return `${parts.join(" · ")}. ${tail}`;
}

/** The rule in plain words for the product page: "Keep 1 sealed · remind me under 500 g". */
export function stapleRuleText(rule: { minSealed: number; minGrams: number | null }): string {
  const parts: string[] = [];
  if (rule.minSealed > 0) parts.push(`keep ${rule.minSealed} sealed`);
  if (rule.minGrams !== null && rule.minGrams > 0) parts.push(`remind me under ${g(rule.minGrams)}`);
  const text = parts.join(" · ");
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "No limit set";
}

/** Upper bound of a grams limit (100 kg), the same for product staples and any-brand staples. */
export const MAX_STAPLE_RULE_GRAMS = 100_000;

export type StapleLimitsParse =
  | { ok: true; minSealed: number; minGrams: number | null }
  | { ok: false; message: string; field: "minSealed" | "minGrams" | "both" };

/**
 * The rule editor's two fields as typed: "Keep at least" (blank or 0 = off, whole 0 to 100) and
 * "Remind me under" (blank = off, 1 to 100,000 g, "1,500 g" accepted, rounded to 0.1 g). At least
 * one must be on.
 */
export function parseStapleLimits(rawSealed: string, rawGrams: string): StapleLimitsParse {
  const sealedText = rawSealed.trim();
  const minSealed = sealedText === "" ? 0 : Number(sealedText);
  if (!/^\d{1,3}$/.test(sealedText || "0") || !Number.isInteger(minSealed) || minSealed < 0 || minSealed > 100) {
    return { ok: false, message: "Use a whole number from 0 to 100 (0 = no sealed limit).", field: "minSealed" };
  }
  const gramsText = rawGrams.trim().replace(/,/g, "").replace(/\s*g$/i, "");
  let minGrams: number | null = null;
  if (gramsText !== "") {
    const grams = /^\d{1,6}(\.\d+)?$/.test(gramsText) ? Number(gramsText) : NaN;
    if (!Number.isFinite(grams) || grams < 1 || grams > MAX_STAPLE_RULE_GRAMS) {
      return { ok: false, message: "Use grams from 1 to 100,000, or leave it blank.", field: "minGrams" };
    }
    minGrams = Math.round(grams * 10) / 10;
  }
  if (minSealed === 0 && minGrams === null) {
    return { ok: false, message: "Set at least one limit: sealed spools or grams.", field: "both" };
  }
  return { ok: true, minSealed, minGrams };
}
