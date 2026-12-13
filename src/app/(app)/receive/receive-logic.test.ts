import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { barcodes, spools } from "@/db/schema/inventory";
import { bambuJadeWhite, polymakerTeal } from "@/lib/inventory/__tests__/fixtures";
import { createLocation } from "@/lib/inventory/locations";
import { createPurchase } from "@/lib/inventory/purchases";
import { getStickyDefaults } from "@/lib/inventory/settings";
import { createSpools } from "@/lib/inventory/spools";
import { MAX_RECEIVING_ITEMS, MAX_RECEIVING_QUANTITY, MAX_RECEIVING_SPOOLS, saveReceivingSession } from "@/lib/receiving/session";
import { resolveScan } from "@/lib/scan/resolve";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { buildSummary, productInfo, toLineProduct, toOrderedRefs } from "./data";
import {
  MAX_LINE_QUANTITY,
  MAX_LINES,
  MAX_SESSION_SPOOLS,
  applyProduct,
  applyUnknown,
  buildSaveInput,
  bumpLineByCode,
  centsToText,
  confirmLineBarcode,
  draftProblems,
  emptyDraft,
  hitMessage,
  labelsHref,
  mapSaveErrors,
  moneyTextError,
  orderedSpoolBlocker,
  parseStoredDraft,
  previewDraftTotals,
  removeLine,
  scanCaption,
  setLineProduct,
  setLineQuantity,
  shouldSendBarcode,
  suggestedOrder,
  toggleOrderedSpool,
  updateLine,
  type LineBarcode,
  type LineProduct,
  type OrderedSpoolRef,
  type ProductInfo,
  type ReceiveDraft,
} from "./receive-logic";

const DEFAULTS = { vendor: "Bambu Lab store", locationId: null, today: "2026-12-12" };

const jade: LineProduct = {
  id: 1,
  label: "Bambu Lab PLA Basic Jade White",
  brandName: "Bambu Lab",
  line: "PLA Basic",
  material: "PLA",
  colorName: "Jade White",
  storeHex: "#FFFFFF",
  colorHexes: [],
  netWeightG: 1000,
};
const teal: LineProduct = {
  id: 2,
  label: "Polymaker PLA Teal",
  brandName: "Polymaker",
  line: null,
  material: "PLA",
  colorName: "Teal",
  storeHex: null,
  colorHexes: [],
  netWeightG: 1000,
};

const ean: LineBarcode = { raw: "6975337031234", format: "EAN13", code: "6975337031234", display: "6975337031234" };
const upc: LineBarcode = { raw: "0212345678909", format: "EAN13", code: "0212345678909", display: "212345678909" };

function ordered(id: number, extra: Partial<OrderedSpoolRef> = {}): OrderedSpoolRef {
  return { id, code: `S-${String(id).padStart(4, "0")}`, purchaseId: null, vendor: null, orderNumber: null, ...extra };
}

function info(product: LineProduct, extra: Partial<ProductInfo> = {}): ProductInfo {
  return { product, pricePaidCents: 1999, orderedSpools: [], ...extra };
}

function draftWith(lines: ReceiveDraft["lines"], extra: Partial<ReceiveDraft> = {}): ReceiveDraft {
  return { ...emptyDraft(DEFAULTS), lines, ...extra };
}

describe("limits", () => {
  it("match the receiving service", () => {
    expect(MAX_LINE_QUANTITY).toBe(MAX_RECEIVING_QUANTITY);
    expect(MAX_LINES).toBe(MAX_RECEIVING_ITEMS);
    expect(MAX_SESSION_SPOOLS).toBe(MAX_RECEIVING_SPOOLS);
  });
});

