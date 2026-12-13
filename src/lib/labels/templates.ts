/**
 * Letter-size label sheet layouts (pure, client-safe).
 *
 * Every number comes from the vector cell outlines in Avery's own blank PDF template for that SKU
 * (the "Download blank template" PDF on avery.com/templates/<sku>), measured in Phase 2 research.
 * Label size and count also match the avery.com product titles. Open-source label databases
 * (gLabels, LibreOffice) disagree with Avery in places, so Avery's PDF is the authority; the
 * calibration nudge in Settings covers the rest.
 *
 * Geometry is in inches as published. `cellRect` turns it into PDF points with the origin at the
 * bottom-left of a 612 x 792 pt US Letter page, the way pdf-lib draws.
 */

export const PAGE_WIDTH_PT = 612;
export const PAGE_HEIGHT_PT = 792;
export const PT_PER_IN = 72;
export const PT_PER_MM = 72 / 25.4;

/** Content inset inside every cell (1/16 in, as gLabels uses for 5160) so ~1 mm of misfeed never clips. */
export const LABEL_INSET_PT = PT_PER_IN / 16;

export type LabelShape = "rect" | "round";

export interface LabelTemplate {
  /** Stable id stored in settings, e.g. "avery-5160". */
  id: string;
  /** Avery SKU as printed on the box. */
  sku: string;
  /** Picker label, e.g. "Avery 5160 · 1 × 2⅝ in · 30 per sheet". */
  name: string;
  /** What the sheet is good for, one sentence. */
  description: string;
  /** Other SKUs with the same layout (from Avery's compatibility lists). */
  compatible: readonly string[];
  widthIn: number;
  heightIn: number;
  cols: number;
  rows: number;
  /** Page top edge to the top of the first row. */
  topIn: number;
  /** Page left edge to the left of the first column. */
  leftIn: number;
  /** Left edge to left edge of neighbouring columns. */
  hPitchIn: number;
  /** Top edge to top edge of neighbouring rows. */
  vPitchIn: number;
  shape: LabelShape;
  /** Corner radius of a rect label (0 = square corners). Ignored for round labels. */
  cornerIn: number;
  /** False when a QR on this label would have modules below GS1's 0.396 mm minimum (text only). */
  qrCapable: boolean;
  /** Shown next to the template in pickers when set. */
  warning?: string;
  /** Avery template page the numbers were checked against. */
  sourceUrl: string;
  /** Avery blank PDF template id the cell outlines were measured from. */
  blankPdf: string;
}

const pt = (points: number) => points / PT_PER_IN;

