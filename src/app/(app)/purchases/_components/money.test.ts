import { describe, expect, it } from "vitest";
import { computeTotalCents } from "@/lib/inventory/purchases";
import { centsToInput, computeFormTotalCents, type MoneyInputs } from "./money";

const blank: MoneyInputs = { subtotalCents: "", shippingCents: "", taxCents: "", discountCents: "" };

describe("centsToInput", () => {
  it("formats cents as a two-decimal amount", () => {
    expect(centsToInput(2499)).toBe("24.99");
    expect(centsToInput(0)).toBe("0.00");
    expect(centsToInput(100000)).toBe("1000.00");
  });
  it("leaves unknown amounts blank", () => {
    expect(centsToInput(null)).toBe("");
    expect(centsToInput(undefined)).toBe("");
    expect(centsToInput(Number.NaN)).toBe("");
  });
});

describe("computeFormTotalCents", () => {
  it("is null when nothing is known", () => {
    expect(computeFormTotalCents(blank, null)).toBeNull();
  });
  it("adds subtotal, shipping and tax and takes off the discount", () => {
    expect(
      computeFormTotalCents({ subtotalCents: "79.96", shippingCents: "$5", taxCents: "6.40", discountCents: "10" }, null),
    ).toBe(8136);
  });
  it("uses the spool prices when no subtotal is typed", () => {
    expect(computeFormTotalCents({ ...blank, shippingCents: "4.99" }, 3998)).toBe(4497);
  });
  it("never goes negative", () => {
    expect(computeFormTotalCents({ ...blank, subtotalCents: "5", discountCents: "20" }, null)).toBe(0);
  });
  it("ignores amounts it can't read (the server reports them)", () => {
    expect(computeFormTotalCents({ ...blank, subtotalCents: "20", taxCents: "abc" }, null)).toBe(2000);
  });
  it("matches the service rule for the same numbers", () => {
    const cases: [MoneyInputs, number | null][] = [
      [{ subtotalCents: "100", shippingCents: "7.5", taxCents: "8", discountCents: "2.25" }, null],
      [{ ...blank, shippingCents: "3" }, 2500],
      [{ ...blank, discountCents: "99" }, 1000],
      [blank, null],
    ];
    for (const [inputs, spools] of cases) {
      const cents = (v: string) => (v ? Math.round(Number(v.replace("$", "")) * 100) : null);
      const service = computeTotalCents(
        {
          subtotalCents: cents(inputs.subtotalCents),
          shippingCents: cents(inputs.shippingCents) ?? 0,
          taxCents: cents(inputs.taxCents) ?? 0,
          discountCents: cents(inputs.discountCents) ?? 0,
          totalCents: null,
        },
        spools,
      );
      expect(computeFormTotalCents(inputs, spools)).toBe(service);
    }
  });
});
