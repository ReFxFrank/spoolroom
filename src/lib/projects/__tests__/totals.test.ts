import { describe, expect, it } from "vitest";
import { moneyOf } from "@/lib/prints/models";
import { cleanProjectName, projectNameKey, projectTotals, successRateText, type ProjectPrintFigure } from "../totals";

const H = 3_600_000;

function fig(v: Partial<ProjectPrintFigure> & Pick<ProjectPrintFigure, "outcome">): ProjectPrintFigure {
  return { startedAt: 0, durationMs: H, grams: null, cost: new Map(), costState: "pending", colors: [], unassignedG: 0, ...v };
}

describe("projectTotals", () => {
  it("counts the success rate over ended prints only (failed and cancelled count, running and unknown don't)", () => {
    const t = projectTotals(
      [
        fig({ outcome: "finished" }),
        fig({ outcome: "finished" }),
        fig({ outcome: "failed" }),
        fig({ outcome: "printing", durationMs: null }),
        fig({ outcome: "unknown", durationMs: null }),
      ],
      "USD",
    );
    expect(t).toMatchObject({ prints: 5, finished: 2, failed: 1, printing: 1, unknown: 1 });
    expect(t.successRate).toBeCloseTo(2 / 3);
    expect(successRateText(t.successRate)).toBe("67%");
    expect(projectTotals([fig({ outcome: "printing" })], "USD").successRate).toBeNull();
    expect(successRateText(null)).toBe("—");
  });

  it("sums cost per currency, rounds once, and counts prints without a price", () => {
    const t = projectTotals(
      [
        fig({ outcome: "finished", grams: 10, cost: moneyOf([["USD", 0.4]]), costState: "full" }),
        fig({ outcome: "finished", grams: 10, cost: moneyOf([["USD", 0.4]]), costState: "full" }),
        fig({ outcome: "finished", grams: 10, cost: moneyOf([["USD", 0.4], ["EUR", 150]]), costState: "partial" }),
        fig({ outcome: "failed", grams: 5, costState: "none" }),
        fig({ outcome: "printing", costState: "pending", durationMs: 2 * H }),
      ],
      "USD",
    );
    expect(t.cost).toEqual([
      { currency: "USD", cents: 1 },
      { currency: "EUR", cents: 150 },
    ]);
    expect(t.unpricedPrints).toBe(2);
    expect(t.gramsTotal).toBe(35);
    expect(t.printsWithGrams).toBe(4);
    // The running print's time isn't counted.
    expect(t.timeMs).toBe(4 * H);
  });

  it("puts the app currency first", () => {
    const t = projectTotals([fig({ outcome: "finished", grams: 1, cost: moneyOf([["USD", 100], ["EUR", 50]]), costState: "full" })], "EUR");
    expect(t.cost.map((m) => m.currency)).toEqual(["EUR", "USD"]);
  });

  it("sums grams per color, most used first, and grams without a spool apart", () => {
    const t = projectTotals(
      [
        fig({ outcome: "finished", colors: [{ productId: 1, colorName: "White", hex: "#FFFFFF", grams: 10 }, { productId: 2, colorName: "Teal", hex: "#11AA99", grams: 30 }], unassignedG: 4 }),
        fig({ outcome: "finished", colors: [{ productId: 1, colorName: "White", hex: "#FFFFFF", grams: 25.04 }], unassignedG: 1 }),
      ],
      "USD",
    );
    expect(t.colors).toEqual([
      { productId: 1, colorName: "White", hex: "#FFFFFF", grams: 35 },
      { productId: 2, colorName: "Teal", hex: "#11AA99", grams: 30 },
    ]);
    expect(t.unassignedG).toBe(5);
  });
});

describe("project names", () => {
  it("collapse spaces and compare case- and width-folded", () => {
    expect(cleanProjectName("  Garage \n shelves ")).toBe("Garage shelves");
    expect(projectNameKey("ＧＡＲＡＧＥ  Shelves")).toBe(projectNameKey("garage shelves"));
  });
});