describe("scanning into the list", () => {
  it("adds a known product with the last price and its oldest ordered spool ticked", () => {
    const { lines, outcome } = applyProduct([], info(jade, { orderedSpools: [ordered(5), ordered(6)] }), ean);
    expect(outcome.type).toBe("added");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      product: jade,
      quantity: 1,
      priceText: "19.99",
      barcode: ean,
      barcodeStatus: "known",
      barcodeProductId: 1,
      markOrderedSpoolIds: [5],
    });
    expect(hitMessage(outcome)).toBe("Added PLA Basic Jade White");
  });

  it("adds 1 for the same box again and ticks the next ordered spool", () => {
    const first = applyProduct([], info(jade, { orderedSpools: [ordered(5), ordered(6)] }), ean);
    const again = bumpLineByCode(first.lines, ean.code)!;
    expect(again.outcome.type).toBe("incremented");
    expect(again.lines).toHaveLength(1);
    expect(again.lines[0].quantity).toBe(2);
    expect(again.lines[0].markOrderedSpoolIds).toEqual([5, 6]);
    expect(hitMessage(again.outcome)).toBe("PLA Basic Jade White ×2");
    // A third box: nothing left on order, so it will be created new.
    const third = bumpLineByCode(again.lines, ean.code)!;
    expect(third.lines[0].quantity).toBe(3);
    expect(third.lines[0].markOrderedSpoolIds).toEqual([5, 6]);
  });

  it("merges the same product picked by hand into the scanned line", () => {
    const scanned = applyProduct([], info(jade), ean);
    const manual = applyProduct(scanned.lines, info(jade), null);
    expect(manual.lines).toHaveLength(1);
    expect(manual.lines[0].quantity).toBe(2);
  });

  it("keeps different products on separate lines", () => {
    const a = applyProduct([], info(jade), ean);
    const b = applyProduct(a.lines, info(teal, { pricePaidCents: null }), upc);
    expect(b.lines.map((l) => l.product?.id)).toEqual([1, 2]);
    expect(b.lines[1].priceText).toBe("");
  });

  it("stops at the per-line cap", () => {
    let lines = applyProduct([], info(jade), ean).lines;
    lines = setLineQuantity(lines, lines[0].key, MAX_LINE_QUANTITY);
    const r = bumpLineByCode(lines, ean.code)!;
    expect(r.outcome.type).toBe("full");
    expect(r.lines[0].quantity).toBe(MAX_LINE_QUANTITY);
  });

  it("returns null for a code no line has", () => {
    expect(bumpLineByCode([], ean.code)).toBeNull();
  });

  it("does not pre-tick a spool on a purchase without an order number (it can't be received here)", () => {
    const { lines } = applyProduct([], info(jade, { orderedSpools: [ordered(5, { purchaseId: 9, vendor: "Amazon" }), ordered(6)] }), ean);
    expect(lines[0].markOrderedSpoolIds).toEqual([6]);
  });

  it("marks a seeded, unconfirmed match until Robin confirms it", () => {
    let lines = applyProduct([], info(jade), ean, { needsConfirmation: true }).lines;
    expect(lines[0].barcodeStatus).toBe("unverified");
    expect(shouldSendBarcode(lines[0])).toBe(false);
    lines = confirmLineBarcode(lines, lines[0].key);
    expect(lines[0].barcodeStatus).toBe("confirmed");
    expect(shouldSendBarcode(lines[0])).toBe(true);
  });
});

describe("unknown codes (third-party first-class)", () => {
  it("adds a needs-a-product line, then +1 for the same code", () => {
    const hit = { barcode: upc, brandGuess: "Polymaker", suggestions: [teal] };
    const a = applyUnknown([], hit);
    expect(a.lines[0]).toMatchObject({ product: null, barcodeStatus: "learn", brandGuess: "Polymaker" });
    expect(hitMessage(a.outcome)).toBe("New code 212345678909: pick its product after scanning");
    const b = applyUnknown(a.lines, hit);
    expect(b.lines).toHaveLength(1);
    expect(b.lines[0].quantity).toBe(2);
    expect(hitMessage(b.outcome)).toBe("New code 212345678909 ×2");
  });

  it("learns the code once a product is picked, with its price prefill", () => {
    const a = applyUnknown([], { barcode: upc, brandGuess: null, suggestions: [] });
    const lines = setLineProduct(a.lines, a.lines[0].key, info(teal, { pricePaidCents: 2499 }));
    expect(lines[0]).toMatchObject({ product: teal, priceText: "24.99" });
    expect(shouldSendBarcode(lines[0])).toBe(true);
  });

  it("keeps a typed price when the product changes", () => {
    let lines = applyUnknown([], { barcode: upc, brandGuess: null, suggestions: [] }).lines;
    lines = updateLine(lines, lines[0].key, { priceText: "21.00" });
    lines = setLineProduct(lines, lines[0].key, info(teal, { pricePaidCents: 2499 }));
    expect(lines[0].priceText).toBe("21.00");
  });

  it("reports a known code moved to another product (the save flags the conflict, never re-points it)", () => {
    let lines = applyProduct([], info(jade), ean).lines;
    expect(shouldSendBarcode(lines[0])).toBe(false);
    lines = setLineProduct(lines, lines[0].key, info(teal));
    expect(shouldSendBarcode(lines[0])).toBe(true);
  });
});