export const LABEL_TEMPLATES = [
  {
    id: "avery-5160",
    sku: "5160",
    name: "Avery 5160 · 1 × 2⅝ in · 30 per sheet",
    description: "Address labels most people already own. QR on the left, code, product, color and date on the right. Fits a spool flange.",
    compatible: ["8160", "5260", "5960", "18160"],
    widthIn: 2.625,
    heightIn: 1,
    cols: 3,
    rows: 10,
    topIn: 0.5,
    leftIn: 0.1875,
    hPitchIn: 2.75,
    vPitchIn: 1,
    shape: "rect",
    cornerIn: 0.1,
    qrCapable: true,
    sourceUrl: "https://www.avery.com/templates/5160",
    blankPdf: "U-0087-01",
  },
  {
    id: "avery-5163",
    sku: "5163",
    name: "Avery 5163 · 2 × 4 in · 10 per sheet",
    description: "Shipping labels for dry boxes and shelves. The bigger QR reads from farther away.",
    compatible: ["8163", "5263", "18163"],
    widthIn: 4,
    heightIn: 2,
    cols: 2,
    rows: 5,
    topIn: 0.5,
    leftIn: 0.15625,
    hPitchIn: 4.1875,
    vPitchIn: 2,
    shape: "rect",
    cornerIn: 0.2,
    qrCapable: true,
    sourceUrl: "https://www.avery.com/templates/5163",
    blankPdf: "U-0090-01",
  },
  {
    id: "avery-22805",
    sku: "22805",
    name: "Avery 22805 · 1½ in square · 24 per sheet",
    description: "Small squares for spool sides. QR on top, code and color below.",
    compatible: [],
    widthIn: 1.5,
    heightIn: 1.5,
    cols: 4,
    rows: 6,
    topIn: 0.5,
    leftIn: pt(56.15),
    hPitchIn: pt(130.55),
    vPitchIn: pt(122.4),
    shape: "rect",
    cornerIn: 0,
    qrCapable: true,
    sourceUrl: "https://www.avery.com/templates/22805",
    blankPdf: "U-0430-01",
  },
  {
    id: "avery-22806",
    sku: "22806",
    name: "Avery 22806 · 2 in square · 12 per sheet",
    description: "Large squares for boxes and bins. QR on top, every detail below.",
    compatible: ["22816", "22960", "80510"],
    widthIn: 2,
    heightIn: 2,
    cols: 3,
    rows: 4,
    topIn: 0.625,
    leftIn: 0.625,
    hPitchIn: 2.625,
    vPitchIn: pt(185.95),
    shape: "rect",
    cornerIn: 0,
    qrCapable: true,
    sourceUrl: "https://www.avery.com/templates/22806",
    blankPdf: "U-0431-01",
  },
  {
    id: "avery-22807",
    sku: "22807",
    name: "Avery 22807 · 2 in round · 12 per sheet",
    description: "Round labels for spool sides and hubs.",
    compatible: ["22817", "22825"],
    widthIn: 2,
    heightIn: 2,
    cols: 3,
    rows: 4,
    topIn: 0.625,
    leftIn: 0.625,
    hPitchIn: 2.625,
    vPitchIn: pt(185.95),
    shape: "round",
    cornerIn: 0,
    qrCapable: true,
    sourceUrl: "https://www.avery.com/templates/22807",
    blankPdf: "U-0435-01",
  },
  {
    id: "avery-94103",
    sku: "94103",
    name: "Avery 94103 · 1 in square · 48 per sheet",
    description: "Mini squares: QR and spool code only.",
    compatible: [],
    widthIn: 1,
    heightIn: 1,
    cols: 6,
    rows: 8,
    topIn: 0.625,
    leftIn: 0.625,
    hPitchIn: 1.25,
    vPitchIn: 1.25,
    shape: "rect",
    cornerIn: pt(2.23),
    qrCapable: true,
    sourceUrl: "https://www.avery.com/templates/94103",
    blankPdf: "U-1203-01",
  },
  {
    id: "avery-5167",
    sku: "5167",
    name: "Avery 5167 · ½ × 1¾ in · 80 per sheet",
    description: "Return-address strips: code and color as text, no QR.",
    compatible: ["8167"],
    widthIn: 1.75,
    heightIn: 0.5,
    cols: 4,
    rows: 20,
    topIn: 0.5,
    leftIn: 0.3,
    hPitchIn: 2.05,
    vPitchIn: 0.5,
    shape: "rect",
    cornerIn: 0.05,
    qrCapable: false,
    warning: "Too small for a scannable QR code (modules would be about 0.3 mm), so these print text only.",
    sourceUrl: "https://www.avery.com/templates/5167",
    blankPdf: "U-0093-01",
  },
] as const satisfies readonly LabelTemplate[];

export type LabelTemplateId = (typeof LABEL_TEMPLATES)[number]["id"];

export const LABEL_TEMPLATE_IDS = LABEL_TEMPLATES.map((t) => t.id) as readonly LabelTemplateId[];

/** The most common sheet a hobbyist already owns; its 1 × 2⅝ in strip suits a spool flange. */
export const DEFAULT_LABEL_TEMPLATE_ID: LabelTemplateId = "avery-5160";

export function isLabelTemplateId(id: unknown): id is LabelTemplateId {
  return typeof id === "string" && (LABEL_TEMPLATE_IDS as readonly string[]).includes(id);
}

/** The template with this id, or undefined. */
export function findLabelTemplate(id: string | null | undefined): LabelTemplate | undefined {
  return LABEL_TEMPLATES.find((t) => t.id === id);
}

/** The template with this id, or the default when the id is missing or unknown. */
export function getLabelTemplate(id: string | null | undefined): LabelTemplate {
  return findLabelTemplate(id) ?? findLabelTemplate(DEFAULT_LABEL_TEMPLATE_ID)!;
}

/** Labels per sheet. */
export function cellsPerSheet(template: Pick<LabelTemplate, "cols" | "rows">): number {
  return template.cols * template.rows;
}

export interface CellRect {
  index: number;
  /** 0-based, top row first. */
  row: number;
  /** 0-based, left column first. */
  col: number;
  /** Left edge in PDF points. */
  x: number;
  /** Bottom edge in PDF points (origin bottom-left, y up). */
  y: number;
  width: number;
  height: number;
}

