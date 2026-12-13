import { describe, expect, it } from "vitest";
import { previewReceivingTotals } from "../totals";

describe("previewReceivingTotals", () => {
  it("sums price x quantity and adds fees", () => {
    const r = previewReceivingTotals(
      [
        { quantity: 3, pricePaidCents: 1999 },
        { quantity: 1, pricePaidCents: 2499 },
      ],
      { shippingCents: 499, taxCents: 312, discountCents: 1000 },
    );
    expect(r).toEqual({
      spoolCount: 4,
      pricedSpoolCount: 4,
      unpricedSpoolCount: 0,
      subtotalCents: 8496,
      shippingCents: 499,
      taxCents: 312,
      discountCents: 1000,
      computedTotalCents: 8307,
      totalCents: 8307,
      totalSource: "spools",
      differenceCents: null,
    });
  });

  it("counts unpriced lines and has no total without any price", () => {
    const r = previewReceivingTotals([{ quantity: 2 }, { quantity: 1, pricePaidCents: null }], { shippingCents: 500 });
    expect(r).toMatchObject({ spoolCount: 3, pricedSpoolCount: 0, subtotalCents: null, computedTotalCents: null, totalCents: null, totalSource: null });
  });

  it("an entered total wins and the difference is reported", () => {
    const r = previewReceivingTotals([{ quantity: 2, pricePaidCents: 2000 }], { totalCents: 4250 });
    expect(r).toMatchObject({ computedTotalCents: 4000, totalCents: 4250, totalSource: "entered", differenceCents: 250 });
    const none = previewReceivingTotals([], { totalCents: 100 });
    expect(none).toMatchObject({ totalCents: 100, totalSource: "entered", differenceCents: null });
  });

  it("never goes negative and ignores junk quantities and amounts", () => {
    const r = previewReceivingTotals([{ quantity: 1, pricePaidCents: 500 }, { quantity: -2, pricePaidCents: 900 }, { quantity: Number.NaN }], {
      discountCents: 10_000,
      shippingCents: -50,
    });
    expect(r).toMatchObject({ spoolCount: 1, subtotalCents: 500, shippingCents: 0, computedTotalCents: 0 });
  });
});
