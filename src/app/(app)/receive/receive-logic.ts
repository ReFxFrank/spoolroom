/**
 * Receiving screen ("Receive a delivery") state and rules. Pure (client-safe, no directive): the
 * screen, the sessionStorage draft store and the tests share it. The draft is held on the client
 * and saved at once by saveReceivingSession (src/lib/receiving/session.ts), which re-validates
 * everything; the checks here only catch what the owner can fix before tapping Save.
 */
import { z } from "zod";
import { defaultPackFormat } from "@/components/scan-flow/flow-logic";
import type { CatalogCandidateView } from "@/components/scan-flow/flow-types";
import { CATALOG_SOURCES, type CatalogFormat } from "@/lib/catalog/types";
import { parseMoneyToCents } from "@/lib/format";
import type { PictureRef } from "@/lib/pictures/types";
// Type-only (erased): session.ts itself is server-only.
import type { ReceivingSessionInput } from "@/lib/receiving/session";
import { previewReceivingTotals, type ReceivingTotalsPreview } from "@/lib/receiving/totals";

/** Mirrors MAX_RECEIVING_* in src/lib/receiving/session.ts (server-only); a test keeps them equal. */
export const MAX_LINE_QUANTITY = 100;
export const MAX_LINES = 200;
export const MAX_SESSION_SPOOLS = 500;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** What a line shows about its product (a slim ProductPickerItem plus the archived flag). */
export interface LineProduct {
  id: number;
  label: string;
  brandName: string;
  line: string | null;
  material: string;
  colorName: string;
  storeHex: string | null;
  colorHexes: string[];
  netWeightG: number;
  /** Archived products can't get new spools (the save refuses them). */
  archived?: boolean;
  /** Its cached picture (own photo, else official), when it has one; the drawing otherwise. */
  picture?: PictureRef | null;
  /** For the drawing (a refill has no flanges); absent = spool. */
  format?: "spool" | "refill" | "bulk";
}

/** A spool of the line's product still "ordered" that this delivery can flip to sealed. */
export interface OrderedSpoolRef {
  id: number;
  code: string;
  /** The purchase it's on, if any. A spool on another order is refused by the save. */
  purchaseId: number | null;
  vendor: string | null;
  orderNumber: string | null;
}

/** The scanned or typed code on a line. */
export interface LineBarcode {
  /** Exactly as read; sent to the save, which learns it. */
  raw: string;
  /** Decoder format, null for typed / wedge input. */
  format: string | null;
  /** Canonical stored code (matches repeated scans of the same box). */
  code: string;
  /** Human form (a UPC-A as its printed 12 digits). */
  display: string;
  /** Looked like a GTIN with a wrong check digit: probably misread. */
  invalidCheckDigit?: boolean;
}

/**
 * How the line's barcode relates to its product:
 * - known: the code is already saved for `barcodeProductId` (nothing to learn).
 * - unverified: saved by a catalog seed and not confirmed yet (ask before trusting it).
 * - confirmed: the owner confirmed the catalog match (learning it verifies the mapping).
 * - learn: an unknown code; the save learns it for the chosen product.
 * - catalog: not one of the owner's codes, but the catalog knows it; the save materializes the chosen
 *   color and saves the code for it as a confirmed catalog barcode.
 */
export type BarcodeStatus = "known" | "unverified" | "confirmed" | "learn" | "catalog";

/** One catalog color a scanned GTIN may be (same shape the scan confirm sheet shows). */
export type CatalogChoice = CatalogCandidateView;

/** A line from a catalog GTIN match: the colors it may be and the owner's choice. */
export interface LineCatalog {
  /** At least one, best source first. */
  candidates: CatalogChoice[];
  /** The chosen color; preset when there is only one. */
  chosenId: number | null;
  /** Spool or refill when the GTIN doesn't say (Spool by default). */
  packFormat: CatalogFormat;
  /**
   * Spools on order of the owner's product a candidate becomes in a packaging (see
   * findCatalogProduct), so a catalog line can receive them like a product line. Optional: drafts
   * saved before this field existed still load.
   */
  ownedOrdered?: CatalogOwnedOrdered[];
}

/** Ordered spools of the product a catalog color + packaging already is. */
export interface CatalogOwnedOrdered {
  catalogItemId: number;
  format: CatalogFormat;
  orderedSpools: OrderedSpoolRef[];
}

export interface ReceiveLine {
  key: string;
  /** Null while an unknown code still needs a product. */
  product: LineProduct | null;
  quantity: number;
  /** Per spool, as typed ("24.99"); blank = unpriced. */
  priceText: string;
  batchNumber: string;
  barcode: LineBarcode | null;
  barcodeStatus: BarcodeStatus | null;
  /** The product the code pointed at when it was scanned (known / unverified). */
  barcodeProductId: number | null;
  /** Unknown code: brand guessed from the barcode prefix, and products of that brand. */
  brandGuess: string | null;
  suggestions: LineProduct[];
  orderedSpools: OrderedSpoolRef[];
  /** Ordered spools received on this line (count toward quantity). */
  markOrderedSpoolIds: number[];
  /** Catalog GTIN match, until the save turns it into a product. Absent/null on product lines. */
  catalog?: LineCatalog | null;
}