/**
 * Cell `index` (0-based, row-major: left to right, then top to bottom, as Word and gLabels fill)
 * in PDF points with the origin at the page's bottom-left corner.
 */
export function cellRect(template: LabelTemplate, index: number): CellRect {
  const total = cellsPerSheet(template);
  if (!Number.isInteger(index) || index < 0 || index >= total) {
    throw new RangeError(`Cell ${index} is outside ${template.id} (0-${total - 1}).`);
  }
  const row = Math.floor(index / template.cols);
  const col = index % template.cols;
  const width = template.widthIn * PT_PER_IN;
  const height = template.heightIn * PT_PER_IN;
  const x = (template.leftIn + col * template.hPitchIn) * PT_PER_IN;
  const y = PAGE_HEIGHT_PT - (template.topIn + row * template.vPitchIn + template.heightIn) * PT_PER_IN;
  return { index, row, col, x, y, width, height };
}

/** Every cell of one sheet, in fill order. */
export function allCells(template: LabelTemplate): CellRect[] {
  return Array.from({ length: cellsPerSheet(template) }, (_, i) => cellRect(template, i));
}

export interface SheetGridCell {
  index: number;
  row: number;
  col: number;
  /** Position and size as fractions of the page (0-1), origin top-left, for drawing a scaled sheet. */
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface SheetGrid {
  templateId: string;
  cols: number;
  rows: number;
  perSheet: number;
  shape: LabelShape;
  /** Label width / height. */
  labelAspect: number;
  /** Page width / height (8.5 / 11). */
  pageAspect: number;
  /** Corner radius as a fraction of the label width (for CSS border-radius on a scaled cell). */
  cornerFraction: number;
  cells: SheetGridCell[];
}

/**
 * The sheet laid out for a start-cell picker: rows, columns and each cell as page fractions (origin
 * top-left, like CSS), so the UI can draw the real sheet to scale.
 */
export function sheetGrid(template: LabelTemplate): SheetGrid {
  const pageW = PAGE_WIDTH_PT / PT_PER_IN;
  const pageH = PAGE_HEIGHT_PT / PT_PER_IN;
  const cells: SheetGridCell[] = [];
  for (let i = 0; i < cellsPerSheet(template); i++) {
    const row = Math.floor(i / template.cols);
    const col = i % template.cols;
    cells.push({
      index: i,
      row,
      col,
      left: (template.leftIn + col * template.hPitchIn) / pageW,
      top: (template.topIn + row * template.vPitchIn) / pageH,
      width: template.widthIn / pageW,
      height: template.heightIn / pageH,
    });
  }
  return {
    templateId: template.id,
    cols: template.cols,
    rows: template.rows,
    perSheet: cellsPerSheet(template),
    shape: template.shape,
    labelAspect: template.widthIn / template.heightIn,
    pageAspect: pageW / pageH,
    cornerFraction: template.shape === "round" ? 0.5 : template.cornerIn / template.widthIn,
    cells,
  };
}

/** Human cell name: 1-based "label #N, row R, column C". */
export function describeCell(template: LabelTemplate, index: number): { number: number; row: number; col: number } {
  const c = cellRect(template, index);
  return { number: index + 1, row: c.row + 1, col: c.col + 1 };
}

// ---------------------------------------------------------------------------
// Printer calibration (Settings > Labels)
// ---------------------------------------------------------------------------

/** The nudge is clamped to this many mm either way. Bigger errors come from the print dialog's scale. */
export const LABEL_NUDGE_LIMIT_MM = 6;
/** Nudge steps in mm. */
export const LABEL_NUDGE_STEP_MM = 0.25;

/** Rounds a nudge to 0.25 mm and clamps it to ±6 mm (never returns -0). */
export function clampNudgeMm(mm: number): number {
  if (!Number.isFinite(mm)) return 0;
  const stepped = Math.round(mm / LABEL_NUDGE_STEP_MM) * LABEL_NUDGE_STEP_MM;
  const clamped = Math.min(LABEL_NUDGE_LIMIT_MM, Math.max(-LABEL_NUDGE_LIMIT_MM, stepped));
  return clamped === 0 ? 0 : clamped;
}

export interface NudgeMm {
  /** + moves the print right. */
  x: number;
  /** + moves the print down the page. */
  y: number;
}

export const ZERO_NUDGE: NudgeMm = Object.freeze({ x: 0, y: 0 });
