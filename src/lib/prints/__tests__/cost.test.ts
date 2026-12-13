import { describe, expect, it } from "vitest";
import { addMoney, gramsCostCents, mergeMoney, moneyList, printCost, splitPurchaseTotal, spoolCost, type MoneySum } from "../cost";

describe("splitPurchaseTotal", () => {
  it("splits by spool price when every spool is priced (shipping and tax ride along)", () => {
    const shares = splitPurchaseTotal(4500, [
      { id: 1, pricePaidCents: 2000, initialNetG: 1000 },
      { id: 2, pricePaidCents: 1000, initialNetG: 1000 },
    ]);
    expect(shares.get(1)).toBeCloseTo(3000);
    expect(shares.get(2)).toBeCloseTo(1500);
  });

  it("splits by net grams when a spool has no price", () => {
    const shares = splitPurchaseTotal(3000, [
      { id: 1, pricePaidCents: 2000, initialNetG: 1000 },
      { id: 2, pricePaidCents: null, initialNetG: 500 },
    ]);
    expect(shares.get(1)).toBeCloseTo(2000);
    expect(shares.get(2)).toBeCloseTo(1000);
  });

  it("splits by grams when the prices add up to nothing, and gives nothing without grams", () => {
    expect(splitPurchaseTotal(1000, [{ id: 1, pricePaidCents: 0, initialNetG: 250 }, { id: 2, pricePaidCents: 0, initialNetG: 750 }]).get(2)).toBeCloseTo(750);
    expect(splitPurchaseTotal(1000, [{ id: 1, pricePaidCents: null, initialNetG: 0 }]).size).toBe(0);
    expect(splitPurchaseTotal(1000, []).size).toBe(0);
  });
});

describe("spoolCost and gramsCostCents", () => {
  it("is cost / net grams, kept fractional", () => {
    const c = spoolCost(2499, 1000, "USD")!;
    expect(c.centsPerGram).toBeCloseTo(2.499);
    expect(gramsCostCents(12.5, c)).toBeCloseTo(31.2375);
  });

  it("is null without a price or net weight", () => {
    expect(spoolCost(null, 1000, "USD")).toBeNull();
    expect(spoolCost(1000, 0, "USD")).toBeNull();
    expect(spoolCost(-1, 1000, "USD")).toBeNull();
    expect(gramsCostCents(10, null)).toBeNull();
  });
});

describe("money", () => {
  it("sums fractional cents and rounds once per currency, app currency first", () => {
    const sum: MoneySum = new Map();
    addMoney(sum, "EUR", 0.4);
    addMoney(sum, "USD", 0.4);
    addMoney(sum, "USD", 0.4);
    addMoney(sum, "USD", 0.4);
    addMoney(sum, "CAD", 10);
    expect(moneyList(sum, "USD")).toEqual([
      { currency: "USD", cents: 1 },
      { currency: "CAD", cents: 10 },
      { currency: "EUR", cents: 0 },
    ]);
    mergeMoney(sum, [{ currency: "EUR", cents: 100 }]);
    expect(moneyList(sum, "EUR")[0]).toEqual({ currency: "EUR", cents: 100 });
  });
});

describe("printCost", () => {
  const usd = spoolCost(3000, 1000, "USD");
  const eur = spoolCost(2000, 1000, "EUR");

  it("prices every line: full", () => {
    const c = printCost([
      { grams: 100, cost: usd },
      { grams: 40, cost: usd },
    ]);
    expect(c.state).toBe("full");
    expect(moneyList(c.sum, "USD")).toEqual([{ currency: "USD", cents: 420 }]);
    expect(c.unpricedG).toBe(0);
  });

  it("keeps currencies apart", () => {
    const c = printCost([
      { grams: 10, cost: usd },
      { grams: 10, cost: eur },
    ]);
    expect(moneyList(c.sum, "USD")).toEqual([
      { currency: "USD", cents: 30 },
      { currency: "EUR", cents: 20 },
    ]);
  });

  it("partial, none and pending", () => {
    expect(printCost([{ grams: 10, cost: usd }, { grams: 5, cost: null }])).toMatchObject({ state: "partial", unpricedG: 5 });
    expect(printCost([{ grams: 5, cost: null }])).toMatchObject({ state: "none", unpricedG: 5 });
    expect(printCost([]).state).toBe("pending");
    // A line of 0 g (nothing used from that slot) doesn't count either way.
    expect(printCost([{ grams: 0, cost: null }, { grams: 3, cost: usd }]).state).toBe("full");
  });
});