export interface ReceiveDraft {
  v: 1;
  vendor: string;
  orderNumber: string;
  /** YYYY-MM-DD. */
  receivedDate: string;
  shippingText: string;
  taxText: string;
  discountText: string;
  /** The order total as typed from the receipt; blank = use the computed total. */
  totalText: string;
  /** Shelf or dry box; null = no location. */
  locationId: number | null;
  /** Newest last (the order boxes were scanned). */
  lines: ReceiveLine[];
}

/** What the server's product lookup gives a line: product, price prefill, ordered spools. */
export interface ProductInfo {
  product: LineProduct;
  /** Last price paid, else the product's default price. */
  pricePaidCents: number | null;
  /** Oldest first. */
  orderedSpools: OrderedSpoolRef[];
}

export interface KnownHit extends ProductInfo {
  barcode: LineBarcode;
  needsConfirmation: boolean;
}

export interface CatalogHit {
  barcode: LineBarcode;
  candidates: CatalogChoice[];
  /** Ordered spools per candidate and packaging, when the color is already the owner's product. */
  ownedOrdered?: CatalogOwnedOrdered[];
}

export interface UnknownHit {
  barcode: LineBarcode;
  brandGuess: string | null;
  suggestions: LineProduct[];
}

export interface DraftDefaults {
  vendor: string;
  locationId: number | null;
  today: string;
}

// ---------------------------------------------------------------------------
// Draft basics
// ---------------------------------------------------------------------------

export function emptyDraft(defaults: DraftDefaults): ReceiveDraft {
  return {
    v: 1,
    vendor: defaults.vendor,
    orderNumber: "",
    receivedDate: defaults.today,
    shippingText: "",
    taxText: "",
    discountText: "",
    totalText: "",
    locationId: defaults.locationId,
    lines: [],
  };
}

let keyCounter = 0;
/** A line key unique within the page (and across reloads: it includes the time). */
export function newLineKey(now: number = Date.now()): string {
  keyCounter = (keyCounter + 1) % 1_000_000;
  return `l${now.toString(36)}${keyCounter.toString(36)}`;
}

/** Cents -> "24.99" for a price field; null -> "". */
export function centsToText(cents: number | null | undefined): string {
  return typeof cents === "number" && Number.isFinite(cents) && cents >= 0 ? (cents / 100).toFixed(2) : "";
}

function clampQuantity(n: number): number {
  if (!Number.isFinite(n)) return 1;
  return Math.min(MAX_LINE_QUANTITY, Math.max(1, Math.floor(n)));
}