describe("line edits", () => {
  it("untick the newest ordered spools when the quantity drops", () => {
    let lines = applyProduct([], info(jade, { orderedSpools: [ordered(5), ordered(6), ordered(7)] }), ean).lines;
    lines = setLineQuantity(lines, lines[0].key, 3);
    // Raising the quantity by hand doesn't tick more; scanning does.
    expect(lines[0].markOrderedSpoolIds).toEqual([5]);
    lines = toggleOrderedSpool(lines, lines[0].key, 6);
    lines = toggleOrderedSpool(lines, lines[0].key, 7);
    expect(lines[0].markOrderedSpoolIds).toEqual([5, 6, 7]);
    lines = setLineQuantity(lines, lines[0].key, 1);
    expect(lines[0].markOrderedSpoolIds).toEqual([5]);
  });

  it("raise the quantity when more ordered spools are ticked than boxes counted", () => {
    let lines = applyProduct([], info(jade, { orderedSpools: [ordered(5), ordered(6)] }), ean).lines;
    lines = toggleOrderedSpool(lines, lines[0].key, 6);
    expect(lines[0].quantity).toBe(2);
    lines = toggleOrderedSpool(lines, lines[0].key, 5);
    expect(lines[0].markOrderedSpoolIds).toEqual([6]);
    expect(lines[0].quantity).toBe(2);
  });

  it("ignore spools that aren't the line's", () => {
    const lines = applyProduct([], info(jade), ean).lines;
    expect(toggleOrderedSpool(lines, lines[0].key, 99)[0].markOrderedSpoolIds).toEqual([]);
  });

  it("remove a line", () => {
    const lines = applyProduct([], info(jade), ean).lines;
    expect(removeLine(lines, lines[0].key)).toEqual([]);
  });

  it("clamp typed quantities", () => {
    const lines = applyProduct([], info(jade), ean).lines;
    expect(setLineQuantity(lines, lines[0].key, 0)[0].quantity).toBe(1);
    expect(setLineQuantity(lines, lines[0].key, 1000)[0].quantity).toBe(MAX_LINE_QUANTITY);
  });
});

describe("ordered spools on another order", () => {
  const onOrder = ordered(5, { purchaseId: 3, vendor: "Bambu Lab store", orderNumber: "US-1001" });

  it("are receivable only with that vendor and order number", () => {
    expect(orderedSpoolBlocker(ordered(4), { vendor: "Anyone", orderNumber: "" })).toBeNull();
    expect(orderedSpoolBlocker(onOrder, { vendor: "bambu lab STORE", orderNumber: " US-1001 " })).toBeNull();
    expect(orderedSpoolBlocker(onOrder, { vendor: "Bambu Lab store", orderNumber: "" })).toMatch(/S-0005 is on order US-1001/);
    expect(orderedSpoolBlocker(onOrder, { vendor: "Amazon", orderNumber: "US-1001" })).toMatch(/on order US-1001/);
    expect(orderedSpoolBlocker(ordered(6, { purchaseId: 4 }), { vendor: "X", orderNumber: "" })).toMatch(/another purchase/);
  });

  it("offer to switch the session to that order, and block the save until then", () => {
    const lines = applyProduct([], info(jade, { orderedSpools: [onOrder] }), ean).lines;
    const draft = draftWith(lines);
    expect(suggestedOrder(lines[0], draft)).toEqual({ vendor: "Bambu Lab store", orderNumber: "US-1001" });
    expect(draftProblems(draft).lines[lines[0].key]?.markOrderedSpoolIds).toMatch(/US-1001/);
    const switched = { ...draft, orderNumber: "US-1001" };
    expect(suggestedOrder(lines[0], switched)).toBeNull();
    expect(draftProblems(switched).count).toBe(0);
  });
});

