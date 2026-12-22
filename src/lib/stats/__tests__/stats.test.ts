import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { createBrand } from "@/lib/inventory/brands";
import { createProduct } from "@/lib/inventory/products";
import { createPurchase } from "@/lib/inventory/purchases";
import {
  changeSpoolStatus,
  createSpools,
  recordAcceptedAmsReading,
  recordPrintUsage,
  recordWeighIn,
  setRemainingManually,
} from "@/lib/inventory/spools";
import { spendBetween } from "@/lib/inventory/summary";
import { bambuJadeWhite, polymakerTeal } from "@/lib/inventory/__tests__/fixtures";
import { MAX_RANGE_MONTHS, monthKey, monthLabel, parseStatsRange, resolveStatsRange } from "../range";
import {
  buildStats,
  costPerKgByBrand,
  gramsByColorMonth,
  gramsByMaterialMonth,
  MAX_MATERIALS,
  mostUsedColors,
  OTHER_MATERIAL,
  spendByMonth,
  statsSummary,
  TOP_COLORS,
  usageEntries,
} from "../service";

/** Local time, like the server (TZ = the owner's zone). */
const at = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min);
const NOW = at(2026, 6, 15);

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
});
afterEach(() => t.close());

function spool(productId: number, opts: { price?: number | null; created?: Date; purchaseId?: number } = {}) {
  const [s] = createSpools(
    t.db,
    { productId, quantity: 1, status: "open", pricePaidCents: opts.price ?? null, purchaseId: opts.purchaseId ?? null },
    opts.created ?? at(2026, 1, 2),
  );
  return s;
}

function print(spoolId: number, grams: number, when: Date) {
  recordPrintUsage(t.db, { spoolId, grams, printTaskId: null, note: "print", occurredAt: when }, when);
}

const sum = (xs: { grams: number }[]) => Math.round(xs.reduce((s, x) => s + x.grams, 0) * 10) / 10;

describe("range", () => {
  it("parses the range param with a 12-month default", () => {
    expect(parseStatsRange("6m")).toBe("6m");
    expect(parseStatsRange(["all"])).toBe("all");
    expect(parseStatsRange("nope")).toBe("12m");
    expect(parseStatsRange(undefined)).toBe("12m");
  });

  it("resolves months ending with the current month", () => {
    const six = resolveStatsRange("6m", NOW);
    expect(six.months).toEqual(["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06"]);
    expect(six.start).toEqual(at(2026, 1, 1, 0));
    expect(six.end).toEqual(at(2026, 7, 1, 0));
    const twelve = resolveStatsRange("12m", NOW);
    expect(twelve.months).toHaveLength(12);
    expect(twelve.months[0]).toBe("2025-07");
    expect(resolveStatsRange("year", NOW).months).toHaveLength(6);
    expect(resolveStatsRange("year", at(2026, 1, 3)).months).toEqual(["2026-01"]);
  });

  it("starts 'all' at the earliest activity, capped at 10 years", () => {
    expect(resolveStatsRange("all", NOW, null).months).toEqual(["2026-06"]);
    expect(resolveStatsRange("all", NOW, at(2025, 11, 30).getTime()).months[0]).toBe("2025-11");
    const capped = resolveStatsRange("all", NOW, at(1999, 1, 1).getTime());
    expect(capped.months).toHaveLength(MAX_RANGE_MONTHS);
    expect(capped.months.at(-1)).toBe("2026-06");
  });

  it("labels months", () => {
    expect(monthLabel("2026-03")).toBe("Mar");
    expect(monthLabel("2026-12", true)).toBe("Dec 2026");
  });
});

