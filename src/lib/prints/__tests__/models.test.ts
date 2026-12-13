import { describe, expect, it } from "vitest";
import {
  formatDuration,
  groupPrintModels,
  modelKey,
  moneyOf,
  nameMatches,
  parseModelSort,
  printDisplayName,
  printDurationMs,
  printOutcome,
  UNTITLED_PRINT,
  type ModelPrintInput,
} from "../models";

describe("printOutcome", () => {
  it("maps job status, MQTT result and cloud status", () => {
    expect(printOutcome({ status: "running", result: null, cloudStatus: null })).toBe("printing");
    expect(printOutcome({ status: "booked", result: "FINISH", cloudStatus: 2 })).toBe("finished");
    expect(printOutcome({ status: "booked", result: "FAILED", cloudStatus: 3 })).toBe("failed");
    // Cloud says failed or cancelled even though the last frame said FINISH.
    expect(printOutcome({ status: "booked", result: "FINISH", cloudStatus: 3 })).toBe("failed");
    expect(printOutcome({ status: "needs_review", result: "UNKNOWN", cloudStatus: null })).toBe("unknown");
    expect(printOutcome({ status: "needs_review", result: null, cloudStatus: null })).toBe("unknown");
    expect(printOutcome({ status: "awaiting_task", result: "FINISH", cloudStatus: null })).toBe("finished");
  });
});

describe("names", () => {
  it("groups by a trimmed, NFKC, case-folded name and strips nothing else", () => {
    expect(modelKey("Rear Dry Pod AMS 2 PRO ")).toBe("rear dry pod ams 2 pro");
    expect(modelKey("  Rear  Dry Pod AMS 2 pro")).toBe("rear dry pod ams 2 pro");
    // Full-width letters from a CJK input method fold to plain ones.
    expect(modelKey("ＡＭＳ　Ｈｏｏｋ")).toBe("ams hook");
    expect(modelKey("龙猫 摆件")).toBe("龙猫 摆件");
    // No "_plate_1" pattern was seen in the owner's data, so it stays part of the name.
    expect(modelKey("Cube_plate_1")).not.toBe(modelKey("Cube"));
    expect(modelKey(null)).toBe("");
  });

  it("shows a name or Untitled print", () => {
    expect(printDisplayName("  Hook ")).toBe("Hook");
    expect(printDisplayName("")).toBe(UNTITLED_PRINT);
    expect(printDisplayName(null)).toBe(UNTITLED_PRINT);
  });

  it("searches every word, CJK included", () => {
    expect(nameMatches("龙猫 摆件 v2", "摆件")).toBe(true);
    expect(nameMatches("Cable clip", "CLIP cable")).toBe(true);
    expect(nameMatches("Cable clip", "hook")).toBe(false);
    expect(nameMatches(null, "")).toBe(true);
    expect(nameMatches(null, "x")).toBe(false);
  });
});

describe("duration", () => {
  it("is end - start, null while running", () => {
    expect(printDurationMs(1000, 61_000)).toBe(60_000);
    expect(printDurationMs(1000, null)).toBeNull();
    expect(printDurationMs(5000, 1000)).toBeNull();
    expect(formatDuration(30_000)).toBe("under a minute");
    expect(formatDuration(45 * 60_000)).toBe("45 min");
    expect(formatDuration(125 * 60_000)).toBe("2 h 05 min");
    expect(formatDuration(null)).toBe("—");
  });
});

describe("groupPrintModels", () => {
  const color = (productId: number, grams: number) => ({ productId, colorName: `C${productId}`, hex: "#112233", grams });
  const p = (over: Partial<ModelPrintInput>): ModelPrintInput => ({
    name: "Hook",
    startedAt: 1,
    outcome: "finished",
    grams: 10,
    cost: moneyOf([["USD", 30]]),
    costState: "full",
    colors: [color(1, 10)],
    ...over,
  });

  const prints: ModelPrintInput[] = [
    p({ name: "Hook ", startedAt: 1 }),
    p({ name: "hook", startedAt: 5, outcome: "failed", grams: 4, cost: moneyOf([["USD", 12]]), colors: [color(2, 4)] }),
    p({ name: "HOOK", startedAt: 9, outcome: "printing", grams: null, cost: new Map(), costState: "pending", colors: [] }),
    p({ name: "Bracket", startedAt: 3, grams: 100, cost: moneyOf([["USD", 100], ["EUR", 50]]), colors: [color(3, 60), color(4, 40)] }),
    p({ name: "龙猫", startedAt: 4, grams: 20, cost: new Map(), costState: "none", colors: [color(5, 20)] }),
    p({ name: null, startedAt: 2, grams: 1, cost: moneyOf([["USD", 1]]), colors: [] }),
  ];

  it("counts, rates, averages and names the newest spelling", () => {
    const models = groupPrintModels(prints, "USD");
    const hook = models.find((m) => m.key === "hook")!;
    expect(hook).toMatchObject({ name: "HOOK", prints: 3, finished: 1, failed: 1, printing: 1, successRate: 0.5, gramsTotal: 14, gramsAvg: 7, printsWithGrams: 2, lastPrintedAt: 9 });
    expect(hook.cost).toEqual([{ currency: "USD", cents: 42, prints: 2, avgCents: 21 }]);
    expect(hook.colors.map((c) => c.productId)).toEqual([1, 2]);

    const bracket = models.find((m) => m.key === "bracket")!;
    expect(bracket.cost).toEqual([
      { currency: "USD", cents: 100, prints: 1, avgCents: 100 },
      { currency: "EUR", cents: 50, prints: 1, avgCents: 50 },
    ]);
    expect(bracket.colors.map((c) => c.productId)).toEqual([3, 4]);

    const cjk = models.find((m) => m.key === "龙猫")!;
    expect(cjk).toMatchObject({ name: "龙猫", unpricedPrints: 1, cost: [] });

    expect(models.find((m) => m.key === "")!.name).toBe(UNTITLED_PRINT);
  });

  it("sorts by count, grams or cost", () => {
    expect(groupPrintModels(prints, "USD", "count")[0].key).toBe("hook");
    expect(groupPrintModels(prints, "USD", "grams")[0].key).toBe("bracket");
    expect(groupPrintModels(prints, "USD", "cost").map((m) => m.key).slice(0, 2)).toEqual(["bracket", "hook"]);
    expect(parseModelSort("grams")).toBe("grams");
    expect(parseModelSort("x")).toBe("count");
  });
});
