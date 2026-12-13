import { describe, expect, it } from "vitest";
import { CSV_BOM, csvCell, csvDate, csvDateTime, csvGrams, csvMoney, toCsv } from "../csv";
import { parseExportKind } from "../service";

describe("csvCell", () => {
  it("leaves plain values alone", () => {
    expect(csvCell("PLA Basic")).toBe("PLA Basic");
    expect(csvCell(812.5)).toBe("812.5");
    expect(csvCell(0)).toBe("0");
    expect(csvCell(null)).toBe("");
    expect(csvCell(undefined)).toBe("");
    expect(csvCell(Number.NaN)).toBe("");
    expect(csvCell(true)).toBe("yes");
  });
  it("quotes commas, quotes and newlines, doubling quotes", () => {
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("line1\nline2")).toBe('"line1\nline2"');
    expect(csvCell("line1\r\nline2")).toBe('"line1\r\nline2"');
  });
  it("neutralizes spreadsheet formulas", () => {
    expect(csvCell("=SUM(A1:A9)")).toBe("'=SUM(A1:A9)");
    expect(csvCell("+1 555")).toBe("'+1 555");
    expect(csvCell("-2")).toBe("'-2");
    expect(csvCell("@cmd")).toBe("'@cmd");
    expect(csvCell("\tx")).toBe("'\tx");
    expect(csvCell("\rx")).toBe(`"'\rx"`);
    expect(csvCell('=HYPERLINK("http://x","y")')).toBe(`"'=HYPERLINK(""http://x"",""y"")"`);
    // Numbers we generate are not strings and are never prefixed.
    expect(csvCell(-2)).toBe("-2");
  });
  it("formats money, grams and local dates", () => {
    expect(csvMoney(2490)).toBe("24.90");
    expect(csvMoney(null)).toBeNull();
    expect(csvGrams(812.46)).toBe(812.5);
    expect(csvGrams(-3.04)).toBe(-3);
    expect(csvDate(new Date(2026, 11, 3, 23, 59))).toBe("2026-12-03");
    expect(csvDateTime(new Date(2026, 11, 3, 4, 5, 9))).toBe("2026-12-03 04:05:09");
    expect(csvDateTime(null)).toBeNull();
    expect(parseExportKind("spools.csv")).toBe("spools");
    expect(parseExportKind("nope")).toBeNull();
  });
  it("toCsv adds the BOM, CRLF line endings and a trailing CRLF", () => {
    const text = toCsv(["a", "b"], [["1", 2], [null, "x,y"]]);
    expect(text).toBe(`${CSV_BOM}a,b\r\n1,2\r\n,"x,y"\r\n`);
  });
});