describe("month bucketing (local time)", () => {
  const savedTz = process.env.TZ;
  afterEach(() => {
    if (savedTz === undefined) delete process.env.TZ;
    else process.env.TZ = savedTz;
  });

  it("buckets by the local calendar month", () => {
    expect(monthKey(at(2026, 3, 31, 23, 59))).toBe("2026-03");
    expect(monthKey(at(2026, 4, 1, 0, 1))).toBe("2026-04");
  });

  it("puts a New York evening in its own month, not the UTC one", () => {
    process.env.TZ = "America/New_York";
    // 2026-12-01 03:00 UTC is Nov 30, 22:00 in New York.
    expect(monthKey(Date.UTC(2026, 11, 1, 3))).toBe("2026-11");
    expect(monthKey(Date.UTC(2026, 11, 1, 5, 30))).toBe("2026-12");
  });

  it("counts use and spend at the edges of a month in the right bucket", () => {
    const p = bambuJadeWhite(t.db);
    const s = spool(p.id, { price: 2000, created: at(2026, 3, 31, 23, 50) });
    print(s.id, 10, at(2026, 3, 31, 23, 59));
    print(s.id, 20, at(2026, 4, 1, 0, 0));
    const range = resolveStatsRange("6m", NOW);
    const m = gramsByMaterialMonth(t.db, range);
    expect(m.totals.find((x) => x.month === "2026-03")!.grams).toBe(10);
    expect(m.totals.find((x) => x.month === "2026-04")!.grams).toBe(20);
    const spend = spendByMonth(t.db, range);
    expect(spend[0].months.find((x) => x.month === "2026-03")!.cents).toBe(2000);
    expect(spend[0].months.find((x) => x.month === "2026-04")!.cents).toBe(0);
  });
});

describe("spend per month", () => {
  it("counts purchase totals by order date and loose priced spools, per currency", () => {
    const p = bambuJadeWhite(t.db);
    // Stored total wins over the spool prices (shipping and tax are in it).
    const order = createPurchase(t.db, { vendor: "Bambu Lab store", orderedAt: at(2026, 3, 15), totalCents: 5000 });
    spool(p.id, { price: 1999, purchaseId: order.id });
    spool(p.id, { price: 1999, purchaseId: order.id });
    // No total: spool prices + shipping stand in.
    const noTotal = createPurchase(t.db, { vendor: "Amazon", orderedAt: at(2026, 4, 2), shippingCents: 500 });
    spool(p.id, { price: 1500, purchaseId: noTotal.id });
    // Received date when there is no order date.
    createPurchase(t.db, { vendor: "Local", receivedAt: at(2026, 5, 9), totalCents: 1234 });
    // Loose priced spool: its own date, app currency.
    spool(p.id, { price: 2500, created: at(2026, 5, 20) });
    // Unpriced loose spool: nothing.
    spool(p.id, { created: at(2026, 5, 21) });
    // Another currency is its own series.
    createPurchase(t.db, { vendor: "EU shop", orderedAt: at(2026, 6, 1), totalCents: 3000, currency: "EUR" });
    // Outside the range.
    createPurchase(t.db, { vendor: "Old", orderedAt: at(2025, 6, 30), totalCents: 9999 });

    const range = resolveStatsRange("6m", NOW);
    const series = spendByMonth(t.db, range);
    expect(series.map((s) => s.currency)).toEqual(["USD", "EUR"]);
    const usd = Object.fromEntries(series[0].months.map((m) => [m.month, m.cents]));
    expect(usd).toEqual({ "2026-01": 0, "2026-02": 0, "2026-03": 5000, "2026-04": 2000, "2026-05": 3734, "2026-06": 0 });
    expect(series[0].totalCents).toBe(10734);
    expect(series[1].totalCents).toBe(3000);

    // Matches Home's "Spend this month" for a single-currency month.
    const may = { start: at(2026, 5, 1, 0), end: at(2026, 6, 1, 0) };
    expect(spendBetween(t.db, may)).toBe(usd["2026-05"]);
  });

  it("is empty when nothing was bought", () => {
    expect(spendByMonth(t.db, resolveStatsRange("12m", NOW))).toEqual([]);
  });
});