/** Physical spools in the draft. */
export function draftSpoolCount(lines: readonly ReceiveLine[]): number {
  return lines.reduce((n, l) => n + l.quantity, 0);
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** The scanner overlay caption: "Receiving — 3 items", plus what the last read did. */
export function scanCaption(lines: readonly ReceiveLine[], last?: string | null): string {
  const base = `Receiving — ${plural(draftSpoolCount(lines), "item")}`;
  return last ? `${base} · ${last}` : base;
}

/** "PLA Basic Jade White" style short name for toasts and captions. */
export function shortName(p: Pick<LineProduct, "line" | "material" | "colorName">): string {
  return [p.line?.trim() || p.material, p.colorName].filter(Boolean).join(" ");
}

/** The catalog color chosen on a catalog line, or null (product line, or not chosen yet). */
export function chosenCandidate(line: Pick<ReceiveLine, "catalog">): CatalogChoice | null {
  const c = line.catalog;
  if (!c || c.chosenId === null) return null;
  return c.candidates.find((x) => x.catalogItemId === c.chosenId) ?? null;
}

/** A line the save can take: a product, or a chosen catalog color. */
export function lineReady(line: Pick<ReceiveLine, "product" | "catalog">): boolean {
  return line.product !== null || chosenCandidate(line) !== null;
}

/** Spool or refill a catalog line is saved as: the GTIN's packaging, else the owner's pick. */
export function catalogPackFormat(line: Pick<ReceiveLine, "catalog">): CatalogFormat {
  const chosen = chosenCandidate(line);
  return chosen?.format ?? line.catalog?.packFormat ?? "spool";
}

/** Ordered spools of the product the line's chosen color + packaging already is (else none). */
function catalogOrderedOf(line: Pick<ReceiveLine, "catalog">): OrderedSpoolRef[] {
  const chosen = chosenCandidate(line);
  if (!chosen) return [];
  const format = catalogPackFormat(line);
  return (
    line.catalog?.ownedOrdered?.find((o) => o.catalogItemId === chosen.catalogItemId && o.format === format)?.orderedSpools ?? []
  );
}

/**
 * Re-syncs a catalog line's ordered spools after its color or packaging changed (ticks refilled).
 * Spools another line of the draft already ticks are left alone (the save refuses one spool twice).
 */
function syncCatalogOrdered(line: ReceiveLine, lines: readonly ReceiveLine[] = []): ReceiveLine {
  const ordered = catalogOrderedOf(line);
  const same =
    ordered.length === line.orderedSpools.length && ordered.every((s, i) => s.id === line.orderedSpools[i]?.id);
  if (same) return line;
  const base = { ...line, orderedSpools: ordered, markOrderedSpoolIds: [] };
  return { ...base, markOrderedSpoolIds: fillTicks(base, tickedElsewhere(lines, line.key)) };
}

/**
 * A catalog line whose GTIN is on both spool and refill boxes (formatConflict: listed for both by
 * the catalog, or marked by the owner): every box of it may be the other packaging, so a repeat scan
 * gets its own line with its own Spool / Refill switch instead of +1 on this one.
 */
export function asksEveryBox(line: Pick<ReceiveLine, "product" | "catalog">): boolean {
  if (line.product || !line.catalog) return false;
  const chosen = chosenCandidate(line);
  const relevant = chosen ? [chosen] : line.catalog.candidates;
  return relevant.some((c) => c.format === null && c.formatConflict === true);
}

// ---------------------------------------------------------------------------
// Ordered spools
// ---------------------------------------------------------------------------

function sameText(a: string | null | undefined, b: string | null | undefined): boolean {
  return (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();
}

/**
 * Why an ordered spool can't be received by this session, or null when it can. The save receives
 * a spool that is on no purchase, or on the purchase this session reuses (same vendor, case
 * ignored, and the same order number).
 */
export function orderedSpoolBlocker(
  spool: OrderedSpoolRef,
  session: { vendor: string; orderNumber: string },
): string | null {
  if (spool.purchaseId === null) return null;
  const order = spool.orderNumber?.trim() ?? "";
  if (order && order === session.orderNumber.trim() && sameText(spool.vendor, session.vendor)) return null;
  if (order) {
    return `${spool.code} is on order ${order}${spool.vendor ? ` from ${spool.vendor}` : ""}. Use that order, or untick it.`;
  }
  return `${spool.code} is on another purchase${spool.vendor ? ` from ${spool.vendor}` : ""}. Receive it from that purchase, or untick it.`;
}

/** Spools worth pre-ticking: receivable now, or on an order the owner can switch this session to. */
function pretickable(spool: OrderedSpoolRef): boolean {
  return spool.purchaseId === null || Boolean(spool.orderNumber?.trim());
}

/** Ticks pretickable ordered spools, oldest first, up to the line's quantity (skipping `taken`). */
function fillTicks(line: ReceiveLine, taken: ReadonlySet<number> = new Set()): number[] {
  const ticked = line.markOrderedSpoolIds.filter((id) => line.orderedSpools.some((s) => s.id === id));
  for (const s of line.orderedSpools) {
    if (ticked.length >= line.quantity) break;
    if (!ticked.includes(s.id) && !taken.has(s.id) && pretickable(s)) ticked.push(s.id);
  }
  return ticked;
}

/** Ordered spools ticked on the draft's other lines. */
function tickedElsewhere(lines: readonly ReceiveLine[], key: string): Set<number> {
  const out = new Set<number>();
  for (const l of lines) if (l.key !== key) for (const id of l.markOrderedSpoolIds) out.add(id);
  return out;
}

/** The order a line's ticked-but-blocked spools belong to, so the screen can offer "Use order …". */
export function suggestedOrder(
  line: ReceiveLine,
  session: { vendor: string; orderNumber: string },
): { vendor: string; orderNumber: string } | null {
  for (const id of line.markOrderedSpoolIds) {
    const s = line.orderedSpools.find((o) => o.id === id);
    if (s && s.orderNumber?.trim() && orderedSpoolBlocker(s, session)) {
      return { vendor: s.vendor ?? session.vendor, orderNumber: s.orderNumber.trim() };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Line edits (all return a new array)
// ---------------------------------------------------------------------------

export type HitOutcome =
  | { type: "added"; key: string; line: ReceiveLine }
  | { type: "incremented"; key: string; line: ReceiveLine }
  | { type: "full"; key: string; line: ReceiveLine };

function replaceLine(lines: readonly ReceiveLine[], key: string, next: ReceiveLine): ReceiveLine[] {
  return lines.map((l) => (l.key === key ? next : l));
}

/** +1 on a line (scanning the same box again), ticking the next ordered spool if there is one. */
function bump(line: ReceiveLine): ReceiveLine {
  const next = { ...line, quantity: clampQuantity(line.quantity + 1) };
  return { ...next, markOrderedSpoolIds: fillTicks(next) };
}

/** The line a scanned code belongs to: same canonical code first. */
export function findLineByCode(lines: readonly ReceiveLine[], code: string): ReceiveLine | null {
  return lines.find((l) => l.barcode?.code === code) ?? null;
}

/**
 * A known product scanned (or picked by hand when `barcode` is null). The same product again adds
 * 1 to its line; otherwise a new line with the price prefill and the oldest ordered spools ticked.
 */
export function applyProduct(
  lines: readonly ReceiveLine[],
  info: ProductInfo,
  barcode: LineBarcode | null,
  opts: { needsConfirmation?: boolean; key?: string } = {},
): { lines: ReceiveLine[]; outcome: HitOutcome } {
  const existing =
    (barcode ? findLineByCode(lines, barcode.code) : null) ??
    lines.find((l) => l.product?.id === info.product.id) ??
    null;
  if (existing && existing.product) {
    if (existing.quantity >= MAX_LINE_QUANTITY) {
      return { lines: [...lines], outcome: { type: "full", key: existing.key, line: existing } };
    }
    let next = bump(existing);
    if (barcode && !next.barcode) {
      next = {
        ...next,
        barcode,
        barcodeStatus: opts.needsConfirmation ? "unverified" : "known",
        barcodeProductId: info.product.id,
      };
    }
    return { lines: replaceLine(lines, existing.key, next), outcome: { type: "incremented", key: next.key, line: next } };
  }
  const base: ReceiveLine = {
    key: opts.key ?? newLineKey(),
    product: info.product,
    quantity: 1,
    priceText: centsToText(info.pricePaidCents),
    batchNumber: "",
    barcode,
    barcodeStatus: barcode ? (opts.needsConfirmation ? "unverified" : "known") : null,
    barcodeProductId: barcode ? info.product.id : null,
    brandGuess: null,
    suggestions: [],
    orderedSpools: info.orderedSpools,
    markOrderedSpoolIds: [],
  };
  const line = { ...base, markOrderedSpoolIds: fillTicks(base) };
  return { lines: [...lines, line], outcome: { type: "added", key: line.key, line } };
}

/**
 * +1 on the line that already has this code, without asking the server (a repeat box reads
 * instantly). Null when no line has the code. A code on both spool and refill boxes (asksEveryBox)
 * gets a new line for this box instead, copied from the last one, with its own Spool / Refill switch.
 */
export function bumpLineByCode(
  lines: readonly ReceiveLine[],
  code: string,
  opts: { key?: string } = {},
): { lines: ReceiveLine[]; outcome: HitOutcome } | null {
  const existing = findLineByCode(lines, code);
  if (!existing) return null;
  if (asksEveryBox(existing)) return addAnotherBox(lines, code, opts.key);
  if (existing.quantity >= MAX_LINE_QUANTITY) {
    return { lines: [...lines], outcome: { type: "full", key: existing.key, line: existing } };
  }
  const next = bump(existing);
  return { lines: replaceLine(lines, existing.key, next), outcome: { type: "incremented", key: next.key, line: next } };
}

/** Another box of a code on both spool and refill boxes: a new line like the last one with it. */
function addAnotherBox(lines: readonly ReceiveLine[], code: string, key?: string): { lines: ReceiveLine[]; outcome: HitOutcome } {
  const last = [...lines].reverse().find((l) => l.barcode?.code === code && l.catalog)!;
  const catalog = last.catalog!;
  const chosen = chosenCandidate(last);
  const line: ReceiveLine = {
    ...last,
    key: key ?? newLineKey(),
    quantity: 1,
    priceText: "",
    batchNumber: "",
    orderedSpools: [],
    markOrderedSpoolIds: [],
    catalog: { ...catalog, packFormat: defaultPackFormat(chosen ?? (catalog.candidates.length === 1 ? catalog.candidates[0] : null)) },
  };
  const synced = syncCatalogOrdered(line, lines);
  return { lines: [...lines, synced], outcome: { type: "added", key: synced.key, line: synced } };
}

/** An unknown code: a "needs a product" line, or +1 on the line that already has this code. */
export function applyUnknown(
  lines: readonly ReceiveLine[],
  hit: UnknownHit,
  opts: { key?: string } = {},
): { lines: ReceiveLine[]; outcome: HitOutcome } {
  const bumped = bumpLineByCode(lines, hit.barcode.code);
  if (bumped) return bumped;
  const line: ReceiveLine = {
    key: opts.key ?? newLineKey(),
    product: null,
    quantity: 1,
    priceText: "",
    batchNumber: "",
    barcode: hit.barcode,
    barcodeStatus: "learn",
    barcodeProductId: null,
    brandGuess: hit.brandGuess,
    suggestions: hit.suggestions,
    orderedSpools: [],
    markOrderedSpoolIds: [],
  };
  return { lines: [...lines, line], outcome: { type: "added", key: line.key, line } };
}

/**
 * A catalog GTIN match: a line showing the color (preset when there is only one match; several
 * wait for the owner's pick), saved as a product on Save. The same code again adds 1 to its line, except
 * a code on both spool and refill boxes: each box gets its own line (see asksEveryBox).
 */
export function applyCatalog(
  lines: readonly ReceiveLine[],
  hit: CatalogHit,
  opts: { key?: string } = {},
): { lines: ReceiveLine[]; outcome: HitOutcome } {
  const bumped = bumpLineByCode(lines, hit.barcode.code, opts);
  if (bumped) return bumped;
  const line: ReceiveLine = {
    key: opts.key ?? newLineKey(),
    product: null,
    quantity: 1,
    priceText: "",
    batchNumber: "",
    barcode: hit.barcode,
    barcodeStatus: "catalog",
    barcodeProductId: null,
    brandGuess: null,
    suggestions: [],
    orderedSpools: [],
    markOrderedSpoolIds: [],
    catalog: {
      candidates: hit.candidates,
      chosenId: hit.candidates.length === 1 ? hit.candidates[0].catalogItemId : null,
      packFormat: defaultPackFormat(hit.candidates.length === 1 ? hit.candidates[0] : null),
      ...(hit.ownedOrdered?.length ? { ownedOrdered: hit.ownedOrdered } : {}),
    },
  };
  const synced = syncCatalogOrdered(line, lines);
  return { lines: [...lines, synced], outcome: { type: "added", key: synced.key, line: synced } };
}

/** The owner picked which catalog color a line is (several matched the GTIN). */
export function chooseLineCatalog(lines: readonly ReceiveLine[], key: string, catalogItemId: number): ReceiveLine[] {
  const line = lines.find((l) => l.key === key);
  const choice = line?.catalog?.candidates.find((c) => c.catalogItemId === catalogItemId);
  if (!line?.catalog || !choice) return [...lines];
  return replaceLine(
    lines,
    key,
    syncCatalogOrdered({ ...line, catalog: { ...line.catalog, chosenId: catalogItemId, packFormat: defaultPackFormat(choice) } }, lines),
  );
}

/** Spool or refill for a catalog line whose GTIN doesn't say. */
export function setLineCatalogFormat(lines: readonly ReceiveLine[], key: string, packFormat: CatalogFormat): ReceiveLine[] {
  const line = lines.find((l) => l.key === key);
  if (!line?.catalog) return [...lines];
  return replaceLine(lines, key, syncCatalogOrdered({ ...line, catalog: { ...line.catalog, packFormat } }, lines));
}

/**
 * Sets (or changes) a line's product. A blank price takes the new product's prefill; the ordered
 * spools are the new product's. The code keeps its status: for a known code, a different product
 * means the saved mapping looks wrong, and the save reports that conflict instead of re-pointing it.
 */
export function setLineProduct(lines: readonly ReceiveLine[], key: string, info: ProductInfo): ReceiveLine[] {
  const line = lines.find((l) => l.key === key);
  if (!line) return [...lines];
  const changed = line.product?.id !== info.product.id;
  const base: ReceiveLine = {
    ...line,
    product: info.product,
    // The owner picked a product themselves instead of the catalog match: learn the code for it.
    ...(line.catalog ? { catalog: null, barcodeStatus: line.barcode ? ("learn" as const) : null } : {}),
    // What the owner typed stays; a blank price takes the product's prefill.
    priceText: line.priceText.trim() ? line.priceText : centsToText(info.pricePaidCents),
    orderedSpools: changed ? info.orderedSpools : line.orderedSpools,
    markOrderedSpoolIds: changed ? [] : line.markOrderedSpoolIds,
  };
  return replaceLine(lines, key, { ...base, markOrderedSpoolIds: fillTicks(base) });
}

export function setLineQuantity(lines: readonly ReceiveLine[], key: string, quantity: number): ReceiveLine[] {
  const line = lines.find((l) => l.key === key);
  if (!line) return [...lines];
  const q = clampQuantity(quantity);
  // Fewer spools than ticked ordered ones: untick the newest ticks.
  return replaceLine(lines, key, { ...line, quantity: q, markOrderedSpoolIds: line.markOrderedSpoolIds.slice(0, q) });
}

export function toggleOrderedSpool(lines: readonly ReceiveLine[], key: string, spoolId: number): ReceiveLine[] {
  const line = lines.find((l) => l.key === key);
  if (!line || !line.orderedSpools.some((s) => s.id === spoolId)) return [...lines];
  if (line.markOrderedSpoolIds.includes(spoolId)) {
    return replaceLine(lines, key, { ...line, markOrderedSpoolIds: line.markOrderedSpoolIds.filter((id) => id !== spoolId) });
  }
  const ids = [...line.markOrderedSpoolIds, spoolId];
  // Ticking more ordered spools than the quantity means more boxes arrived: raise it.
  return replaceLine(lines, key, { ...line, markOrderedSpoolIds: ids, quantity: Math.max(line.quantity, ids.length) });
}

export function updateLine(
  lines: readonly ReceiveLine[],
  key: string,
  patch: Partial<Pick<ReceiveLine, "priceText" | "batchNumber">>,
): ReceiveLine[] {
  const line = lines.find((l) => l.key === key);
  return line ? replaceLine(lines, key, { ...line, ...patch }) : [...lines];
}

/** "Yes, that's the product": a catalog match the owner confirmed is learned (verified) on save. */
export function confirmLineBarcode(lines: readonly ReceiveLine[], key: string): ReceiveLine[] {
  const line = lines.find((l) => l.key === key);
  if (!line || line.barcodeStatus !== "unverified") return [...lines];
  return replaceLine(lines, key, { ...line, barcodeStatus: "confirmed" });
}

export function removeLine(lines: readonly ReceiveLine[], key: string): ReceiveLine[] {
  return lines.filter((l) => l.key !== key);
}

// ---------------------------------------------------------------------------
// Money and totals
// ---------------------------------------------------------------------------

/** Error for a typed amount the save would refuse (a decimal comma, letters), else null. */
export function moneyTextError(text: string): string | null {
  if (!text.trim()) return null;
  return parseMoneyToCents(text) === null ? "Enter an amount like 24.99." : null;
}

export function previewDraftTotals(draft: Pick<ReceiveDraft, "lines" | "shippingText" | "taxText" | "discountText" | "totalText">): ReceivingTotalsPreview {
  return previewReceivingTotals(
    draft.lines.map((l) => ({ quantity: l.quantity, pricePaidCents: parseMoneyToCents(l.priceText) })),
    {
      shippingCents: parseMoneyToCents(draft.shippingText),
      taxCents: parseMoneyToCents(draft.taxText),
      discountCents: parseMoneyToCents(draft.discountText),
      totalCents: parseMoneyToCents(draft.totalText),
    },
  );
}

// ---------------------------------------------------------------------------
// Save
// ---------------------------------------------------------------------------

/** Whether the line's code goes to the save to be learned (see BarcodeStatus). */
export function shouldSendBarcode(line: ReceiveLine): boolean {
  if (!line.barcode) return false;
  if (line.barcodeStatus === "catalog") return !line.product && chosenCandidate(line) !== null;
  if (!line.product) return false;
  switch (line.barcodeStatus) {
    case "learn":
    case "confirmed":
      return true;
    case "known":
    case "unverified":
      // A different product than the code points at: the save reports the conflict (it never
      // re-points a code), so the owner learns the mapping looks wrong.
      return line.barcodeProductId !== line.product.id;
    default:
      return false;
  }
}

export interface DraftProblems {
  form: Record<string, string>;
  lines: Record<string, Record<string, string>>;
  count: number;
}

function addProblem(p: DraftProblems, key: string, field: string, message: string) {
  p.lines[key] ??= {};
  if (!(field in p.lines[key])) {
    p.lines[key][field] = message;
    p.count++;
  }
}

/** What the owner must fix before saving. The server re-checks all of it. */
export function draftProblems(draft: ReceiveDraft): DraftProblems {
  const p: DraftProblems = { form: {}, lines: {}, count: 0 };
  if (!draft.vendor.trim()) {
    p.form.vendor = "Enter the vendor.";
    p.count++;
  }
  if (draft.lines.length === 0) {
    p.form.items = "Scan at least one box.";
    p.count++;
  } else if (draft.lines.length > MAX_LINES) {
    p.form.items = `At most ${MAX_LINES} lines per delivery. Save this batch and start another.`;
    p.count++;
  }
  const total = draftSpoolCount(draft.lines);
  if (total > MAX_SESSION_SPOOLS) {
    p.form.items = `That's ${total} spools. Save at most ${MAX_SESSION_SPOOLS} at a time.`;
    p.count++;
  }
  for (const [field, text] of [
    ["shippingCents", draft.shippingText],
    ["taxCents", draft.taxText],
    ["discountCents", draft.discountText],
    ["totalCents", draft.totalText],
  ] as const) {
    const err = moneyTextError(text);
    if (err) {
      p.form[field] = err;
      p.count++;
    }
  }
  for (const line of draft.lines) {
    if (!line.product && line.catalog) {
      if (!chosenCandidate(line)) addProblem(p, line.key, "productId", "Pick which color this is.");
    } else if (!line.product) addProblem(p, line.key, "productId", "Pick the product for this code.");
    else if (line.product.archived) addProblem(p, line.key, "productId", "This product is archived. Unarchive it in the catalog, or pick another.");
    const priceErr = moneyTextError(line.priceText);
    if (priceErr) addProblem(p, line.key, "pricePaidCents", priceErr);
    for (const id of line.markOrderedSpoolIds) {
      const s = line.orderedSpools.find((o) => o.id === id);
      const blocker = s ? orderedSpoolBlocker(s, draft) : null;
      if (blocker) {
        addProblem(p, line.key, "markOrderedSpoolIds", blocker);
        break;
      }
    }
  }
  return p;
}

/** The plain object the save action hands to saveReceivingSession, and the line key per item. */
export function buildSaveInput(draft: ReceiveDraft, today: string): { input: ReceivingSessionInput; lineKeys: string[] } {
  const lines = draft.lines.filter((l) => lineReady(l));
  return {
    lineKeys: lines.map((l) => l.key),
    input: {
      vendor: draft.vendor.trim(),
      orderNumber: draft.orderNumber.trim(),
      // Today means "now" (receivedAt defaults to the save time); another day is that local midnight.
      receivedAt: draft.receivedDate && draft.receivedDate !== today ? draft.receivedDate : undefined,
      shippingCents: draft.shippingText.trim(),
      taxCents: draft.taxText.trim(),
      discountCents: draft.discountText.trim(),
      totalCents: draft.totalText.trim(),
      // Always explicit: null clears the sticky location, an id sets it.
      locationId: draft.locationId,
      items: lines.map((l) => ({
        ...(l.product
          ? { productId: l.product.id }
          : {
              catalog: {
                catalogItemId: chosenCandidate(l)!.catalogItemId,
                format: catalogPackFormat(l),
                netWeightG: chosenCandidate(l)!.netWeightG,
              },
            }),
        quantity: l.quantity,
        pricePaidCents: l.priceText.trim(),
        batchNumber: l.batchNumber.trim(),
        barcode: shouldSendBarcode(l) ? { raw: l.barcode!.raw, format: l.barcode!.format } : null,
        // A catalog line receives the ordered spools of the product its color already is.
        markOrderedSpoolIds: l.markOrderedSpoolIds,
      })),
    },
  };
}

/**
 * Splits the save's field errors: "items.3.quantity" goes to line 3 of the submitted lines (as
 * "quantity"), everything else stays on the form ("vendor", "shippingCents", "items").
 */
export function mapSaveErrors(
  fieldErrors: Record<string, string> | undefined,
  lineKeys: readonly string[],
): { form: Record<string, string>; lines: Record<string, Record<string, string>> } {
  const out = { form: {} as Record<string, string>, lines: {} as Record<string, Record<string, string>> };
  for (const [path, message] of Object.entries(fieldErrors ?? {})) {
    const m = /^items\.(\d+)(?:\.([A-Za-z]+))?/.exec(path);
    const key = m ? lineKeys[Number(m[1])] : undefined;
    if (m && key) {
      const field = m[2] ?? "_line";
      out.lines[key] ??= {};
      if (!(field in out.lines[key])) out.lines[key][field] = message.replace(/^Line \d+: /, "");
    } else {
      const field = path.split(".")[0] || "_form";
      if (!(field in out.form)) out.form[field] = message;
    }
  }
  return out;
}

/** Short feedback for a read: shown as the overlay caption, or a toast for wedge / typed codes. */
export function hitMessage(outcome: HitOutcome): string {
  const { line } = outcome;
  const chosen = chosenCandidate(line);
  const named = line.product ?? chosen;
  const name = named ? shortName(named) : `New code ${line.barcode?.display ?? ""}`.trim();
  switch (outcome.type) {
    case "full":
      return `${name} already has ${MAX_LINE_QUANTITY}`;
    case "incremented":
      return `${name} ×${line.quantity}`;
    case "added":
      if (named && asksEveryBox(line)) return `Added ${name}: set Spool or Refill`;
      if (named) return `Added ${name}`;
      return line.catalog ? `${name}: pick which color after scanning` : `${name}: pick its product after scanning`;
  }
}

/** What the screen shows after a save (built by the save action from saveReceivingSession's result). */
export interface ReceiveSummary {
  purchaseId: number;
  purchaseReused: boolean;
  vendor: string;
  orderNumber: string | null;
  /** This delivery's lines and fees (not the whole order when it was reused). */
  totalCents: number | null;
  currency: string;
  received: number;
  created: number;
  spools: {
    id: number;
    code: string;
    label: string;
    colorName: string;
    storeHex: string | null;
    colorHexes: string[];
    picture: PictureRef | null;
    format: "spool" | "refill" | "bulk";
    /** Was "ordered" and is now in stock (vs. created new). */
    fromOrder: boolean;
  }[];
  barcodes: {
    display: string;
    outcome: "learned" | "confirmed" | "conflict" | "skipped";
    message: string | null;
    productLabel: string;
  }[];
}

/** "/labels?ids=12,13,14" for the spools just received. */
export function labelsHref(spoolIds: readonly number[]): string {
  return `/labels?ids=${spoolIds.join(",")}`;
}

// ---------------------------------------------------------------------------
// Stored draft (sessionStorage)
// ---------------------------------------------------------------------------

const text = (max: number) => z.string().max(max).catch("");
const productSchema = z.object({
  id: z.number().int().positive(),
  label: z.string().max(400),
  brandName: z.string().max(200),
  line: z.string().max(200).nullable(),
  material: z.string().max(200),
  colorName: z.string().max(200),
  storeHex: z.string().max(16).nullable(),
  colorHexes: z.array(z.string().max(16)).max(16),
  netWeightG: z.number(),
  archived: z.boolean().optional(),
  picture: z
    .object({
      key: z.string().max(64),
      source: z.enum(["own", "official"]),
      width: z.number().nullable(),
      height: z.number().nullable(),
    })
    .nullable()
    .optional()
    .catch(undefined),
  format: z.enum(["spool", "refill", "bulk"]).optional().catch(undefined),
});
const orderedSchema = z.object({
  id: z.number().int().positive(),
  code: z.string().max(40),
  purchaseId: z.number().int().positive().nullable(),
  vendor: z.string().max(200).nullable(),
  orderNumber: z.string().max(200).nullable(),
});
const ownedSchema = z.object({
  productId: z.number().int().positive(),
  archived: z.boolean(),
  orderedSpools: z
    .array(
      z.object({
        id: z.number().int().positive(),
        code: z.string().max(40),
        orderedAt: z.number().nullable(),
        pricePaidCents: z.number().nullable(),
      }),
    )
    .max(MAX_LINE_QUANTITY),
});
const barcodeSchema = z.object({
  raw: z.string().min(1).max(512),
  format: z.string().max(40).nullable(),
  code: z.string().min(1).max(512),
  display: z.string().max(512),
  invalidCheckDigit: z.boolean().optional(),
});
const catalogChoiceSchema = z.object({
  catalogItemId: z.number().int().positive(),
  source: z.enum(CATALOG_SOURCES),
  gtinSource: z.enum(CATALOG_SOURCES),
  brandName: z.string().max(200),
  line: z.string().max(200).nullable(),
  material: z.string().max(200),
  colorName: z.string().max(200),
  hex: z.string().max(16).nullable(),
  hexes: z.array(z.string().max(16)).max(16),
  makerCode: z.string().max(60).nullable(),
  format: z.enum(["spool", "refill"]).nullable(),
  formatConflict: z.boolean().optional(),
  markedBoth: z.boolean().optional(),
  netWeightG: z.number().positive(),
  diameterMm: z.number().nullable(),
  inCatalog: z.boolean(),
  owned: z
    .object({ spool: ownedSchema.nullable(), refill: ownedSchema.nullable() })
    .optional(),
});
const lineCatalogSchema = z.object({
  candidates: z.array(catalogChoiceSchema).min(1).max(20),
  chosenId: z.number().int().positive().nullable(),
  packFormat: z.enum(["spool", "refill"]).catch("spool"),
  ownedOrdered: z
    .array(
      z.object({
        catalogItemId: z.number().int().positive(),
        format: z.enum(["spool", "refill"]),
        orderedSpools: z.array(orderedSchema).max(MAX_LINE_QUANTITY),
      }),
    )
    .max(40)
    .optional(),
});
const lineSchema = z.object({
  key: z.string().min(1).max(64),
  product: productSchema.nullable(),
  quantity: z.number().int().min(1).max(MAX_LINE_QUANTITY),
  priceText: text(40),
  batchNumber: text(120),
  barcode: barcodeSchema.nullable(),
  barcodeStatus: z.enum(["known", "unverified", "confirmed", "learn", "catalog"]).nullable(),
  barcodeProductId: z.number().int().positive().nullable(),
  brandGuess: z.string().max(200).nullable(),
  suggestions: z.array(productSchema).max(10),
  orderedSpools: z.array(orderedSchema).max(MAX_LINE_QUANTITY),
  markOrderedSpoolIds: z.array(z.number().int().positive()).max(MAX_LINE_QUANTITY),
  catalog: lineCatalogSchema.nullable().optional(),
});
const draftSchema = z.object({
  v: z.literal(1),
  vendor: text(120),
  orderNumber: text(120),
  receivedDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .catch(""),
  shippingText: text(40),
  taxText: text(40),
  discountText: text(40),
  totalText: text(40),
  locationId: z.number().int().positive().nullable().catch(null),
  lines: z.array(z.unknown()).max(MAX_LINES * 2),
});

/**
 * A stored draft, or null when it's missing or unreadable. A malformed line is dropped rather than
 * losing the whole list.
 */
export function parseStoredDraft(raw: string | null | undefined): ReceiveDraft | null {
  if (!raw) return null;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = draftSchema.safeParse(json);
  if (!parsed.success) return null;
  const lines: ReceiveLine[] = [];
  for (const candidate of parsed.data.lines) {
    const line = lineSchema.safeParse(candidate);
    if (line.success) lines.push(line.data);
  }
  return { ...parsed.data, lines };
}

// ---------------------------------------------------------------------------
// Catalog picker results
// ---------------------------------------------------------------------------

/**
 * A slim line product for a cascade-picker result (the owner's product, or a catalog color just
 * materialized into one), used until the server's product info arrives (or when it can't).
 */
export function lineProductFromPick(
  productId: number,
  pick: {
    brandName: string;
    line: string | null;
    material: string;
    colorName: string;
    hex: string | null;
  } & ({ kind: "product"; netWeightG: number } | { kind: "catalog"; defaultNetWeightG: number | null }),
  netWeightG?: number | null,
): LineProduct {
  const m = /^#?([0-9a-f]{6})/i.exec(pick.hex ?? "");
  const storeHex = m ? `#${m[1].toUpperCase()}` : null;
  return {
    id: productId,
    label: [pick.brandName, pick.line?.trim() || pick.material, pick.colorName].filter(Boolean).join(" "),
    brandName: pick.brandName,
    line: pick.line,
    material: pick.material,
    colorName: pick.colorName,
    storeHex,
    colorHexes: storeHex ? [storeHex] : [],
    netWeightG: pick.kind === "product" ? pick.netWeightG : (netWeightG ?? pick.defaultNetWeightG ?? 1000),
  };
}
