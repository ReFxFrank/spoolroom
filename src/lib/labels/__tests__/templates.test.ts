import { describe, expect, it } from "vitest";
import { nextCellAfter, placeLabels, planPrint } from "../plan";
import {
  allCells,
  cellRect,
  cellsPerSheet,
  clampNudgeMm,
  DEFAULT_LABEL_TEMPLATE_ID,
  describeCell,
  findLabelTemplate,
  getLabelTemplate,
  isLabelTemplateId,
  LABEL_TEMPLATES,
  PAGE_HEIGHT_PT,
  PAGE_WIDTH_PT,
  sheetGrid,
  type LabelTemplate,
} from "../templates";

const t = (id: string): LabelTemplate => findLabelTemplate(id)!;

describe("label templates", () => {
  it("ship Avery's six QR sheets plus text-only 5167, with 5160 as the default", () => {
    expect(LABEL_TEMPLATES.map((x) => x.id)).toEqual([
      "avery-5160",
      "avery-5163",
      "avery-22805",
      "avery-22806",
      "avery-22807",
      "avery-94103",
      "avery-5167",
    ]);
    expect(DEFAULT_LABEL_TEMPLATE_ID).toBe("avery-5160");
    expect(LABEL_TEMPLATES.filter((x) => x.qrCapable)).toHaveLength(6);
    expect(t("avery-5167").qrCapable).toBe(false);
    expect(t("avery-5167").warning).toMatch(/QR/);
    expect(t("avery-5160").name).toBe("Avery 5160 \u00b7 1 \u00d7 2\u215d in \u00b7 30 per sheet");
    for (const x of LABEL_TEMPLATES) expect(x.sourceUrl).toBe(`https://www.avery.com/templates/${x.sku}`);
  });

  it("match the published counts", () => {
    const counts = Object.fromEntries(LABEL_TEMPLATES.map((x) => [x.sku, cellsPerSheet(x)]));
    expect(counts).toEqual({ "5160": 30, "5163": 10, "22805": 24, "22806": 12, "22807": 12, "94103": 48, "5167": 80 });
  });

  it("place the first and last cells where Avery's blank PDFs draw them (PDF points, origin bottom-left)", () => {
    const close = (a: number, b: number) => expect(a).toBeCloseTo(b, 2);
    const check = (id: string, index: number, x: number, y: number, w: number, h: number) => {
      const c = cellRect(t(id), index);
      close(c.x, x);
      close(c.y, y);
      close(c.width, w);
      close(c.height, h);
    };
    // 5160: 2.625 x 1 in, 3 x 10, top 0.5, left 0.1875, pitch 2.75 x 1.
    check("avery-5160", 0, 13.5, 684, 189, 72);
    check("avery-5160", 29, 409.5, 36, 189, 72);
    // 5163: 4 x 2 in, 2 x 5, top 0.5, left 0.15625, pitch 4.1875 x 2.
    check("avery-5163", 0, 11.25, 612, 288, 144);
    check("avery-5163", 9, 312.75, 36, 288, 144);
    // 22805: 1.5 in squares, left 56.15 pt, pitch 130.55 x 122.4 pt.
    check("avery-22805", 0, 56.15, 648, 108, 108);
    check("avery-22805", 23, 447.8, 36, 108, 108);
    // 22806 / 22807: 2 in, 3 x 4, top/left 0.625, pitch 2.625 in x 185.95 pt.
    check("avery-22806", 0, 45, 603, 144, 144);
    check("avery-22806", 11, 423, 45.15, 144, 144);
    check("avery-22807", 11, 423, 45.15, 144, 144);
    // 94103: 1 in squares, 6 x 8, top/left 0.625, pitch 1.25.
    check("avery-94103", 0, 45, 675, 72, 72);
    check("avery-94103", 47, 495, 45, 72, 72);
    // 5167: 1.75 x 0.5 in, 4 x 20, top 0.5, left 0.3, pitch 2.05 x 0.5.
    check("avery-5167", 79, 464.4, 36, 126, 36);
  });

  it("fit every cell on the page without overlapping a neighbour", () => {
    for (const x of LABEL_TEMPLATES) {
      expect(x.hPitchIn).toBeGreaterThanOrEqual(x.widthIn);
      expect(x.vPitchIn).toBeGreaterThanOrEqual(x.heightIn);
      for (const c of allCells(x)) {
        expect(c.x).toBeGreaterThanOrEqual(0);
        expect(c.y).toBeGreaterThanOrEqual(0);
        expect(c.x + c.width).toBeLessThanOrEqual(PAGE_WIDTH_PT);
        expect(c.y + c.height).toBeLessThanOrEqual(PAGE_HEIGHT_PT);
      }
      // Margins are roughly symmetric, a sanity check on the measured numbers.
      const last = cellRect(x, cellsPerSheet(x) - 1);
      expect(Math.abs(PAGE_WIDTH_PT - (last.x + last.width) - x.leftIn * 72)).toBeLessThan(2);
      expect(Math.abs(last.y - x.topIn * 72)).toBeLessThan(1);
    }
  });

  it("fill row-major and refuse cells off the sheet", () => {
    const c = cellRect(t("avery-5160"), 4);
    expect([c.row, c.col]).toEqual([1, 1]);
    expect(describeCell(t("avery-5160"), 4)).toEqual({ number: 5, row: 2, col: 2 });
    expect(() => cellRect(t("avery-5160"), 30)).toThrow(RangeError);
    expect(() => cellRect(t("avery-5160"), -1)).toThrow(RangeError);
    expect(() => cellRect(t("avery-5160"), 1.5)).toThrow(RangeError);
  });

  it("look up ids, falling back to the default", () => {
    expect(isLabelTemplateId("avery-22807")).toBe(true);
    expect(isLabelTemplateId("avery-9999")).toBe(false);
    expect(isLabelTemplateId(null)).toBe(false);
    expect(getLabelTemplate("nope").id).toBe("avery-5160");
    expect(getLabelTemplate(null).id).toBe("avery-5160");
  });

  it("describe the sheet for a start-cell picker", () => {
    const g = sheetGrid(t("avery-5160"));
    expect(g).toMatchObject({ cols: 3, rows: 10, perSheet: 30, shape: "rect" });
    expect(g.labelAspect).toBeCloseTo(2.625);
    expect(g.pageAspect).toBeCloseTo(8.5 / 11);
    expect(g.cells).toHaveLength(30);
    expect(g.cells[0].left).toBeCloseTo(0.1875 / 8.5);
    expect(g.cells[0].top).toBeCloseTo(0.5 / 11);
    expect(g.cells[29].top + g.cells[29].height).toBeCloseTo(10.5 / 11);
    expect(sheetGrid(t("avery-22807")).cornerFraction).toBe(0.5);
  });
});

