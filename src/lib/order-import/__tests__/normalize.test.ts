// The order output schema, normalization (cents, weights, Bambu codes, dates), HTML stripping and
// the totals check. Pure, no database.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { htmlToText, looksLikeHtml, orderTextFromPaste } from "../html";
import { normalizeOrderLine, normalizeOrderOutput, toCents } from "../normalize";
import { orderOutputSchema } from "../prompt";
import { checkOrderTotals } from "../types";
import { bambuOrder, e2eFixture, E2E_ORDER_FIXTURES, line } from "./helpers";

describe("output schema", () => {
  it("accepts every committed e2e answer", () => {
    for (const name of fs.readdirSync(E2E_ORDER_FIXTURES).filter((n) => n.endsWith(".json"))) {
      const data = JSON.parse(fs.readFileSync(path.join(E2E_ORDER_FIXTURES, name), "utf8")) as { output?: unknown };
      if (data.output === undefined) continue;
      expect(orderOutputSchema.safeParse(data.output).success, name).toBe(true);
    }
  });

  it("rejects a line without a title or with an unknown variant", () => {
    expect(orderOutputSchema.safeParse(bambuOrder({ lines: [{ ...line(), title: undefined as unknown as string }] })).success).toBe(false);
    expect(orderOutputSchema.safeParse(bambuOrder({ lines: [{ ...line(), variant: "box" as "spool" }] })).success).toBe(false);
  });
});

describe("the realistic Bambu Lab US store order (e2e fixture)", () => {
  const order = normalizeOrderOutput(e2eFixture("bambu-us-order.json").output);

  it("reads the header in cents", () => {
    expect(order.isOrder).toBe(true);
    expect(order.header).toMatchObject({
      vendor: "Bambu Lab US Store",
      orderNumber: "US-E2E-100245",
      orderDate: "2026-12-03",
      currency: "USD",
      subtotalCents: 13594,
      shippingCents: 599,
      taxCents: 1122,
      discountCents: null,
      totalCents: 15315,
    });
  });

  it("produces the right line items: colors, codes, refill, quantities, prices", () => {
    expect(
      order.lines.map((l) => [l.colorName, l.colorCode, l.variant, l.quantity, l.unitPriceCents, l.lineTotalCents, l.isFilament]),
    ).toEqual([
      ["E2E Test Lagoon", "99001", "spool", 2, 1999, 3998, true],
      ["E2E Test Ember", "99002", "refill", 1, 1599, 1599, true],
      ["E2E Test Meadow", "99003", "spool", 1, 1999, 1999, true],
      ["E2E Test Charcoal", "99404", "spool", 1, 1999, 1999, true],
      [null, null, null, 1, 3999, 3999, false],
    ]);
  });

  it("adds up: lines + shipping + tax = total", () => {
    const t = checkOrderTotals({
      lineTotalsCents: order.lines.map((l) => l.lineTotalCents),
      shippingCents: order.header.shippingCents,
      taxCents: order.header.taxCents,
      discountCents: order.header.discountCents,
      totalCents: order.header.totalCents,
    });
    expect(t).toMatchObject({ ok: true, differenceCents: 0, computedCents: 15315 });
  });
});

