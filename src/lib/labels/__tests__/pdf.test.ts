import { PDFDocument, PDFPage, PrintScaling } from "pdf-lib";
import { readBarcodes } from "zxing-wasm/reader";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  detailsText,
  drawQr,
  hexToRgb,
  LabelRenderError,
  labelQrMatrix,
  productText,
  renderAlignmentTest,
  renderLabelSheets,
  type LabelContent,
} from "../pdf";
import { LABEL_TEMPLATES } from "../templates";

const URL_42 = "https://spoolroom.my.test/s/S-0042";

function label(overrides: Partial<LabelContent> = {}): LabelContent {
  return {
    code: "S-0042",
    url: URL_42,
    brandName: "Bambu Lab",
    line: "PLA Basic",
    material: "PLA",
    colorName: "Jade White",
    hex: "#FFFFFF",
    modifiers: [],
    netWeightG: 1000,
    receivedOrCreatedAt: new Date(2026, 11, 12),
    batchNumber: null,
    ...overrides,
  };
}

function many(count: number): LabelContent[] {
  return Array.from({ length: count }, (_, i) => {
    const code = `S-${String(i + 1).padStart(4, "0")}`;
    return label({ code, url: `https://spoolroom.my.test/s/${code}` });
  });
}

/** Rasterizes a module matrix (4 px per module) and decodes it with ZXing. */
async function decodeMatrix(matrix: readonly (readonly boolean[])[]): Promise<string[]> {
  const scale = 4;
  const size = matrix.length * scale;
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const v = matrix[Math.floor(y / scale)][Math.floor(x / scale)] ? 0 : 255;
      const i = (y * size + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = v;
      data[i + 3] = 255;
    }
  }
  const results = await readBarcodes({ data, width: size, height: size, colorSpace: "srgb" } as ImageData, {
    formats: ["QRCode"],
    tryHarder: true,
  });
  return results.map((r) => r.text);
}

type Rect = { x: number; y: number; w: number; h: number };

/** Parses the run rectangles drawQr emits ("M x y h w v m h -w z"). */
function parseRuns(d: string): Rect[] {
  return [...d.matchAll(/M([\d.]+) ([\d.]+)h([\d.]+)v([\d.]+)h-[\d.]+z/g)].map((m) => ({
    x: Number(m[1]),
    y: Number(m[2]),
    w: Number(m[3]),
    h: Number(m[4]),
  }));
}

/** Rebuilds the module matrix from drawn runs by sampling each module center. */
function matrixFromRuns(runs: Rect[], modules: number, moduleSize: number): boolean[][] {
  return Array.from({ length: modules }, (_, r) =>
    Array.from({ length: modules }, (_, c) => {
      const px = (c + 0.5) * moduleSize;
      const py = (r + 0.5) * moduleSize;
      return runs.some((q) => px >= q.x && px <= q.x + q.w && py >= q.y && py <= q.y + q.h);
    }),
  );
}

afterEach(() => vi.restoreAllMocks());

describe("QR codes", () => {
  it("encode the spool URL at version 3 (29 modules + 4-module quiet zone) and decode back", async () => {
    const m = labelQrMatrix(URL_42);
    expect(m).toHaveLength(37);
    // Quiet zone: the outer 4 rows and columns are light.
    for (let i = 0; i < 37; i++) {
      for (const j of [0, 1, 2, 3, 33, 34, 35, 36]) {
        expect(m[i][j]).toBe(false);
        expect(m[j][i]).toBe(false);
      }
    }
    expect(await decodeMatrix(m)).toEqual([URL_42]);
  });

  it("draw as merged row runs that still decode", async () => {
    const matrix = labelQrMatrix(URL_42);
    let path = "";
    const page = { drawSvgPath: (d: string) => (path = d) } as unknown as PDFPage;
    drawQr(page, matrix, 0, 0, matrix.length * 4);
    const runs = parseRuns(path);
    const darkModules = matrix.flat().filter(Boolean).length;
    expect(runs.length).toBeGreaterThan(0);
    expect(runs.length).toBeLessThan(darkModules); // runs merge neighbours
    expect(await decodeMatrix(matrixFromRuns(runs, matrix.length, 4))).toEqual([URL_42]);
  });
});

describe("label text", () => {
  it("names the product by brand and line, or brand and material", () => {
    expect(productText({ brandName: "Bambu Lab", line: "PLA Basic", material: "PLA" })).toBe("Bambu Lab PLA Basic");
    expect(productText({ brandName: "Polymaker", line: null, material: "PETG" })).toBe("Polymaker PETG");
    expect(productText({ brandName: "Elegoo", line: "Elegoo Rapid PLA+", material: "PLA" })).toBe("Elegoo Rapid PLA+");
  });

  it("shows weight and date", () => {
    expect(detailsText({ netWeightG: 1000, receivedOrCreatedAt: new Date(2026, 11, 12) })).toBe("1,000 g \u00b7 2026-12-12");
    expect(detailsText({ netWeightG: 0, receivedOrCreatedAt: new Date(2026, 0, 2) })).toBe("2026-01-02");
  });

  it("parses swatch hex values, ignoring AMS alpha", () => {
    expect(hexToRgb("#FF8000")).toMatchObject({ red: 1, green: 128 / 255, blue: 0 });
    expect(hexToRgb("#FF8000FF")).toMatchObject({ red: 1 });
    expect(hexToRgb(null)).toBeNull();
    expect(hexToRgb("orange")).toBeNull();
  });
});