describe("grams used", () => {
  it("counts every kind of drop and never counts a correction upward as use", () => {
    const p = bambuJadeWhite(t.db);
    const s = spool(p.id); // initial 1000 g: never use
    print(s.id, 100, at(2026, 3, 10)); // -100 (March)
    recordWeighIn(t.db, { spoolId: s.id, grossG: 1170 }, at(2026, 4, 5)); // remaining 920: +20 correction, back from March
    setRemainingManually(t.db, { spoolId: s.id, remainingG: 870 }, at(2026, 4, 20)); // -50 (April)
    recordAcceptedAmsReading(t.db, { spoolId: s.id, remainingG: 800, amsPercent: 80 }, at(2026, 5, 3)); // -70 (May)
    const range = resolveStatsRange("6m", NOW);
    const byMonth = Object.fromEntries(gramsByMaterialMonth(t.db, range).totals.map((m) => [m.month, m.grams]));
    expect(byMonth["2026-03"]).toBe(80);
    expect(byMonth["2026-04"]).toBe(50);
    expect(byMonth["2026-05"]).toBe(70);
    // Life total = initial - remaining: nothing double counted.
    expect(sum(usageEntries(t.db))).toBe(200);
  });

  it("takes 'Not empty after all' back from the 'Mark empty' it undoes", () => {
    const p = bambuJadeWhite(t.db);
    const s = spool(p.id);
    print(s.id, 300, at(2026, 2, 10));
    changeSpoolStatus(t.db, s.id, "empty", at(2026, 3, 1)); // -700
    expect(sum(usageEntries(t.db))).toBe(1000);
    changeSpoolStatus(t.db, s.id, "open", at(2026, 3, 2)); // +700
    const entries = usageEntries(t.db);
    expect(entries).toEqual([{ spoolId: s.id, productId: p.id, month: "2026-02", grams: 300 }]);
  });

  it("drops a correction larger than the use booked before it", () => {
    const p = bambuJadeWhite(t.db);
    const s = spool(p.id);
    setRemainingManually(t.db, { spoolId: s.id, remainingG: 950 }, at(2026, 3, 1)); // -50
    recordAcceptedAmsReading(t.db, { spoolId: s.id, remainingG: 990, amsPercent: 99 }, at(2026, 3, 5)); // +40
    recordAcceptedAmsReading(t.db, { spoolId: s.id, remainingG: 1000, amsPercent: 100 }, at(2026, 3, 6)); // +10
    recordAcceptedAmsReading(t.db, { spoolId: s.id, remainingG: 1000, amsPercent: 100 }, at(2026, 3, 7)); // 0
    recordAcceptedAmsReading(t.db, { spoolId: s.id, remainingG: 1000, amsPercent: 100 }, at(2026, 3, 8)); // 0
    setRemainingManually(t.db, { spoolId: s.id, remainingG: 1000 }, at(2026, 3, 9));
    expect(usageEntries(t.db)).toEqual([]);
    print(s.id, 25, at(2026, 3, 10));
    expect(sum(usageEntries(t.db))).toBe(25);
  });

  it("corrects across spools independently and counts third-party filament like Bambu", () => {
    const bambu = bambuJadeWhite(t.db);
    const { product: teal } = polymakerTeal(t.db);
    const a = spool(bambu.id);
    const b = spool(teal.id);
    print(a.id, 100, at(2026, 5, 1));
    print(b.id, 100, at(2026, 5, 1));
    setRemainingManually(t.db, { spoolId: b.id, remainingG: 1000 }, at(2026, 5, 2)); // b back to full
    const m = gramsByMaterialMonth(t.db, resolveStatsRange("6m", NOW));
    expect(m.totalG).toBe(100);
    print(b.id, 40, at(2026, 5, 3));
    const after = gramsByMaterialMonth(t.db, resolveStatsRange("6m", NOW));
    expect(after.materials).toHaveLength(1); // both PLA
    expect(after.totalG).toBe(140);
  });

  it("groups materials case-insensitively and folds the smallest into Other", () => {
    const brand = createBrand(t.db, { name: "Sunlu" });
    const mats = ["PLA", "pla", "PETG", "ABS", "ASA", "TPU", "PA", "PC"];
    mats.forEach((material, i) => {
      const product = createProduct(t.db, { brandId: brand.id, material, colorName: `C${i}`, netWeightG: 1000 });
      const s = spool(product.id);
      print(s.id, 100 + (mats.length - i) * 10, at(2026, 6, 1));
    });
    const m = gramsByMaterialMonth(t.db, resolveStatsRange("6m", NOW));
    expect(m.materials).toHaveLength(MAX_MATERIALS);
    expect(m.materials[0].material).toBe("PLA");
    expect(m.materials[0].totalG).toBe(180 + 170);
    expect(m.materials.at(-1)!.material).toBe(OTHER_MATERIAL);
    // PLA(2) + PETG, ABS, ASA, TPU kept; PA and PC are Other.
    expect(m.materials.at(-1)!.totalG).toBe(120 + 110);
    expect(m.totalG).toBe(sum(usageEntries(t.db)));
    expect(m.totals.find((x) => x.month === "2026-06")!.grams).toBe(m.totalG);
  });

  it("leaves months outside the range out but keeps the correction's effect on them", () => {
    const p = bambuJadeWhite(t.db);
    const s = spool(p.id);
    print(s.id, 100, at(2025, 1, 10)); // outside 6m
    print(s.id, 50, at(2026, 5, 10));
    const m = gramsByMaterialMonth(t.db, resolveStatsRange("6m", NOW));
    expect(m.totalG).toBe(50);
    expect(gramsByMaterialMonth(t.db, resolveStatsRange("all", NOW, at(2025, 1, 10).getTime())).totalG).toBe(150);
  });
});

