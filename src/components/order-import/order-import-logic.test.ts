// The order review's pure state: preselection, line states, totals and the save payload.
import { describe, expect, it } from "vitest";
import type { LabelCandidate } from "@/lib/label-photo/types";
import type { OrderLineResult, OrderReadResult } from "@/lib/order-import/types";
import {
  buildSavePayload,
  centsText,
  draftFromResult,
  draftTotals,
  lineState,
  lineTotalCents,
  orderImportBlock,
  readSummary,
  selectionFromCandidate,
  spoolCount,
  unresolvedLines,
} from "./order-import-logic";

const catalogTeal: LabelCandidate = {
  kind: "catalog",
  catalogItemId: 11,
  source: "bambustudio",
  brandName: "Bambu Lab",
  line: "PLA Basic",
  material: "PLA",
  colorName: "Test Teal",
  hex: "#12A4B6",
  makerCode: "99101",
  defaultNetWeightG: 1000,
  matchReason: "Color code 99101 matches",
};
const productLime: LabelCandidate = {
  kind: "product",
  productId: 5,
  brandName: "Testbrand",
  line: "Testline PLA",
  material: "PLA",
  colorName: "Lime Testcolor",
  hex: "#7FD13B",
  makerCode: null,
  format: "spool",
  netWeightG: 750,
  matchReason: "Your product. Brand, line and color match",
};

function line(over: Partial<OrderLineResult> = {}): OrderLineResult {
  return {
    title: "PLA Basic Test Teal",
    isFilament: true,
    brand: "Bambu Lab",
    line: "PLA Basic",
    material: "PLA",
    colorName: "Test Teal",
    colorCode: "99101",
    variant: "refill",
    netWeightG: null,
    diameterMm: null,
    quantity: 2,
    unitPriceCents: 1599,
    lineTotalCents: 3198,
    confidence: 0.9,
    match: { level: "high", candidates: [catalogTeal], note: null },
    ...over,
  };
}

function result(lines: OrderLineResult[]): OrderReadResult {
  return {
    header: {
      vendor: "Bambu Lab US Store",
      orderNumber: "US-1",
      orderDate: null,
      currency: null,
      subtotalCents: null,
      shippingCents: 599,
      taxCents: 250,
      discountCents: null,
      totalCents: 3198 + 599 + 250,
      confidence: 0.9,
    },
    lines,
    duplicate: null,
    model: "claude-opus-5-5",
    estCostCents: 4.4,
  };
}

const defaults = { currency: "USD", today: "2026-12-12" };

describe("draftFromResult", () => {
  it("preselects high and check matches, leaves none unmatched, skips non-filament lines", () => {
    const d = draftFromResult(
      result([
        line(),
        line({ match: { level: "check", candidates: [productLime], note: null } }),
        line({ match: { level: "none", candidates: [catalogTeal], note: "No close match." } }),
        line({ isFilament: false, match: { level: "none", candidates: [], note: null } }),
      ]),
      defaults,
    );
    expect(d.lines.map((l) => lineState(l))).toEqual(["matched", "check", "unmatched", "skipped"]);
    // A catalog color takes the line's packaging; the weight falls back to the catalog default.
    expect(d.lines[0].selection).toMatchObject({ kind: "catalog", catalogItemId: 11, format: "refill", netWeightG: 1000 });
    expect(d.lines[1].selection).toMatchObject({ kind: "product", productId: 5 });
    expect(d.header).toMatchObject({ orderDate: "2026-12-12", currency: "USD", shipping: "5.99", total: "40.47" });
    expect(unresolvedLines(d)).toHaveLength(1);
    expect(spoolCount(d)).toBe(6);
  });

  it("a missing quantity starts at 1", () => {
    expect(draftFromResult(result([line({ quantity: null })]), defaults).lines[0].quantity).toBe("1");
  });
});

describe("totals and payload", () => {
  it("a skipped line (a build plate) still counts toward the order total", () => {
    const d = draftFromResult(result([line(), line({ isFilament: false, unitPriceCents: 3999, lineTotalCents: 3999, quantity: 1 })]), defaults);
    d.header.total = "80.46";
    expect(d.lines[1].skip).toBe(true);
    expect(draftTotals(d)).toMatchObject({ ok: true, computedCents: 8046 });
  });

  it("adds lines + shipping + tax and compares with the total", () => {
    const d = draftFromResult(result([line()]), defaults);
    expect(draftTotals(d)).toMatchObject({ ok: true, differenceCents: 0 });
    const changed = { ...d, lines: [{ ...d.lines[0], quantity: "3" }] };
    expect(draftTotals(changed)).toMatchObject({ ok: false, differenceCents: 1599 });
    expect(lineTotalCents({ quantity: "3", unitPrice: "15.99" })).toBe(4797);
    expect(lineTotalCents({ quantity: "x", unitPrice: "15.99" })).toBeNull();
  });

  it("builds the server payload: catalog vs product lines, skipped lines left out", () => {
    const d = draftFromResult(
      result([line(), line({ match: { level: "high", candidates: [productLime], note: null }, unitPriceCents: 2150 }), line({ isFilament: false })]),
      defaults,
    );
    const r = buildSavePayload(d);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.payload).toMatchObject({ vendor: "Bambu Lab US Store", orderNumber: "US-1", orderedAt: "2026-12-12", currency: "USD", shippingCents: 599 });
    expect(r.payload.lines).toEqual([
      { catalog: { catalogItemId: 11, format: "refill", netWeightG: 1000 }, quantity: 2, unitPriceCents: 1599 },
      { productId: 5, quantity: 2, unitPriceCents: 2150 },
    ]);
  });

  it("refuses unmatched lines, bad numbers, and an all-skipped order", () => {
    const d = draftFromResult(result([line({ match: { level: "none", candidates: [], note: null } })]), defaults);
    expect(buildSavePayload(d)).toMatchObject({ ok: false, errors: { "line.0": expect.any(String) } });
    const bad = draftFromResult(result([line()]), defaults);
    bad.lines[0].quantity = "0";
    bad.header.shipping = "5,99";
    expect(buildSavePayload(bad)).toMatchObject({ ok: false, errors: { "line.0.quantity": expect.any(String), shipping: expect.any(String) } });
    const skipped = draftFromResult(result([line()]), defaults);
    skipped.lines[0].skip = true;
    expect(buildSavePayload(skipped)).toMatchObject({ ok: false, message: expect.stringMatching(/at least one line/) });
  });
});

describe("helpers", () => {
  it("formats cents and summaries", () => {
    expect(centsText(1999)).toBe("19.99");
    expect(centsText(null)).toBe("");
    expect(readSummary(line({ netWeightG: 1000 }))).toBe("Bambu Lab · PLA Basic · Test Teal · 99101 · refill · 1 kg");
  });

  it("a chosen selection is matched; a product candidate keeps its product", () => {
    expect(selectionFromCandidate(productLime, { variant: "refill", netWeightG: null })).toMatchObject({ kind: "product", productId: 5 });
  });

  it("explains a blocked import", () => {
    const s = { configured: true, enabled: true, capCents: 5000, spentCents: 4990, resetsAt: Date.UTC(2027, 0, 1) };
    expect(orderImportBlock(s, 50, () => "January 1")).toBe("Monthly limit reached. Back on January 1.");
    expect(orderImportBlock({ ...s, spentCents: 0 }, 50, () => "")).toBeNull();
    expect(orderImportBlock({ ...s, configured: false }, 50, () => "")).toMatch(/isn't set up/);
    expect(orderImportBlock(null, 50, () => "")).toBeNull();
  });
});