describe("renderLabelSheets", () => {
  it("makes a US Letter PDF that asks viewers not to scale", async () => {
    const bytes = await renderLabelSheets({ labels: many(3), templateId: "avery-5160" });
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(1);
    const { width, height } = doc.getPage(0).getSize();
    expect([width, height]).toEqual([612, 792]);
    expect(doc.catalog.getViewerPreferences()?.getPrintScaling()).toBe(PrintScaling.None);
    expect(doc.getTitle()).toBe("SPOOLROOM labels");
  });

  it("starts at the chosen cell on page 1 only and continues on new pages", async () => {
    const pages = async (count: number, startCell: number, templateId = "avery-5160") =>
      (await PDFDocument.load(await renderLabelSheets({ labels: many(count), templateId, startCell }))).getPageCount();
    expect(await pages(30, 0)).toBe(1);
    expect(await pages(31, 0)).toBe(2);
    expect(await pages(2, 28)).toBe(1);
    expect(await pages(3, 28)).toBe(2);
    expect(await pages(5, 28)).toBe(2);
    expect(await pages(21, 9, "avery-5163")).toBe(3);
  });

  it("draws a scannable QR for every label, in fill order", async () => {
    const spy = vi.spyOn(PDFPage.prototype, "drawSvgPath");
    const labels = many(4);
    await renderLabelSheets({ labels, templateId: "avery-5160", startCell: 2 });
    const qrPaths = spy.mock.calls.map((c) => c[0]).filter((d) => parseRuns(d).length > 20);
    expect(qrPaths).toHaveLength(4);
    const decoded: string[] = [];
    for (const d of qrPaths) {
      const runs = parseRuns(d);
      // The leftmost dark module is the finder pattern's edge, 4 modules in (quiet zone).
      const moduleSize = Math.min(...runs.map((r) => r.x)) / 4;
      decoded.push(...(await decodeMatrix(matrixFromRuns(runs, 37, moduleSize))));
    }
    expect(decoded).toEqual(labels.map((l) => l.url));
  });

  it("renders every template, including round, tiny and text-only ones, with awkward text", async () => {
    const awkward = label({
      brandName: "\u00dcn\u00efcode \u{1f9ea} Filaments \u0141td",
      line: "Silk+ Dual-Color \u6771\u4eac Gradient Edition With A Very Long Name",
      colorName: "Galaxy \u{1f30c} Purple \u2194 Teal shimmer with sparkles",
      hex: null,
      modifiers: ["Silk", "Dual color"],
      batchNumber: "B-2026-12",
      netWeightG: 750,
    });
    for (const t of LABEL_TEMPLATES) {
      const bytes = await renderLabelSheets({
        labels: [label(), awkward, label({ hex: "#000000FF", colorName: "" })],
        templateId: t.id,
        showOutlines: true,
        nudgeMm: { x: 1.5, y: -0.75 },
      });
      const doc = await PDFDocument.load(bytes);
      expect(doc.getPageCount()).toBe(1);
    }
  });

  it("skips the QR on text-only sheets", async () => {
    const spy = vi.spyOn(PDFPage.prototype, "drawSvgPath");
    await renderLabelSheets({ labels: many(2), templateId: "avery-5167" });
    expect(spy.mock.calls.filter((c) => parseRuns(c[0]).length > 20)).toHaveLength(0);
  });

  it("stays small: a full 5160 sheet is well under 100 KB", async () => {
    const bytes = await renderLabelSheets({ labels: many(30), templateId: "avery-5160" });
    expect(bytes.byteLength).toBeLessThan(100_000);
  });

  it("refuses unknown templates, bad start cells and empty requests", async () => {
    const code = async (p: Promise<unknown>) => {
      try {
        await p;
        return null;
      } catch (e) {
        return e instanceof LabelRenderError ? e.code : "other";
      }
    };
    expect(await code(renderLabelSheets({ labels: many(1), templateId: "avery-0000" }))).toBe("unknown_template");
    expect(await code(renderLabelSheets({ labels: many(1), templateId: "avery-5160", startCell: 30 }))).toBe("bad_start");
    expect(await code(renderLabelSheets({ labels: many(1), templateId: "avery-5160", startCell: -1 }))).toBe("bad_start");
    expect(await code(renderLabelSheets({ labels: [], templateId: "avery-5160" }))).toBe("no_labels");
  });
});

describe("renderAlignmentTest", () => {
  it("makes one unscaled letter page for every template", async () => {
    for (const t of LABEL_TEMPLATES) {
      const doc = await PDFDocument.load(await renderAlignmentTest(t.id, { x: 0.5, y: -0.25 }));
      expect(doc.getPageCount()).toBe(1);
      expect(doc.getPage(0).getSize()).toEqual({ width: 612, height: 792 });
      expect(doc.catalog.getViewerPreferences()?.getPrintScaling()).toBe(PrintScaling.None);
    }
  });

  it("refuses an unknown template", async () => {
    await expect(renderAlignmentTest("nope")).rejects.toBeInstanceOf(LabelRenderError);
  });
});
