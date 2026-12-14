/**
 * Print queue (pure, client-safe): how many times each queued model is still to be printed, the
 * filament the whole queue needs, what is in stock and loaded, and what is missing. No DB;
 * src/lib/print-queue/service.ts feeds it. Rules: docs/how-it-works.md "Print queue".
 *
 * - Grams per model come from "Will it fit?"'s reference print (src/lib/prints/fit.ts: the newest
 *   FINISHED print with grams). A model without one is listed as "grams not known", never guessed.
 * - Left to print = count - "Printed" taps - finished synced prints of the model that ended after
 *   the item was added (while its automatic counting is on). 0 = done.
 * - Needs: per product, the sum over open items of (left x the reference print's grams), then the
 *   same margin as "Will it fit?" on that total (+5 %, at least 2 g). Lines that weren't tied to a
 *   spool in the reference print are listed "check by hand" (their color isn't known).
 * - Stock per need: grams of every usable spool of that product (sealed, open or loaded, not
 *   archived or empty), of which loaded in a printer. What is still missing may be covered by spools
 *   of the same filament type and folded color name from other products (fit.ts matching: never a
 *   hex alone, never Bambu ids), when no need of their own product uses them; each such spool counts
 *   once. Short = what is left, rounded up to the gram.
 * - To buy: ceil(short / the product's net grams) spools, minus spools of it already on order.
 */
import { colorNameKey, filamentTypeKey } from "@/lib/inventory/filament-type";
import { buildNeeds, typeOf, withMargin, type FitFilament, type FitRefLine } from "@/lib/prints/fit";
import type { PrintOutcome } from "@/lib/prints/models";

const round1 = (g: number) => Math.round(g * 10) / 10;

// ---------------------------------------------------------------------------
// Left to print
// ---------------------------------------------------------------------------

export interface QueueItemCounts {
  modelKey: string;
  count: number;
  printedByHand: number;
  autoCount: boolean;
  createdAt: number;
}

export interface QueueJob {
  id: number;
  serial: string;
  modelKey: string;
  outcome: PrintOutcome;
  endedAt: number | null;
}

/** Finished prints of the item's model that ended after it was added (none while counting is off). Oldest first. */
export function countedPrints<J extends QueueJob>(item: QueueItemCounts, jobs: readonly J[]): J[] {
  if (!item.autoCount) return [];
  return jobs
    .filter((j) => j.modelKey === item.modelKey && j.outcome === "finished" && j.endedAt !== null && j.endedAt > item.createdAt)
    .sort((a, b) => a.endedAt! - b.endedAt! || a.id - b.id);
}

/** Times still to print (never below 0). */
export function leftToPrint(item: Pick<QueueItemCounts, "count" | "printedByHand">, counted: number): number {
  return Math.max(0, item.count - item.printedByHand - counted);
}

/** The total count that leaves `left` prints to go, given what is already printed. */
export function countForLeft(item: Pick<QueueItemCounts, "printedByHand">, counted: number, left: number): number {
  return item.printedByHand + counted + left;
}

// ---------------------------------------------------------------------------
// Totals
// ---------------------------------------------------------------------------

export type QueueModelRef = { kind: "ok"; lines: readonly FitRefLine[] } | { kind: "waiting" | "not_finished" | "no_prints" };

export interface QueueTotalsItem {
  id: number;
  name: string;
  left: number;
  ref: QueueModelRef;
}

/** A usable spool (sealed, open or loaded, not archived). */
export interface QueueStockSpool extends FitFilament {
  id: number;
  remainingG: number;
  /** In a printer slot. */
  loaded: boolean;
}

export interface QueueProductInfo {
  netWeightG: number;
  /** Spools of it on order (status ordered, not archived). */
  orderedSpools: number;
}

export interface QueueNeedShare {
  itemId: number;
  name: string;
  times: number;
  grams: number;
}

export interface QueueNeed {
  key: string;
  filament: FitFilament;
  typeLabel: string | null;
  swatchName: string;
  swatchHex: string | readonly string[] | null;
  /** Sum of left x reference grams over the open items. */
  grams: number;
  /** With the margin. */
  neededG: number;
  shares: QueueNeedShare[];
  /** Usable spools of this product. */
  spools: number;
  stockG: number;
  /** Part of stockG in printer slots. */
  loadedG: number;
  /** Same type and color from other products, counted toward this need. */
  otherG: number;
  otherBrands: string[];
  /** Grams missing after stock and other products, rounded up; 0 = covered. */
  shortG: number;
  netWeightG: number | null;
  orderedSpools: number;
  /** Spools to buy: ceil(short / net grams) minus the ones on order. */
  toBuy: number;
}

export interface QueueCheckByHand {
  itemId: number;
  name: string;
  typeLabel: string | null;
  swatchName: string;
  swatchHex: string | readonly string[] | null;
  grams: number;
  slotLabels: string[];
}

export interface QueueGramsUnknown {
  itemId: number;
  name: string;
  reason: "waiting" | "not_finished" | "no_prints";
}

export interface QueueTotals {
  needs: QueueNeed[];
  checkByHand: QueueCheckByHand[];
  gramsUnknown: QueueGramsUnknown[];
  /** Needs (with margin) summed. */
  neededG: number;
  /** Needs with something missing. */
  shortCount: number;
}

function typeColorKey(f: Pick<FitFilament, "material" | "line" | "colorName">): string | null {
  const t = filamentTypeKey(typeOf(f));
  const c = colorNameKey(f.colorName);
  return t && c ? `${t}|${c}` : null;
}