describe("normalization", () => {
  it("converts amounts to integer cents without float drift and drops negatives", () => {
    expect(toCents(19.99)).toBe(1999);
    expect(toCents(0.1 + 0.2)).toBe(30);
    expect(toCents(-3)).toBeNull();
    expect(toCents(Number.NaN)).toBeNull();
    expect(toCents(5_000_000)).toBeNull();
  });

  it("an order-level discount is kept positive; '#' is dropped from the order number", () => {
    const o = normalizeOrderOutput(bambuOrder({ discount: -10, orderNumber: "# 123-45" }));
    expect(o.header.discountCents).toBe(1000);
    expect(o.header.orderNumber).toBe("123-45");
  });

  it("derives a missing unit price or line total from the other and the quantity", () => {
    expect(normalizeOrderLine(line({ unitPrice: null, lineTotal: 59.97, quantity: 3 }))).toMatchObject({ unitPriceCents: 1999, lineTotalCents: 5997 });
    expect(normalizeOrderLine(line({ unitPrice: 19.99, lineTotal: null, quantity: 3 }))).toMatchObject({ unitPriceCents: 1999, lineTotalCents: 5997 });
    expect(normalizeOrderLine(line({ unitPrice: null, lineTotal: null }))).toMatchObject({ unitPriceCents: null, lineTotalCents: null });
  });

  it("keeps plausible weights and whole quantities only", () => {
    expect(normalizeOrderLine(line({ netWeightG: 1000 })).netWeightG).toBe(1000);
    expect(normalizeOrderLine(line({ netWeightG: 1 })).netWeightG).toBeNull();
    expect(normalizeOrderLine(line({ netWeightG: 453.6 })).netWeightG).toBe(453.6);
    expect(normalizeOrderLine(line({ quantity: 2.5 })).quantity).toBeNull();
    expect(normalizeOrderLine(line({ quantity: 0 })).quantity).toBeNull();
    expect(normalizeOrderLine(line({ quantity: 500 })).quantity).toBeNull();
  });

  it("Bambu codes: exactly 5 digits, else taken from the printed title, else null", () => {
    expect(normalizeOrderLine(line({ colorCode: "#10100" })).colorCode).toBe("10100");
    expect(normalizeOrderLine(line({ colorCode: null, title: "PLA Basic Jade White (10100)" })).colorCode).toBe("10100");
    expect(normalizeOrderLine(line({ colorCode: "GFA00", title: "PLA Basic Jade White" })).colorCode).toBeNull();
    // Another brand's article code is kept as printed; a 5-digit number in its title is not taken.
    expect(normalizeOrderLine(line({ brand: "Polymaker", colorCode: "PA02001" })).colorCode).toBe("PA02001");
    expect(normalizeOrderLine(line({ brand: "Polymaker", colorCode: null, title: "PolyTerra (70846)" })).colorCode).toBeNull();
  });

  it("dates must be real YYYY-MM-DD; currency a 3-letter code", () => {
    expect(normalizeOrderOutput(bambuOrder({ orderDate: "2026-02-30" })).header.orderDate).toBeNull();
    expect(normalizeOrderOutput(bambuOrder({ orderDate: "12/03/2026" })).header.orderDate).toBeNull();
    expect(normalizeOrderOutput(bambuOrder({ currency: "usd" })).header.currency).toBe("USD");
    expect(normalizeOrderOutput(bambuOrder({ currency: "$" })).header.currency).toBeNull();
  });

  it("blank and placeholder strings become null, never invented", () => {
    const l = normalizeOrderLine(line({ colorName: "  ", line: "N/A", brand: "unknown" }));
    expect(l).toMatchObject({ colorName: null, line: null, brand: null });
  });

  it("not an order: flagged, lines dropped to none", () => {
    expect(normalizeOrderOutput(bambuOrder({ isOrderConfirmation: false, lines: [] }))).toMatchObject({ isOrder: false, lines: [] });
  });
});

describe("totals check", () => {
  it("tolerates a cent per line, warns beyond it", () => {
    const base = { shippingCents: 500, taxCents: 100, discountCents: 0 };
    expect(checkOrderTotals({ ...base, lineTotalsCents: [1000, 1000], totalCents: 2602 }).ok).toBe(true);
    expect(checkOrderTotals({ ...base, lineTotalsCents: [1000, 1000], totalCents: 2610 })).toMatchObject({ ok: false, differenceCents: -10 });
    expect(checkOrderTotals({ ...base, lineTotalsCents: [1000], totalCents: null })).toMatchObject({ ok: true, differenceCents: null });
  });

  it("subtracts the discount", () => {
    expect(checkOrderTotals({ lineTotalsCents: [9000], shippingCents: 0, taxCents: 630, discountCents: 1000, totalCents: 8630 }).ok).toBe(true);
  });
});

describe("pasted HTML", () => {
  it("strips tags, scripts and styles, decodes entities, keeps table rows on lines", () => {
    const html =
      "<html><head><style>p{color:red}</style></head><body><p>Order&nbsp;#123</p><table><tr><td>PLA Basic &amp; more</td><td>$19.99</td></tr></table><script>alert(1)</script></body></html>";
    expect(looksLikeHtml(html)).toBe(true);
    const text = orderTextFromPaste(html);
    expect(text).toContain("Order #123");
    expect(text).toContain("PLA Basic & more $19.99");
    expect(text).not.toMatch(/alert|color:red|<td>/);
    expect(htmlToText("a&#x41;&#66;")).toBe("aAB");
  });

  it("leaves plain text alone (a stray < is not HTML)", () => {
    expect(looksLikeHtml("Total < $50\nThanks")).toBe(false);
    expect(orderTextFromPaste("  Order 1\r\n\r\n\r\n\r\nTotal  $5  ")).toBe("Order 1\n\nTotal $5");
  });
});
