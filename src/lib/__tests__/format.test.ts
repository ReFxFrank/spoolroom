import { describe, expect, it } from "vitest";
import {
  formatDate,
  formatDateInput,
  formatGrams,
  formatKg,
  formatMoney,
  formatPercent,
  formatReady,
  formatTime,
  parseDateInput,
  parseGramsText,
  parseMoneyToCents,
  stripThousandsSeparators,
} from "@/lib/format";
import { spoolCreateSchema, weighInSchema } from "@/lib/inventory/schemas";

describe("formatGrams", () => {
  it("rounds to whole grams with thousands separators", () => {
    expect(formatGrams(812)).toBe("812 g");
    expect(formatGrams(812.4)).toBe("812 g");
    expect(formatGrams(812.6)).toBe("813 g");
    expect(formatGrams(1000)).toBe("1,000 g");
    expect(formatGrams(12345.6)).toBe("12,346 g");
  });
  it("keeps one decimal under 10 g", () => {
    expect(formatGrams(4.46)).toBe("4.5 g");
    expect(formatGrams(9.94)).toBe("9.9 g");
    expect(formatGrams(0)).toBe("0 g");
    expect(formatGrams(-0.04)).toBe("0 g");
    expect(formatGrams(-12)).toBe("-12 g");
  });
  it("shows a dash for missing values", () => {
    expect(formatGrams(null)).toBe("—");
    expect(formatGrams(undefined)).toBe("—");
    expect(formatGrams(Number.NaN)).toBe("—");
  });
});

describe("formatKg / formatPercent", () => {
  it("formats kilograms with one decimal", () => {
    expect(formatKg(12345)).toBe("12.3 kg");
    expect(formatKg(1000)).toBe("1.0 kg");
    expect(formatKg(0)).toBe("0.0 kg");
  });
  it("formats whole percents", () => {
    expect(formatPercent(73.4)).toBe("73%");
    expect(formatPercent(0)).toBe("0%");
    expect(formatPercent(100)).toBe("100%");
  });
});

describe("money", () => {
  it("formats cents", () => {
    expect(formatMoney(2499)).toBe("$24.99");
    expect(formatMoney(0)).toBe("$0.00");
    expect(formatMoney(123456)).toBe("$1,234.56");
    expect(formatMoney(null)).toBe("—");
    expect(formatMoney(2499, "EUR")).toBe("€24.99");
    expect(formatMoney(2499, "nope")).toBe("24.99 NOPE");
  });
  it("parses typed amounts to cents", () => {
    expect(parseMoneyToCents("24.99")).toBe(2499);
    expect(parseMoneyToCents("$24.99")).toBe(2499);
    expect(parseMoneyToCents(" 24 ")).toBe(2400);
    expect(parseMoneyToCents("24.9")).toBe(2490);
    expect(parseMoneyToCents(".99")).toBe(99);
    expect(parseMoneyToCents("1,024.50")).toBe(102450);
    expect(parseMoneyToCents("0")).toBe(0);
    // 0.1 + 0.2 style float traps don't apply: integer math
    expect(parseMoneyToCents("19.99")).toBe(1999);
  });
  it("returns null for blank or invalid input", () => {
    for (const bad of ["", "   ", "abc", "-3", "1.999", "1.2.3", ".", "$", null, undefined]) {
      expect(parseMoneyToCents(bad as string | null | undefined)).toBeNull();
    }
  });
  it("refuses a decimal comma instead of reading it as thousands", () => {
    expect(parseMoneyToCents("24,99")).toBeNull();
    expect(parseMoneyToCents("1,2,3")).toBeNull();
    expect(parseMoneyToCents("1,24")).toBeNull();
    expect(parseMoneyToCents("1,234")).toBe(123400);
    expect(parseMoneyToCents("$12,345.60")).toBe(1234560);
    // The zod money field then reports it rather than saving $2,499.00.
    expect(spoolCreateSchema.safeParse({ productId: 1, pricePaidCents: "24,99" }).success).toBe(false);
  });
});

describe("number text", () => {
  it("strips proper thousands groups only", () => {
    expect(stripThousandsSeparators("1,234.5")).toBe("1234.5");
    expect(stripThousandsSeparators("12,345,678")).toBe("12345678");
    expect(stripThousandsSeparators("812")).toBe("812");
    expect(stripThousandsSeparators("812,5")).toBeNull();
    expect(stripThousandsSeparators("1,23")).toBeNull();
    expect(stripThousandsSeparators(",123")).toBeNull();
  });
  it("parses grams with an optional unit, refusing decimal commas", () => {
    expect(parseGramsText("812")).toBe(812);
    expect(parseGramsText(" 812.5 ")).toBe(812.5);
    expect(parseGramsText("1,062 g")).toBe(1062);
    expect(parseGramsText("1062G")).toBe(1062);
    expect(parseGramsText("5.")).toBe(5);
    expect(parseGramsText(".5")).toBe(0.5);
    expect(parseGramsText("-5")).toBe(-5);
    for (const bad of ["", " g", "812,5", "abc", "1.2.3", "12 kg", null, undefined]) {
      expect(parseGramsText(bad as string | null | undefined)).toBeNull();
    }
  });
  it("the server's gram fields read text the same way", () => {
    expect(weighInSchema.parse({ spoolId: 1, grossG: "1062 g" }).grossG).toBe(1062);
    expect(weighInSchema.parse({ spoolId: 1, grossG: "1,062" }).grossG).toBe(1062);
    expect(weighInSchema.safeParse({ spoolId: 1, grossG: "812,5" }).success).toBe(false);
  });
});

describe("dates", () => {
  it("formats display dates", () => {
    expect(formatDate(new Date(2026, 11, 12))).toBe("Dec 12, 2026");
    expect(formatDate(new Date(2026, 11, 12).getTime())).toBe("Dec 12, 2026");
    expect(formatDate(null)).toBe("—");
  });
  it("round-trips <input type=date> values in local time", () => {
    const d = parseDateInput("2026-12-12")!;
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(11);
    expect(d.getDate()).toBe(12);
    expect(d.getHours()).toBe(0);
    expect(formatDateInput(d)).toBe("2026-12-12");
    expect(formatDateInput(new Date(2026, 0, 5, 23, 59))).toBe("2026-01-05");
    expect(formatDateInput(null)).toBe("");
  });
  it("says a time of day", () => {
    expect(formatTime(new Date(2026, 11, 21, 18, 40))).toBe("6:40 PM");
    expect(formatTime(new Date(2026, 11, 21, 0, 5))).toBe("12:05 AM");
    expect(formatTime(null)).toBe("—");
  });
  it("says when something is ready as short as it can", () => {
    const now = new Date(2026, 11, 21, 23, 30); // a Monday
    expect(formatReady(new Date(2026, 11, 21, 23, 55), now)).toBe("11:55 PM");
    expect(formatReady(new Date(2026, 11, 22, 1, 20), now)).toBe("tomorrow 1:20 AM");
    expect(formatReady(new Date(2026, 11, 23, 1, 20), now)).toBe("Wed 1:20 AM");
    expect(formatReady(new Date(2026, 11, 27, 9, 0).getTime(), now)).toBe("Sun 9:00 AM");
    expect(formatReady(new Date(2026, 11, 28, 9, 0), now)).toBe("Dec 28, 2026");
    expect(formatReady(null, now)).toBe("—");
  });
  it("rejects malformed and impossible dates", () => {
    for (const bad of ["", "2026-02-30", "2026-13-01", "12/12/2026", "2026-1-1", null, undefined]) {
      expect(parseDateInput(bad as string | null | undefined)).toBeNull();
    }
  });
});