describe("cost per kg by brand", () => {
  it("splits a purchase total by spool price, else by weight, and skips unknown costs", () => {
    const bambu = bambuJadeWhite(t.db);
    const { product: teal } = polymakerTeal(t.db);
    // $60 total with two priced spools (20 and 40): shares 20/60 and 40/60 of 6000.
    const order = createPurchase(t.db, { vendor: "Mixed", orderedAt: at(2026, 4, 1), totalCents: 6000 });
    spool(bambu.id, { price: 2000, purchaseId: order.id });
    spool(teal.id, { price: 4000, purchaseId: order.id });
    // A purchase with an unpriced spool: split by weight (1 kg each), $30 total.
    const byWeight = createPurchase(t.db, { vendor: "Split", orderedAt: at(2026, 4, 2), totalCents: 3000 });
    spool(bambu.id, { price: 1000, purchaseId: byWeight.id });
    spool(teal.id, { purchaseId: byWeight.id });
    // A purchase with nothing known and an unpriced loose spool: not counted.
    const unknown = createPurchase(t.db, { vendor: "Unknown", orderedAt: at(2026, 4, 3) });
    spool(teal.id, { purchaseId: unknown.id });
    spool(teal.id, { created: at(2026, 4, 4) });

    const rows = costPerKgByBrand(t.db, resolveStatsRange("6m", NOW));
    const byName = Object.fromEntries(rows.map((r) => [r.brandName, r]));
    expect(byName["Polymaker"]).toMatchObject({ cents: 5500, grams: 2000, spools: 2, centsPerKg: 2750, currency: "USD" });
    expect(byName["Bambu Lab"]).toMatchObject({ cents: 3500, grams: 2000, spools: 2, centsPerKg: 1750 });
    expect(rows.map((r) => r.brandName)).toEqual(["Polymaker", "Bambu Lab"]);
  });

  it("uses each spool's own net weight", () => {
    const brand = createBrand(t.db, { name: "Elegoo" });
    const half = createProduct(t.db, { brandId: brand.id, material: "PLA", colorName: "Red", netWeightG: 500 });
    spool(half.id, { price: 1000, created: at(2026, 6, 1) });
    expect(costPerKgByBrand(t.db, resolveStatsRange("6m", NOW))[0]).toMatchObject({ grams: 500, centsPerKg: 2000 });
  });
});

describe("most-used colors", () => {
  it("ranks products by grams with name and hex", () => {
    const bambu = bambuJadeWhite(t.db);
    const { product: teal } = polymakerTeal(t.db);
    const a = spool(bambu.id);
    const b = spool(teal.id);
    print(a.id, 120, at(2026, 6, 2));
    print(b.id, 300, at(2026, 6, 3));
    const { colors, productCount } = mostUsedColors(t.db, resolveStatsRange("6m", NOW));
    expect(productCount).toBe(2);
    expect(colors.map((c) => [c.colorName, c.grams, c.hex])).toEqual([
      ["Teal", 300, null],
      ["Jade White", 120, "#FFFFFF"],
    ]);
    expect(colors[1].label).toBe("Bambu Lab PLA Basic Jade White");
  });

  it("keeps the top list short", () => {
    const brand = createBrand(t.db, { name: "Overture" });
    for (let i = 0; i < TOP_COLORS + 3; i++) {
      const product = createProduct(t.db, { brandId: brand.id, material: "PLA", colorName: `Color ${i}`, netWeightG: 1000 });
      print(spool(product.id).id, 10 + i, at(2026, 6, 1));
    }
    const { colors, productCount } = mostUsedColors(t.db, resolveStatsRange("6m", NOW));
    expect(colors).toHaveLength(TOP_COLORS);
    expect(productCount).toBe(TOP_COLORS + 3);
    expect(colors[0].colorName).toBe(`Color ${TOP_COLORS + 2}`);
  });
});

