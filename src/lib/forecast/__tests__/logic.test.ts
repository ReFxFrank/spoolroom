// Runs-out forecast, pure parts: the pace from counted uses (window, not-enough-history rules), days
// left, the wording, and the days limit on staple rules (low, shortfall, item / alert / rule text,
// the editor's parsing).
import { describe, expect, it } from "vitest";
import {
  DAY_MS,
  daysLeftAt,
  daysLeftText,
  forecastBasisText,
  forecastFrom,
  usageRate,
  type UseSample,
} from "../logic";
import {
  daysLow,
  parseStapleDays,
  parseStapleLimits,
  stapleAlertBody,
  stapleDaysLeft,
  stapleDetail,
  stapleLow,
  stapleRuleText,
  stapleShortfall,
  type StapleStock,
} from "@/lib/shopping/logic";

const NOW = Date.UTC(2026, 11, 13, 12);
const ago = (days: number) => NOW - days * DAY_MS;
const use = (daysAgo: number, grams: number): UseSample => ({ at: ago(daysAgo), grams });

describe("usageRate", () => {
  it("spreads the window's use over the whole window when the filament was in use before it", () => {
    const rate = usageRate([use(90, 200), use(50, 300), use(20, 300)], NOW);
    expect(rate).toEqual({ known: true, dailyG: 10, usedG: 600, spanDays: 60 });
  });

  it("starts the days at the first use when the filament is newer than the window", () => {
    const rate = usageRate([use(20, 100), use(10, 100), use(1, 100)], NOW);
    expect(rate).toMatchObject({ known: true, usedG: 300, spanDays: 20 });
    expect(rate.known && rate.dailyG).toBe(15);
  });

  it("is not enough history with no use, under 50 g, or under 14 days since the first use", () => {
    expect(usageRate([], NOW)).toEqual({ known: false, usedG: 0, reason: "no_use" });
    expect(usageRate([use(90, 500)], NOW)).toEqual({ known: false, usedG: 0, reason: "no_use" }); // only before the window
    expect(usageRate([use(30, 20), use(5, 29)], NOW)).toEqual({ known: false, usedG: 49, reason: "too_little" });
    expect(usageRate([use(13, 400), use(1, 400)], NOW)).toEqual({ known: false, usedG: 800, reason: "too_short" });
    expect(usageRate([use(14, 25), use(1, 25)], NOW)).toMatchObject({ known: true, usedG: 50, spanDays: 14 });
    // Used before the window: the history covers the whole window even if the only use in it is recent.
    expect(usageRate([use(70, 100), use(3, 120)], NOW)).toMatchObject({ known: true, usedG: 120, spanDays: 60 });
  });

  it("ignores future and empty samples", () => {
    expect(usageRate([use(-2, 500), use(20, 0)], NOW)).toMatchObject({ known: false, reason: "no_use" });
  });

  it("days left = on hand / pace, null without a pace", () => {
    const rate = usageRate([use(40, 300), use(20, 300)], NOW); // 600 g over 40 days = 15 g/day
    expect(daysLeftAt(150, rate)).toBe(10);
    expect(daysLeftAt(-5, rate)).toBe(0);
    expect(daysLeftAt(150, usageRate([], NOW))).toBeNull();
    expect(forecastFrom([use(40, 300), use(20, 300)], 300, NOW)).toMatchObject({ daysLeft: 20 });
  });
});

describe("wording", () => {
  it("rounds days down, then weeks and months, and stops counting past 6 months", () => {
    expect(daysLeftText(null)).toBe("not enough history yet");
    expect(daysLeftText(0)).toBe("none left");
    expect(daysLeftText(0.4)).toBe("less than a day left");
    expect(daysLeftText(1.7)).toBe("about 1 day left");
    expect(daysLeftText(5.9)).toBe("about 5 days left");
    expect(daysLeftText(13.9)).toBe("about 13 days left");
    expect(daysLeftText(14)).toBe("about 2 weeks left");
    expect(daysLeftText(20)).toBe("about 3 weeks left");
    expect(daysLeftText(59)).toBe("about 8 weeks left");
    expect(daysLeftText(60)).toBe("about 2 months left");
    expect(daysLeftText(120)).toBe("about 4 months left");
    expect(daysLeftText(182)).toBe("about 6 months left");
    expect(daysLeftText(183)).toBe("more than 6 months left");
    expect(daysLeftText(5000)).toBe("more than 6 months left");
  });

  it("says what the pace is based on", () => {
    expect(forecastBasisText(usageRate([use(90, 1), use(30, 320)], NOW))).toBe("Based on 320 g used in the last 60 days.");
    expect(forecastBasisText(usageRate([use(21, 1200), use(2, 120)], NOW))).toBe("Based on 1,320 g used in the last 21 days.");
    expect(forecastBasisText(usageRate([use(21, 1200)], NOW), { acrossBrands: true })).toBe("Based on 1,200 g used across brands in the last 21 days.");
    expect(forecastBasisText(usageRate([], NOW))).toBe("Not enough history yet: it needs 14 days and 50 g of use in the last 60 days.");
  });
});