describe("nudge", () => {
  it("rounds to 0.25 mm and clamps to \u00b16 mm", () => {
    expect(clampNudgeMm(0.1)).toBe(0);
    expect(clampNudgeMm(0.13)).toBe(0.25);
    expect(clampNudgeMm(-1.3)).toBe(-1.25);
    expect(clampNudgeMm(9)).toBe(6);
    expect(clampNudgeMm(-9)).toBe(-6);
    expect(Object.is(clampNudgeMm(-0.1), 0)).toBe(true);
    expect(clampNudgeMm(Number.NaN)).toBe(0);
  });
});

describe("print plan", () => {
  it("honours the start cell on the first page only", () => {
    const placed = placeLabels(5, 28, 30);
    expect(placed.map((p) => [p.page, p.cell])).toEqual([
      [0, 28],
      [0, 29],
      [1, 0],
      [1, 1],
      [1, 2],
    ]);
    expect(() => placeLabels(1, 30, 30)).toThrow(RangeError);
  });

  it("summarises pages and remembers the next free cell", () => {
    const plan = planPrint(t("avery-5160"), 12, 3);
    expect(plan.pages).toEqual([{ page: 0, firstCell: 3, lastCell: 14, count: 12 }]);
    expect(plan.nextCell).toBe(15);
    expect(plan.lastSheetFull).toBe(false);

    const spill = planPrint(t("avery-5163"), 12, 4);
    expect(spill.pages).toEqual([
      { page: 0, firstCell: 4, lastCell: 9, count: 6 },
      { page: 1, firstCell: 0, lastCell: 5, count: 6 },
    ]);
    expect(spill.nextCell).toBe(6);

    expect(nextCellAfter(20, 10, 30)).toBe(0);
    expect(planPrint(t("avery-5160"), 10, 20).lastSheetFull).toBe(true);
    expect(planPrint(t("avery-5160"), 0, 5)).toMatchObject({ pages: [], nextCell: 5, lastSheetFull: false });
  });
});