describe("summary and buildStats", () => {
  it("sums stock, spend this month and year, and grams printed this month", () => {
    const p = bambuJadeWhite(t.db);
    const a = spool(p.id, { price: 2000, created: at(2026, 6, 1) });
    const b = spool(p.id, { price: 1500, created: at(2026, 2, 1) });
    spool(p.id, { price: 999, created: at(2025, 12, 31) });
    print(a.id, 250, at(2026, 6, 10));
    print(b.id, 100, at(2026, 5, 10));
    changeSpoolStatus(t.db, b.id, "archived", at(2026, 6, 11));
    createPurchase(t.db, { vendor: "EU shop", orderedAt: at(2026, 6, 1), totalCents: 3000, currency: "EUR" });
    const s = statsSummary(t.db, NOW);
    expect(s).toEqual({
      spoolsOnHand: 2,
      gramsOnHand: 750 + 1000,
      currency: "USD",
      spentThisMonthCents: 2000,
      spentThisYearCents: 3500,
      otherCurrencies: ["EUR"],
      printedThisMonthG: 250,
    });
  });

  it("builds everything for the page and is empty on a new database", () => {
    const empty = buildStats(t.db, "all", NOW);
    expect(empty.empty).toBe(true);
    expect(empty.range.months).toEqual(["2026-06"]);
    expect(empty.spend).toEqual([]);
    expect(empty.materials.materials).toEqual([]);
    expect(empty.brands).toEqual([]);
    expect(empty.colors.colors).toEqual([]);

    const p = bambuJadeWhite(t.db);
    const s = spool(p.id, { price: 2000, created: at(2025, 2, 1) });
    print(s.id, 100, at(2025, 3, 1));
    const all = buildStats(t.db, "all", NOW);
    expect(all.empty).toBe(false);
    expect(all.range.months[0]).toBe("2025-02");
    expect(all.materials.totalG).toBe(100);
    expect(all.spend[0].totalCents).toBe(2000);
    expect(buildStats(t.db, "6m", NOW).materials.totalG).toBe(0);
  });
});

describe("grams by color and month", () => {
  it("keeps a product's months apart, adds up to the materials' total and folds the rest into Other", () => {
    const range = resolveStatsRange("6m", NOW);
    const white = bambuJadeWhite(t.db);
    const { product: teal } = polymakerTeal(t.db);
    const a = spool(white.id);
    const b = spool(teal.id);
    print(a.id, 300, at(2026, 4, 2));
    print(a.id, 100, at(2026, 6, 2));
    print(b.id, 50.5, at(2026, 6, 3));
    print(b.id, 70, at(2025, 6, 3)); // before the range
    const by = gramsByColorMonth(t.db, range);
    expect(by.colors.map((c) => [c.productId, c.totalG])).toEqual([[white.id, 400], [teal.id, 50.5]]);
    expect(by.colors[0].months.map((m) => m.grams)).toEqual([0, 0, 0, 300, 0, 100]);
    expect(by.other).toBeNull();
    expect(by.totals.at(-1)).toEqual({ month: "2026-06", grams: 150.5 });
    expect(by.totalG).toBe(gramsByMaterialMonth(t.db, range).totalG);
  });

  it("never merges two products of one name and hex, and keeps at most TOP_COLORS", () => {
    const range = resolveStatsRange("6m", NOW);
    for (let i = 0; i < TOP_COLORS + 2; i++) {
      const brand = createBrand(t.db, { name: `Brand ${i}` });
      const p = createProduct(t.db, { brandId: brand.id, material: "PLA", colorName: "Black", storeHex: "#000000", netWeightG: 1000 });
      print(spool(p.id).id, 100 - i, at(2026, 5, 1 + i));
    }
    const by = gramsByColorMonth(t.db, range);
    expect(by.colors).toHaveLength(TOP_COLORS);
    expect(new Set(by.colors.map((c) => c.brandName)).size).toBe(TOP_COLORS);
    expect(by.other?.totalG).toBe(100 - TOP_COLORS + (100 - TOP_COLORS - 1));
    expect(by.totalG).toBe(sum([...by.colors.map((c) => ({ grams: c.totalG })), { grams: by.other!.totalG }]));
  });

  it("is empty without use", () => {
    expect(gramsByColorMonth(t.db, resolveStatsRange("6m", NOW))).toMatchObject({ colors: [], other: null, totalG: 0 });
  });
});
