import { describe, expect, it } from "vitest";
import { getLabelTemplate } from "@/lib/labels/templates";
import {
  batchFromPrepared,
  cellState,
  clampStartCell,
  describeStart,
  formatNudge,
  isOpenParam,
  markPrintedSchema,
  nextStartNote,
  parseIdsParam,
  parseNudgeText,
  printButtonLabel,
  printSummary,
  startCellFor,
  stepNudge,
} from "./labels-logic";

const t5160 = getLabelTemplate("avery-5160"); // 30 per sheet, 3 columns
const t5163 = getLabelTemplate("avery-5163"); // 10 per sheet

describe("?ids= parsing", () => {
  it("is null without the parameter and keeps repeats in order", () => {
    expect(parseIdsParam(undefined)).toBeNull();
    expect(parseIdsParam("12, 13,13")).toEqual({ ok: true, ids: [12, 13, 13] });
    expect(parseIdsParam(["4", "5"])).toEqual({ ok: true, ids: [4, 5] });
  });

  it("refuses blanks, junk and too many", () => {
    expect(parseIdsParam("")?.ok).toBe(false);
    expect(parseIdsParam("1,x")?.ok).toBe(false);
    expect(parseIdsParam("0")?.ok).toBe(false);
    expect(parseIdsParam(Array.from({ length: 301 }, (_, i) => i + 1).join(","))?.ok).toBe(false);
  });

  it("reads ?open=1", () => {
    expect(isOpenParam("1")).toBe(true);
    expect(isOpenParam("true")).toBe(true);
    expect(isOpenParam(undefined)).toBe(false);
    expect(isOpenParam("0")).toBe(false);
  });
});

describe("start cell", () => {
  it("prefills the remembered next cell only for its template", () => {
    expect(startCellFor({ templateId: "avery-5160", index: 7 }, "avery-5160")).toBe(7);
    expect(startCellFor({ templateId: "avery-5160", index: 7 }, "avery-5163")).toBe(0);
    expect(startCellFor(null, "avery-5160")).toBe(0);
    // A stale index past the sheet falls back to the first label.
    expect(startCellFor({ templateId: "avery-5163", index: 40 }, "avery-5163")).toBe(0);
  });

  it("clamps onto the sheet and names it 1-based", () => {
    expect(clampStartCell(t5163, 99)).toBe(9);
    expect(clampStartCell(t5163, -3)).toBe(0);
    expect(describeStart(t5160, 0)).toBe("label #1 (row 1, column 1)");
    expect(describeStart(t5160, 4)).toBe("label #5 (row 2, column 2)");
  });

  it("colors cells used / start / print / free", () => {
    expect([0, 1, 2, 3, 4, 5].map((i) => cellState(i, 2, 3))).toEqual(["used", "used", "start", "print", "print", "free"]);
  });
});

describe("print summary", () => {
  it("describes one sheet and overflow onto more", () => {
    expect(printSummary(t5160, 1, 3)).toBe("1 label: #4 on this sheet.");
    expect(printSummary(t5160, 12, 3)).toBe("12 labels: #4 to #15 on this sheet.");
    expect(printSummary(t5163, 25, 8)).toBe("25 labels: #9 to #10 on this sheet, then 3 more sheets (23 labels).");
    expect(printSummary(t5160, 0, 0)).toBe("Pick at least one spool.");
  });

  it("says where the next print starts", () => {
    expect(nextStartNote(t5160, 12, 3)).toBe("Next print starts at label #16.");
    expect(nextStartNote(t5163, 2, 8)).toMatch(/new one/);
  });

  it("labels the button", () => {
    expect(printButtonLabel(1)).toBe("Print 1 label");
    expect(printButtonLabel(12)).toBe("Print 12 labels");
  });
});

describe("batch to confirm", () => {
  const requested = { spoolIds: [1, 2, 3], templateId: "avery-5160", start: 4, count: 3 };

  it("prefers what the server put in the PDF (headers)", () => {
    expect(
      batchFromPrepared({ spoolIds: [2, 3], templateId: "avery-5163", startCell: 0, count: 2 }, requested),
    ).toEqual({ spoolIds: [2, 3], templateId: "avery-5163", start: 0, count: 2 });
  });

  it("falls back to the request when headers are missing", () => {
    expect(batchFromPrepared({ spoolIds: [], templateId: null, startCell: null, count: 0 }, requested)).toEqual(requested);
    expect(batchFromPrepared({ spoolIds: [], templateId: "bogus", startCell: null, count: 0 }, requested).templateId).toBe(
      "avery-5160",
    );
  });
});

describe("mark printed form", () => {
  it("parses the hidden fields", () => {
    expect(markPrintedSchema.parse({ spoolIds: "5,6,6", templateId: "avery-5160", start: "29", count: "3" })).toEqual({
      spoolIds: [5, 6, 6],
      templateId: "avery-5160",
      start: 29,
      count: 3,
    });
  });

  it("refuses a start off the sheet, an unknown sheet and no ids", () => {
    expect(markPrintedSchema.safeParse({ spoolIds: "5", templateId: "avery-5163", start: "10", count: "1" }).success).toBe(false);
    expect(markPrintedSchema.safeParse({ spoolIds: "5", templateId: "avery-9999", start: "0", count: "1" }).success).toBe(false);
    expect(markPrintedSchema.safeParse({ spoolIds: "", templateId: "avery-5160", start: "0", count: "1" }).success).toBe(false);
    expect(markPrintedSchema.safeParse({ spoolIds: "5", templateId: "avery-5160", start: "0", count: "0" }).success).toBe(false);
  });
});

describe("nudge", () => {
  it("steps by 0.25 within ±6", () => {
    expect(stepNudge(0, 0.25)).toBe(0.25);
    expect(stepNudge(5.9, 0.25)).toBe(6);
    expect(stepNudge(-6, -0.25)).toBe(-6);
  });

  it("formats and parses typed values", () => {
    expect(formatNudge(0)).toBe("0 mm");
    expect(formatNudge(1.5)).toBe("+1.5 mm");
    expect(formatNudge(-0.25)).toBe("−0.25 mm");
    expect(parseNudgeText("0,5")).toBe(0.5);
    expect(parseNudgeText("−1.3")).toBe(-1.25);
    expect(parseNudgeText("9")).toBe(6);
    expect(parseNudgeText("abc")).toBeNull();
    expect(parseNudgeText("")).toBeNull();
  });
});