describe("draft problems", () => {
  it("need a vendor and at least one box", () => {
    const p = draftProblems(draftWith([], { vendor: " " }));
    expect(p.form).toEqual({ vendor: "Enter the vendor.", items: "Scan at least one box." });
  });

  it("flag codes without a product, archived products and unreadable amounts", () => {
    const unknown = applyUnknown([], { barcode: upc, brandGuess: null, suggestions: [] }).lines;
    const archived = applyProduct(unknown, info({ ...jade, archived: true }), ean).lines;
    const priced = updateLine(archived, archived[1].key, { priceText: "24,99" });
    const p = draftProblems(draftWith(priced, { shippingText: "abc" }));
    expect(p.lines[priced[0].key].productId).toMatch(/Pick the product/);
    expect(p.lines[priced[1].key].productId).toMatch(/archived/);
    expect(p.lines[priced[1].key].pricePaidCents).toBe("Enter an amount like 24.99.");
    expect(p.form.shippingCents).toBe("Enter an amount like 24.99.");
  });

  it("accept a clean draft", () => {
    expect(draftProblems(draftWith(applyProduct([], info(jade), ean).lines)).count).toBe(0);
  });
});

describe("money", () => {
  it("formats and checks amounts", () => {
    expect(centsToText(1999)).toBe("19.99");
    expect(centsToText(null)).toBe("");
    expect(moneyTextError("")).toBeNull();
    expect(moneyTextError("$24.99")).toBeNull();
    expect(moneyTextError("24,99")).not.toBeNull();
  });

  it("previews totals with the receipt total's difference as a hint", () => {
    let lines = applyProduct([], info(jade), ean).lines;
    lines = setLineQuantity(lines, lines[0].key, 3);
    lines = applyProduct(lines, info(teal, { pricePaidCents: null }), upc).lines;
    const preview = previewDraftTotals(draftWith(lines, { shippingText: "4.99", taxText: "3.12", discountText: "1", totalText: "70" }));
    expect(preview).toMatchObject({
      spoolCount: 4,
      unpricedSpoolCount: 1,
      subtotalCents: 5997,
      computedTotalCents: 5997 + 499 + 312 - 100,
      totalCents: 7000,
      totalSource: "entered",
      differenceCents: 7000 - (5997 + 499 + 312 - 100),
    });
  });
});

describe("save payload and errors", () => {
  it("sends today as 'now', another day as that date, and the location explicitly", () => {
    const lines = applyProduct([], info(jade), ean).lines;
    expect(buildSaveInput(draftWith(lines), "2026-12-12").input).toMatchObject({ receivedAt: undefined, locationId: null });
    expect(buildSaveInput(draftWith(lines, { receivedDate: "2026-12-10", locationId: 4 }), "2026-12-12").input).toMatchObject({
      receivedAt: "2026-12-10",
      locationId: 4,
    });
  });

  it("maps item errors onto the submitted lines", () => {
    const keys = ["a", "b"];
    expect(
      mapSaveErrors(
        { "items.1.quantity": "Line 2: At least 1.", "items.0": "Line 1: bad", vendor: "Vendor is required.", "items.7.x": "?" },
        keys,
      ),
    ).toEqual({
      form: { vendor: "Vendor is required.", items: "?" },
      lines: { b: { quantity: "At least 1." }, a: { _line: "bad" } },
    });
  });

  it("builds caption and labels links", () => {
    const lines = setLineQuantity(applyProduct([], info(jade), ean).lines, applyProduct([], info(jade), ean).lines[0].key, 1);
    expect(scanCaption([])).toBe("Receiving — 0 items");
    expect(scanCaption(lines, "Added X")).toBe("Receiving — 1 item · Added X");
    expect(labelsHref([12, 13, 14])).toBe("/labels?ids=12,13,14");
  });
});

