/**
 * Matches order lines to the owner's products and the catalog, and finds an earlier import of the same
 * order. Server-only, synchronous, db first. Nothing is created: a catalog color stays a catalog
 * pick until the owner confirms the import (then it is materialized, like everywhere else).
 *
 * Each filament line goes through the label photo matcher (rankLabelCandidates: maker code, then
 * brand + line + color tokens, every candidate scored against every field), and the top score
 * becomes a level:
 *   high  - the color code matches, or brand/line/color agree clearly ahead of the runner-up;
 *   check - a plausible match, preselected but flagged for a look;
 *   none  - no color on the line, or nothing scored well: left unmatched (pick by hand or skip).
 * Never invent: a line with no color name and no color code is never matched automatically.
 */
import "server-only";
import { and, count, eq, sql } from "drizzle-orm";
import { purchases, spools } from "@/db/schema/inventory";
import type { DbLike } from "@/lib/inventory/db";
import { rankLabelCandidates } from "@/lib/label-photo/match";
import type { LabelFields } from "@/lib/label-photo/types";
import { ORDER_LINE_MAX_CANDIDATES, type OrderDuplicate, type OrderLineMatch, type OrderLineRead } from "./types";

/** Score at which a match is preselected without a flag (a maker code alone scores 100). */
export const HIGH_MATCH_SCORE = 80;
/** The best must lead the runner-up by this much to count as high without a color code. */
export const HIGH_MATCH_LEAD = 10;
/** Below this the best candidate is only a suggestion (not preselected). */
export const CHECK_MATCH_SCORE = 40;

function field<T extends string | number>(value: T | null, confidence: number) {
  return value === null ? { value: null, confidence: 0 } : { value, confidence };
}

/** An order line as label fields, for the shared matcher. */
export function lineFields(line: OrderLineRead): LabelFields {
  const c = line.confidence || 0.8;
  return {
    brand: field(line.brand, c),
    line: field(line.line, c),
    material: field(line.material, c),
    colorName: field(line.colorName, c),
    makerCode: field(line.colorCode, c),
    hexOnLabel: field<string>(null, 0),
    netWeightG: field(line.netWeightG, c),
    diameterMm: field(line.diameterMm, c),
    format: field(line.variant, c),
    barcode: field<string>(null, 0),
  };
}

const NO_MATCH: OrderLineMatch = { level: "none", candidates: [], note: null };

/** The ranked candidates and match level of one order line. */
export function matchOrderLine(db: DbLike, line: OrderLineRead): OrderLineMatch {
  if (!line.isFilament) return NO_MATCH;
  const ranked = rankLabelCandidates(db, lineFields(line), ORDER_LINE_MAX_CANDIDATES);
  const candidates = ranked.map((r) => r.candidate);
  if (!ranked.length) return NO_MATCH;
  if (!line.colorName && !line.colorCode) {
    return { level: "none", candidates, note: "The order doesn't name a color for this line. Pick it by hand." };
  }
  const [top, second] = ranked;
  const codeMatch = Boolean(
    line.colorCode && top.candidate.makerCode && top.candidate.makerCode.toLowerCase() === line.colorCode.toLowerCase(),
  );
  let level: OrderLineMatch["level"] =
    codeMatch || (top.score >= HIGH_MATCH_SCORE && (!second || top.score - second.score >= HIGH_MATCH_LEAD))
      ? "high"
      : top.score >= CHECK_MATCH_SCORE
        ? "check"
        : "none";
  let note: string | null = level === "none" ? "No close match. Pick it by hand or skip it." : null;
  const pick = top.candidate;
  if (level !== "none" && pick.kind === "product" && line.variant && pick.format !== line.variant) {
    level = "check";
    note = `Your product is a ${pick.format}; this line is a ${line.variant}. Pick the ${line.variant} by hand if that's right.`;
  }
  return { level, candidates, note };
}

/**
 * An earlier purchase with this order number: the same vendor (case-insensitive) first, else any
 * vendor (the same order typed under another spelling of the store). Null without an order number.
 */
export function findDuplicateOrder(db: DbLike, vendor: string | null, orderNumber: string | null): OrderDuplicate | null {
  const number = orderNumber?.trim();
  if (!number) return null;
  const rows = db
    .select({ id: purchases.id, vendor: purchases.vendor, orderNumber: purchases.orderNumber })
    .from(purchases)
    .where(sql`${purchases.orderNumber} = ${number} collate nocase`)
    .all();
  if (!rows.length) return null;
  const v = vendor?.trim().toLowerCase() ?? "";
  const same = rows.find((r) => r.vendor.toLowerCase() === v);
  const row = same ?? rows[0];
  const n = db.select({ n: count() }).from(spools).where(and(eq(spools.purchaseId, row.id))).get()?.n ?? 0;
  return { purchaseId: row.id, vendor: row.vendor, orderNumber: row.orderNumber ?? number, spoolCount: n, sameVendor: Boolean(same) };
}