const stock = (over: Partial<StapleStock> = {}): StapleStock => ({
  sealed: 0,
  inUse: 1,
  minSealed: 0,
  remainingG: 270,
  minGrams: null,
  ordered: 0,
  orderedG: 0,
  netWeightG: 1000,
  minDays: 14,
  dailyG: 30, // 270 g / 30 g a day = 9 days
  ...over,
});

describe("the days limit on staple rules", () => {
  it("fires only when the forecast is known and days left are under the rule", () => {
    expect(stapleDaysLeft(stock())).toBe(9);
    expect(daysLow(stock())).toBe(true);
    expect(stapleLow(stock())).toBe(true);
    expect(daysLow(stock({ dailyG: null }))).toBe(false); // not enough history: never a guess
    expect(daysLow(stock({ dailyG: undefined }))).toBe(false);
    expect(daysLow(stock({ minDays: null }))).toBe(false);
    expect(daysLow(stock({ remainingG: 420 }))).toBe(false); // exactly 14 days
    expect(stapleLow(stock({ minDays: 7 }))).toBe(false);
  });

  it("asks for enough whole spools to last the rule's days, after what is on order", () => {
    expect(stapleShortfall(stock())).toBe(1); // 14 x 30 = 420 g needed, 150 g missing -> 1 spool
    expect(stapleShortfall(stock({ minDays: 60 }))).toBe(2); // 1800 - 270 = 1530 g -> 2 spools
    expect(stapleShortfall(stock({ minDays: 60, netWeightG: 500 }))).toBe(4);
    expect(stapleShortfall(stock({ ordered: 1, orderedG: 1000 }))).toBe(0); // on order covers it
    expect(stapleShortfall(stock({ dailyG: null }))).toBe(0);
  });

  it("words the item, the alert and the rule", () => {
    expect(stapleDetail(stock())).toBe("about 9 days left (rule: 14 days)");
    expect(stapleDetail(stock({ ordered: 1, orderedG: 1000 }))).toBe("about 9 days left (rule: 14 days) · 1 on order");
    // Another limit tripped, forecast known: the days left still show.
    expect(stapleDetail(stock({ minDays: null, minGrams: 500, dailyG: 13.5 }))).toBe("270 g of 500 g · about 3 weeks left");
    expect(stapleAlertBody(stock())).toBe("about 9 days left at your pace (rule: 14 days). It's on the shopping list.");
    expect(stapleAlertBody(stock({ minSealed: 1 }))).toBe(
      "0 sealed, 1 in use · keep 1 · about 9 days left at your pace (rule: 14 days). It's on the shopping list.",
    );
    expect(stapleRuleText({ minSealed: 1, minGrams: 500, minDays: 14 })).toBe("Keep 1 sealed · remind me under 500 g · remind me under 14 days left");
    expect(stapleRuleText({ minSealed: 0, minGrams: null, minDays: 1 })).toBe("Remind me under 1 day left");
  });

  it("parses the editor's days field", () => {
    expect(parseStapleDays("")).toEqual({ ok: true, minDays: null });
    expect(parseStapleDays(" 14 ")).toEqual({ ok: true, minDays: 14 });
    expect(parseStapleDays("14 days")).toEqual({ ok: true, minDays: 14 });
    for (const bad of ["0", "366", "1.5", "-3", "two"]) expect(parseStapleDays(bad).ok).toBe(false);
    expect(parseStapleLimits("0", "", "21")).toEqual({ ok: true, minSealed: 0, minGrams: null, minDays: 21 });
    expect(parseStapleLimits("1", "500")).toEqual({ ok: true, minSealed: 1, minGrams: 500, minDays: null });
    expect(parseStapleLimits("0", "", "")).toMatchObject({ ok: false, field: "both" });
    expect(parseStapleLimits("1", "", "999")).toMatchObject({ ok: false, field: "minDays" });
  });
});