describe("stored draft", () => {
  it("round-trips and drops a malformed line", () => {
    const lines = applyProduct([], info(jade, { orderedSpools: [ordered(5)] }), ean).lines;
    const draft = draftWith(lines, { orderNumber: "US-1", shippingText: "4.99", locationId: 3 });
    expect(parseStoredDraft(JSON.stringify(draft))).toEqual(draft);
    const broken = JSON.parse(JSON.stringify(draft));
    broken.lines.push({ key: "x", quantity: "lots" });
    expect(parseStoredDraft(JSON.stringify(broken))?.lines).toHaveLength(1);
  });

  it("ignores garbage and other versions", () => {
    expect(parseStoredDraft(null)).toBeNull();
    expect(parseStoredDraft("{nope")).toBeNull();
    expect(parseStoredDraft(JSON.stringify({ v: 2, lines: [] }))).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Against the real services: what the screen sends is what saveReceivingSession accepts.
// ---------------------------------------------------------------------------

describe("screen payload against the receiving service", () => {
  let t: TestDb;
  beforeEach(() => {
    t = openTestDb();
  });
  afterEach(() => t.close());
  const NOW = new Date("2026-12-12T15:00:00Z");

  it("receives ordered spools, creates the rest, and learns an unknown third-party UPC-A", () => {
    const jadeRow = bambuJadeWhite(t.db);
    const { product: tealRow } = polymakerTeal(t.db);
    const shelf = createLocation(t.db, { name: "Shelf A", type: "shelf" });
    const order = createPurchase(t.db, { vendor: "Bambu Lab store", orderNumber: "US-1001" });
    const onOrder = createSpools(t.db, { productId: jadeRow.id, quantity: 2, status: "ordered", purchaseId: order.id });

    // Known product picked by hand: price prefill and ordered spools from the server helpers.
    const jadeInfo = productInfo(t.db, jadeRow.id)!;
    expect(jadeInfo.orderedSpools.map((s) => s.id)).toEqual(onOrder.map((s) => s.id));
    expect(jadeInfo.orderedSpools[0]).toMatchObject({ vendor: "Bambu Lab store", orderNumber: "US-1001" });
    let lines = applyProduct([], jadeInfo, null).lines;
    lines = setLineQuantity(lines, lines[0].key, 3);
    lines = toggleOrderedSpool(lines, lines[0].key, onOrder[1].id);
    lines = updateLine(lines, lines[0].key, { priceText: "19.99", batchNumber: "A12" });

    // Unknown UPC-A (decoder reports it as a 13-digit EAN13).
    const unknown = resolveScan(t.db, "0212345678909", "EAN13", { appOrigin: "https://spoolroom.test" }, NOW);
    expect(unknown.kind).toBe("unknown");
    if (unknown.kind !== "unknown") return;
    lines = applyUnknown(lines, {
      barcode: { raw: "0212345678909", format: "EAN13", code: unknown.code, display: unknown.display },
      brandGuess: null,
      suggestions: [],
    }).lines;
    lines = setLineProduct(lines, lines[1].key, productInfo(t.db, tealRow.id)!);

    const draft = draftWith(lines, { orderNumber: "US-1001", shippingText: "4.99", locationId: shelf.id });
    expect(draftProblems(draft).count).toBe(0);
    const { input } = buildSaveInput(draft, "2026-12-12");
    const result = saveReceivingSession(t.db, input, NOW);

    expect(result.purchaseReused).toBe(true);
    expect(result.counts).toMatchObject({ received: 2, created: 2, barcodesLearned: 1, barcodeConflicts: 0 });
    const received = t.db.select().from(spools).where(eq(spools.purchaseId, order.id)).all();
    expect(received.every((s) => s.status === "sealed" && s.locationId === shelf.id)).toBe(true);
    expect(received.filter((s) => s.productId === jadeRow.id).map((s) => s.batchNumber)).toEqual(["A12", "A12", "A12"]);
    expect(t.db.select().from(barcodes).all()).toHaveLength(1);
    expect(getStickyDefaults(t.db)).toMatchObject({ vendor: "Bambu Lab store", locationId: shelf.id });

    // The learned code is instant next time.
    const again = resolveScan(t.db, "212345678909", null, { appOrigin: "https://spoolroom.test" }, NOW);
    expect(again.kind).toBe("known");
    if (again.kind === "known") expect(again.product.id).toBe(tealRow.id);

    const summary = buildSummary(t.db, result);
    expect(summary.spools).toHaveLength(4);
    expect(summary.spools.filter((s) => s.fromOrder)).toHaveLength(2);
    expect(summary.barcodes).toEqual([
      { display: "212345678909", outcome: "learned", message: null, productLabel: expect.stringContaining("Teal") },
    ]);
  });

  it("maps refs for scanned ordered spools and flags archived products", () => {
    const jadeRow = bambuJadeWhite(t.db);
    const [s] = createSpools(t.db, { productId: jadeRow.id, quantity: 1, status: "ordered" });
    const known = resolveScan(t.db, "S-9999", null, { appOrigin: "" }, NOW);
    expect(known.kind).toBe("spool_not_found");
    expect(toOrderedRefs(t.db, [])).toEqual([]);
    expect(productInfo(t.db, jadeRow.id)!.orderedSpools).toEqual([
      { id: s.id, code: s.code, purchaseId: null, vendor: null, orderNumber: null },
    ]);
    expect(productInfo(t.db, 9999)).toBeNull();
    expect(toLineProduct({ ...jade, bambuColorCode: null, searchText: "" }, true).archived).toBe(true);
  });
});