/** The whole queue's filament: see the file comment. Open items only (left > 0), in queue order. */
export function queueTotals(
  items: readonly QueueTotalsItem[],
  stock: readonly QueueStockSpool[],
  productInfo: ReadonlyMap<number, QueueProductInfo>,
): QueueTotals {
  const needs: QueueNeed[] = [];
  const byProduct = new Map<number, QueueNeed>();
  const checkByHand: QueueCheckByHand[] = [];
  const gramsUnknown: QueueGramsUnknown[] = [];

  for (const item of items) {
    if (item.left <= 0) continue;
    if (item.ref.kind !== "ok") {
      gramsUnknown.push({ itemId: item.id, name: item.name, reason: item.ref.kind });
      continue;
    }
    for (const n of buildNeeds(item.ref.lines, { margin: false })) {
      const grams = round1(n.grams * item.left);
      if (!n.filament) {
        checkByHand.push({ itemId: item.id, name: item.name, typeLabel: n.typeLabel, swatchName: n.swatchName, swatchHex: n.swatchHex, grams, slotLabels: n.slotLabels });
        continue;
      }
      const share: QueueNeedShare = { itemId: item.id, name: item.name, times: item.left, grams };
      const existing = byProduct.get(n.filament.productId);
      if (existing) {
        existing.grams = round1(existing.grams + grams);
        existing.shares.push(share);
        continue;
      }
      const info = productInfo.get(n.filament.productId);
      const need: QueueNeed = {
        key: `p${n.filament.productId}`,
        filament: n.filament,
        typeLabel: n.typeLabel,
        swatchName: n.swatchName,
        swatchHex: n.swatchHex,
        grams,
        neededG: 0,
        shares: [share],
        spools: 0,
        stockG: 0,
        loadedG: 0,
        otherG: 0,
        otherBrands: [],
        shortG: 0,
        netWeightG: info?.netWeightG ?? null,
        orderedSpools: info?.orderedSpools ?? 0,
        toBuy: 0,
      };
      byProduct.set(n.filament.productId, need);
      needs.push(need);
    }
  }

  // Own stock first.
  for (const n of needs) {
    n.neededG = withMargin(n.grams);
    for (const s of stock) {
      if (s.productId !== n.filament.productId) continue;
      n.spools++;
      n.stockG = round1(n.stockG + Math.max(0, s.remainingG));
      if (s.loaded) n.loadedG = round1(n.loadedG + Math.max(0, s.remainingG));
    }
  }

  // Then the same type and color from products no need is for, each spool counted once.
  const needProducts = new Set(needs.map((n) => n.filament.productId));
  const pool = new Map<string, QueueStockSpool[]>();
  for (const s of stock) {
    if (needProducts.has(s.productId) || !(s.remainingG > 0)) continue;
    const k = typeColorKey(s);
    if (!k) continue;
    const list = pool.get(k);
    if (list) list.push(s);
    else pool.set(k, [s]);
  }
  for (const list of pool.values()) list.sort((a, b) => b.remainingG - a.remainingG || a.id - b.id);
  for (const n of needs) {
    let missing = round1(n.neededG - n.stockG);
    const k = typeColorKey(n.filament);
    const list = k ? pool.get(k) : undefined;
    while (missing > 0 && list && list.length) {
      const s = list.shift()!;
      n.otherG = round1(n.otherG + s.remainingG);
      if (!n.otherBrands.includes(s.brandName)) n.otherBrands.push(s.brandName);
      missing = round1(missing - s.remainingG);
    }
    n.shortG = missing > 0 ? Math.ceil(missing) : 0;
    const spoolsShort = n.shortG > 0 && n.netWeightG ? Math.ceil(n.shortG / n.netWeightG) : 0;
    n.toBuy = Math.max(0, spoolsShort - n.orderedSpools);
  }

  return {
    needs,
    checkByHand,
    gramsUnknown,
    neededG: round1(needs.reduce((sum, n) => sum + n.neededG, 0)),
    shortCount: needs.filter((n) => n.shortG > 0).length,
  };
}

// ---------------------------------------------------------------------------
// Wording
// ---------------------------------------------------------------------------

const nf = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

/** "1 to print", "3 to print", "Printed". */
export function leftText(left: number): string {
  return left <= 0 ? "Printed" : `${nf.format(left)} to print`;
}

/** "PLA Matte" etc., when the product title doesn't already say it. */
export function needTypeLabel(f: FitFilament, title: string): string | null {
  const t = typeOf(f);
  return t && !title.includes(t) ? t : null;
}

/** "2 spools to buy", "1 spool on order covers it". */
export function toBuyText(n: Pick<QueueNeed, "shortG" | "toBuy" | "orderedSpools">): string | null {
  if (n.shortG <= 0) return null;
  const ordered = n.orderedSpools > 0 ? `${nf.format(n.orderedSpools)} ${n.orderedSpools === 1 ? "spool" : "spools"} on order` : "";
  if (n.toBuy <= 0) return ordered ? `${ordered} covers it` : null;
  const buy = `${nf.format(n.toBuy)} ${n.toBuy === 1 ? "spool" : "spools"} to buy`;
  return ordered ? `${buy} (${ordered})` : buy;
}

/** What "Add missing to Shopping list" did, in one line. */
export function shoppingResultText(r: { added: { title: string; quantity: number }[]; onList: string[]; onOrder: string[] }): string {
  const parts: string[] = [];
  if (r.added.length) parts.push(`Added to the Shopping list: ${r.added.map((a) => `${a.title} × ${a.quantity}`).join(", ")}.`);
  if (r.onList.length) parts.push(`Already on the list: ${r.onList.join(", ")}.`);
  if (r.onOrder.length) parts.push(`Already on order: ${r.onOrder.join(", ")}.`);
  return parts.join(" ") || "Nothing is missing.";
}
