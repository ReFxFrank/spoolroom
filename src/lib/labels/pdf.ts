/**
 * Label sheet PDFs: US Letter (612 x 792 pt) pages with one spool label per Avery cell, plus a
 * plain-paper alignment test. Server-only (pdf-lib stays out of the client bundle and the data
 * behind requireSession).
 *
 * Each label: a vector QR code holding the spool URL (EC level M, 4-module quiet zone drawn as part
 * of the label), the spool code in bold, the product, a color swatch with the color name and hex
 * next to it (home printers don't reproduce hex colors and a mono laser prints grey, so the swatch is
 * never the only color cue), and the net weight and date. Everything sits 1/16 in inside the cell.
 * /ViewerPreferences /PrintScaling /None asks viewers to print at 100%.
 */
import "server-only";
import { encodeQR } from "qr";
import { grayscale, PDFDocument, PrintScaling, rgb, StandardFonts, type Color, type PDFFont, type PDFPage } from "pdf-lib";
import { formatDateInput, formatGrams } from "@/lib/format";
import type { LabelData } from "./data";
import { placeLabels } from "./plan";
import {
  cellRect,
  cellsPerSheet,
  clampNudgeMm,
  findLabelTemplate,
  LABEL_INSET_PT,
  PAGE_HEIGHT_PT,
  PAGE_WIDTH_PT,
  PT_PER_MM,
  type CellRect,
  type LabelTemplate,
  type NudgeMm,
} from "./templates";
import { ellipsize, fitFontSize, toWinAnsi } from "./text";

/** What a label shows (a subset of LabelData, so callers and tests can pass plain objects). */
export type LabelContent = Pick<
  LabelData,
  "code" | "url" | "brandName" | "line" | "material" | "colorName" | "hex" | "modifiers" | "netWeightG" | "receivedOrCreatedAt" | "batchNumber"
>;

export interface RenderLabelSheetsOptions {
  labels: readonly LabelContent[];
  templateId: string;
  /** 0-based cell to start at on the first page (a partly used sheet). Later pages start at 0. */
  startCell?: number;
  /** Printer calibration; clamped to ±6 mm in 0.25 mm steps. */
  nudgeMm?: Partial<NudgeMm>;
  /** Draw each used cell's outline (to check alignment on a real print). */
  showOutlines?: boolean;
}

export type LabelRenderErrorCode = "unknown_template" | "bad_start" | "no_labels" | "too_many";

/** A request the renderer refuses; the message is safe to show. */
export class LabelRenderError extends Error {
  readonly code: LabelRenderErrorCode;
  constructor(code: LabelRenderErrorCode, message: string) {
    super(message);
    this.name = "LabelRenderError";
    this.code = code;
  }
}

/** Sanity cap for one PDF (the route caps requests lower). */
export const MAX_LABELS_PER_PDF = 1000;

/** The QR options every label uses: EC level M (Denso's common choice), 4-module quiet zone. */
export const LABEL_QR_OPTIONS = { ecc: "medium", border: 4 } as const;

/** QR module matrix for a label URL, quiet zone included (true = dark). */
export function labelQrMatrix(url: string): boolean[][] {
  return encodeQR(url, "raw", LABEL_QR_OPTIONS);
}

const BLACK = rgb(0, 0, 0);
const WHITE = rgb(1, 1, 1);
const RING = grayscale(0.55);
const GUIDE = grayscale(0.6);
const FAINT = grayscale(0.45);

/** Gap between the QR's quiet zone and the text (the quiet zone already separates them). */
const QR_TEXT_GAP = 1.5;

interface Fonts {
  regular: PDFFont;
  bold: PDFFont;
}

function resolveTemplate(templateId: string): LabelTemplate {
  const template = findLabelTemplate(templateId);
  if (!template) throw new LabelRenderError("unknown_template", "Pick one of the listed label sheets.");
  return template;
}

function nudgePt(nudge: Partial<NudgeMm> | undefined): { dx: number; dy: number } {
  const x = clampNudgeMm(nudge?.x ?? 0);
  const y = clampNudgeMm(nudge?.y ?? 0);
  // + y moves the print down the page, which is -y in PDF space.
  return { dx: x * PT_PER_MM, dy: -y * PT_PER_MM };
}

async function newDocument(title: string): Promise<{ doc: PDFDocument; fonts: Fonts }> {
  const doc = await PDFDocument.create();
  doc.setTitle(title);
  doc.setCreator("SPOOLROOM");
  doc.setProducer("SPOOLROOM");
  doc.catalog.getOrCreateViewerPreferences().setPrintScaling(PrintScaling.None);
  const [regular, bold] = await Promise.all([doc.embedFont(StandardFonts.Helvetica), doc.embedFont(StandardFonts.HelveticaBold)]);
  return { doc, fonts: { regular, bold } };
}

function addLetterPage(doc: PDFDocument): PDFPage {
  return doc.addPage([PAGE_WIDTH_PT, PAGE_HEIGHT_PT]);
}

/** Short decimal for path data (keeps the PDF small). */
function n(v: number): string {
  return String(Math.round(v * 1000) / 1000);
}

/** Parses "#RRGGBB" or "#RRGGBBAA" (alpha ignored) into a pdf-lib color. */
export function hexToRgb(hex: string | null | undefined): Color | null {
  const m = /^#?([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(hex?.trim() ?? "");
  if (!m) return null;
  const v = parseInt(m[1], 16);
  return rgb(((v >> 16) & 0xff) / 255, ((v >> 8) & 0xff) / 255, (v & 0xff) / 255);
}

/**
 * Draws a QR module matrix as one vector path: each row's dark modules merged into runs, so the
 * file stays small and on-screen viewers show no hairline seams between modules.
 * (x, yTop) is the top-left corner in PDF points; `size` is the full side, quiet zone included.
 */
export function drawQr(page: PDFPage, matrix: readonly (readonly boolean[])[], x: number, yTop: number, size: number): void {
  const count = matrix.length;
  if (!count) return;
  const m = size / count;
  let d = "";
  for (let r = 0; r < count; r++) {
    const row = matrix[r];
    let c = 0;
    while (c < count) {
      if (!row[c]) {
        c++;
        continue;
      }
      let end = c;
      while (end < count && row[end]) end++;
      const w = (end - c) * m;
      d += `M${n(c * m)} ${n(r * m)}h${n(w)}v${n(m)}h${n(-w)}z`;
      c = end;
    }
  }
  if (d) page.drawSvgPath(d, { x, y: yTop, color: BLACK });
}

// ---------------------------------------------------------------------------
// Label text
// ---------------------------------------------------------------------------

/** "Bambu Lab PLA Basic"; brand + material when there's no product line. */
export function productText(label: Pick<LabelContent, "brandName" | "line" | "material">): string {
  const brand = label.brandName.trim();
  const line = label.line?.trim();
  if (line) return brand && !line.toLowerCase().startsWith(brand.toLowerCase()) ? `${brand} ${line}` : line;
  return `${brand} ${label.material.trim()}`.trim();
}

/** "1,000 g · 2026-12-12" (weight left out when unknown). */
export function detailsText(label: Pick<LabelContent, "netWeightG" | "receivedOrCreatedAt">): string {
  const parts: string[] = [];
  if (Number.isFinite(label.netWeightG) && label.netWeightG > 0) parts.push(formatGrams(label.netWeightG));
  const date = formatDateInput(label.receivedOrCreatedAt);
  if (date) parts.push(date);
  return parts.join(" · ");
}

function extraText(label: Pick<LabelContent, "modifiers" | "batchNumber">): string {
  const parts = [...label.modifiers.map((m) => m.trim()).filter(Boolean)];
  if (label.batchNumber?.trim()) parts.push(`Batch ${label.batchNumber.trim()}`);
  return parts.join(" · ");
}

type Line =
  | { kind: "text"; text: string; bold: boolean; size: number; priority: number; shrink?: boolean }
  | { kind: "swatch"; name: string; hex: string | null; size: number; priority: number };

function swatchDiameter(size: number): number {
  return size * 1.35;
}

function lineHeight(line: Line, scale = 1): number {
  const size = line.size * scale;
  if (line.kind === "swatch") return Math.max(size * 1.22, swatchDiameter(size) + 2.4 * scale);
  return size * 1.22;
}

function blockHeight(lines: readonly Line[], scale = 1): number {
  return lines.reduce((sum, l) => sum + lineHeight(l, scale), 0);
}

/**
 * Picks the lines that fit `available` height: shrinks the text up to 15%, then drops the lowest
 * priority line (highest number) and tries again. The first line always stays.
 */
function fitLines(lines: readonly Line[], available: number): { lines: Line[]; scale: number } {
  const chosen = lines.filter((l) => (l.kind === "text" ? l.text.length > 0 : true));
  for (;;) {
    const h = blockHeight(chosen);
    const scale = h > 0 ? available / h : 1;
    if (scale >= 0.85 || chosen.length <= 1) return { lines: chosen, scale: Math.min(1, Math.max(scale, 0.5)) };
    let drop = 0;
    for (let i = 1; i < chosen.length; i++) if (chosen[i].priority >= chosen[drop].priority) drop = i;
    chosen.splice(drop, 1);
  }
}

/** Horizontal room for a line spanning [yBottom, yTop]: the left edge and width. */
type WidthAt = (yTop: number, yBottom: number) => { x: number; w: number };

function labelLines(label: LabelContent, sizes: { code: number; product: number; swatch: number; details: number; extra?: number }): Line[] {
  const lines: Line[] = [
    { kind: "text", text: toWinAnsi(label.code), bold: true, size: sizes.code, priority: 0, shrink: true },
    { kind: "text", text: toWinAnsi(productText(label)), bold: false, size: sizes.product, priority: 2 },
    { kind: "swatch", name: toWinAnsi(label.colorName), hex: label.hex, size: sizes.swatch, priority: 1 },
    { kind: "text", text: toWinAnsi(detailsText(label)), bold: false, size: sizes.details, priority: 3 },
  ];
  if (sizes.extra) lines.push({ kind: "text", text: toWinAnsi(extraText(label)), bold: false, size: sizes.extra, priority: 4 });
  return lines;
}

/** Draws lines top-down from `yTop`, left- or center-aligned within `widthAt`. */
function drawLines(
  page: PDFPage,
  fonts: Fonts,
  lines: readonly Line[],
  scale: number,
  yTop: number,
  widthAt: WidthAt,
  align: "left" | "center",
): void {
  let y = yTop;
  for (const line of lines) {
    const h = lineHeight(line, scale);
    const size = line.size * scale;
    const room = widthAt(y, y - h);
    if (room.w > 0) {
      if (line.kind === "text") {
        const font = line.bold ? fonts.bold : fonts.regular;
        const fitted = line.shrink ? fitFontSize(line.text, font, size, size * 0.6, room.w) : size;
        const text = ellipsize(line.text, font, fitted, room.w);
        if (text) {
          const w = font.widthOfTextAtSize(text, fitted);
          const x = align === "center" ? room.x + (room.w - w) / 2 : room.x;
          // Baseline sits so the cap height is centered in the line box.
          const baseline = y - h / 2 - fitted * 0.36;
          page.drawText(text, { x, y: baseline, size: fitted, font, color: BLACK });
        }
      } else {
        drawSwatchRow(page, fonts, line, size, y - h / 2, room, align);
      }
    }
    y -= h;
  }
}

/**
 * Swatch row: a filled circle on a white gap and a 0.5 pt grey ring (so white and black filament
 * both keep an edge), then the color name and hex. Without a hex: the empty ring and the name.
 */
function drawSwatchRow(
  page: PDFPage,
  fonts: Fonts,
  line: Extract<Line, { kind: "swatch" }>,
  size: number,
  cy: number,
  room: { x: number; w: number },
  align: "left" | "center",
): void {
  const font = fonts.regular;
  const dia = swatchDiameter(size);
  const ringR = dia / 2 + 0.9;
  const gap = size * 0.4;
  const fill = hexToRgb(line.hex);
  const hexText = fill ? toWinAnsi(line.hex!.trim().slice(0, 7).toUpperCase()) : "";
  const name = line.name || (fill ? "" : "No color");
  const space = font.widthOfTextAtSize(" ", size);
  const hexW = hexText ? font.widthOfTextAtSize(hexText, size) : 0;
  const textRoom = room.w - ringR * 2 - gap;
  if (textRoom <= 0) return;
  // The hex is kept whole when it fits; the name gives way first.
  let shownHex = hexText;
  let nameRoom = textRoom - (hexText ? hexW + (name ? space : 0) : 0);
  if (hexText && hexW > textRoom) {
    shownHex = "";
    nameRoom = textRoom;
  }
  const shownName = name ? ellipsize(name, font, size, Math.max(0, nameRoom)) : "";
  const text = [shownName, shownHex].filter(Boolean).join(" ");
  const textW = text ? font.widthOfTextAtSize(text, size) : 0;
  const total = ringR * 2 + (text ? gap + textW : 0);
  const x0 = align === "center" ? room.x + (room.w - total) / 2 : room.x;
  const cx = x0 + ringR;
  page.drawCircle({ x: cx, y: cy, size: ringR, color: WHITE, borderColor: RING, borderWidth: 0.5 });
  if (fill) page.drawCircle({ x: cx, y: cy, size: dia / 2, color: fill });
  else {
    // No known color: a slash through the empty ring, so it doesn't read as white.
    const d = (dia / 2) * Math.SQRT1_2;
    page.drawLine({ start: { x: cx - d, y: cy - d }, end: { x: cx + d, y: cy + d }, thickness: 0.5, color: RING });
  }
  if (text) page.drawText(text, { x: x0 + ringR * 2 + gap, y: cy - size * 0.36, size, font, color: BLACK });
}

// ---------------------------------------------------------------------------
// Layouts
// ---------------------------------------------------------------------------

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Wide strips (5160, 5163, 5167): QR on the left at full height, text on the right. */
function drawWideLabel(page: PDFPage, fonts: Fonts, template: LabelTemplate, cell: CellRect, label: LabelContent, qr: boolean[][] | null): void {
  const x = cell.x + LABEL_INSET_PT;
  const yBottom = cell.y + LABEL_INSET_PT;
  const w = cell.width - 2 * LABEL_INSET_PT;
  const h = cell.height - 2 * LABEL_INSET_PT;
  const top = yBottom + h;
  let textX = x;
  if (qr && template.qrCapable) {
    drawQr(page, qr, x, top, h);
    textX = x + h + QR_TEXT_GAP;
  }
  const textW = x + w - textX;
  const s = clamp(h / 63, 0.6, 1.6);
  const sizes = qr
    ? { code: 13 * s, product: 7.5 * s, swatch: 7 * s, details: 6.5 * s, extra: s >= 1.4 ? 6.5 * s : undefined }
    : { code: clamp(h * 0.33, 7, 14), product: clamp(h * 0.22, 5.5, 8), swatch: clamp(h * 0.22, 5.5, 7.5), details: clamp(h * 0.2, 5, 7) };
  const fitted = fitLines(labelLines(label, sizes), h);
  const blockH = blockHeight(fitted.lines, fitted.scale);
  const yTop = top - (h - blockH) / 2;
  drawLines(page, fonts, fitted.lines, fitted.scale, yTop, () => ({ x: textX, w: textW }), "left");
}

/** Squares (22805, 22806, 94103): QR on top, centered text below; tiny squares keep QR + code. */
function drawSquareLabel(page: PDFPage, fonts: Fonts, template: LabelTemplate, cell: CellRect, label: LabelContent, qr: boolean[][] | null): void {
  const x = cell.x + LABEL_INSET_PT;
  const yBottom = cell.y + LABEL_INSET_PT;
  const w = cell.width - 2 * LABEL_INSET_PT;
  const h = cell.height - 2 * LABEL_INSET_PT;
  const side = Math.min(w, h);
  const sizes = {
    code: clamp(side * 0.09, 7.5, 13),
    product: clamp(side * 0.055, 5.5, 8),
    swatch: clamp(side * 0.052, 5.5, 7.5),
    details: clamp(side * 0.048, 5, 7),
  };
  const withQr = Boolean(qr && template.qrCapable);
  const minQr = withQr ? side * (side < 80 ? 0.8 : 0.6) : 0;
  const fitted = fitLines(labelLines(label, sizes), h - minQr - (withQr ? QR_TEXT_GAP : 0));
  const textH = blockHeight(fitted.lines, fitted.scale);
  const q = withQr ? Math.min(w, h - textH - QR_TEXT_GAP) : 0;
  const stack = q + (withQr ? QR_TEXT_GAP : 0) + textH;
  const top = yBottom + h - (h - stack) / 2;
  if (withQr) drawQr(page, qr!, x + (w - q) / 2, top, q);
  const textTop = top - q - (withQr ? QR_TEXT_GAP : 0);
  drawLines(page, fonts, fitted.lines, fitted.scale, textTop, () => ({ x, w }), "center");
}

/** Round labels (22807): QR above center, text lines below, each kept inside the circle's chord. */
function drawRoundLabel(page: PDFPage, fonts: Fonts, template: LabelTemplate, cell: CellRect, label: LabelContent, qr: boolean[][] | null): void {
  const cx = cell.x + cell.width / 2;
  const cy = cell.y + cell.height / 2;
  const r = Math.min(cell.width, cell.height) / 2 - LABEL_INSET_PT;
  const withQr = Boolean(qr && template.qrCapable);
  // QR half side 0.49 r centered 0.30 r above the middle: its top corners sit at 0.94 r from center.
  const half = withQr ? 0.49 * r : 0;
  const qrCenterY = cy + 0.3 * r;
  if (withQr) drawQr(page, qr!, cx - half, qrCenterY + half, half * 2);
  const textTop = withQr ? qrCenterY - half - QR_TEXT_GAP : cy + 0.45 * r;
  const textBottom = cy - 0.92 * r;
  const sizes = {
    code: clamp(r * 0.16, 7, 13),
    product: clamp(r * 0.1, 5.5, 8),
    swatch: clamp(r * 0.095, 5.5, 7.5),
    details: clamp(r * 0.092, 5, 7),
  };
  const fitted = fitLines(labelLines(label, sizes), textTop - textBottom);
  const pad = 1.5;
  const widthAt: WidthAt = (yTop, yBot) => {
    // The narrowest chord over the line box decides the width.
    const dy = Math.max(Math.abs(yTop - cy), Math.abs(yBot - cy));
    const chord = dy >= r ? 0 : 2 * Math.sqrt(r * r - dy * dy) - 2 * pad;
    return { x: cx - chord / 2, w: Math.max(0, chord) };
  };
  drawLines(page, fonts, fitted.lines, fitted.scale, textTop, widthAt, "center");
}

function drawLabel(page: PDFPage, fonts: Fonts, template: LabelTemplate, cell: CellRect, label: LabelContent, qr: boolean[][] | null): void {
  if (template.shape === "round") drawRoundLabel(page, fonts, template, cell, label, qr);
  else if (template.widthIn / template.heightIn >= 1.6) drawWideLabel(page, fonts, template, cell, label, qr);
  else drawSquareLabel(page, fonts, template, cell, label, qr);
}

/** A cell's outline: rounded rect, square rect or circle, as die-cut. */
function drawCellOutline(page: PDFPage, template: LabelTemplate, cell: CellRect, color: Color = GUIDE, width = 0.35): void {
  if (template.shape === "round") {
    page.drawEllipse({
      x: cell.x + cell.width / 2,
      y: cell.y + cell.height / 2,
      xScale: cell.width / 2,
      yScale: cell.height / 2,
      borderColor: color,
      borderWidth: width,
    });
    return;
  }
  const radius = Math.min(template.cornerIn * 72, cell.width / 2, cell.height / 2);
  if (radius <= 0) {
    page.drawRectangle({ x: cell.x, y: cell.y, width: cell.width, height: cell.height, borderColor: color, borderWidth: width });
    return;
  }
  const w = cell.width;
  const h = cell.height;
  const r = radius;
  // SVG coordinates from the top-left corner, y down (drawSvgPath flips them).
  const d =
    `M${n(r)} 0H${n(w - r)}A${n(r)} ${n(r)} 0 0 1 ${n(w)} ${n(r)}V${n(h - r)}` +
    `A${n(r)} ${n(r)} 0 0 1 ${n(w - r)} ${n(h)}H${n(r)}A${n(r)} ${n(r)} 0 0 1 0 ${n(h - r)}` +
    `V${n(r)}A${n(r)} ${n(r)} 0 0 1 ${n(r)} 0Z`;
  page.drawSvgPath(d, { x: cell.x, y: cell.y + h, borderColor: color, borderWidth: width });
}

function shiftCell(cell: CellRect, dx: number, dy: number): CellRect {
  return { ...cell, x: cell.x + dx, y: cell.y + dy };
}

/**
 * Renders spool labels onto letter-size sheets of `templateId`, filling cells row-major from
 * `startCell` on the first page; more labels than cells continue on new pages from cell 0.
 */
export async function renderLabelSheets(opts: RenderLabelSheetsOptions): Promise<Uint8Array> {
  const template = resolveTemplate(opts.templateId);
  const perSheet = cellsPerSheet(template);
  const startCell = opts.startCell ?? 0;
  if (!Number.isInteger(startCell) || startCell < 0 || startCell >= perSheet) {
    throw new LabelRenderError("bad_start", `Start at a label between 1 and ${perSheet} on this sheet.`);
  }
  if (opts.labels.length === 0) throw new LabelRenderError("no_labels", "There are no labels to print.");
  if (opts.labels.length > MAX_LABELS_PER_PDF) {
    throw new LabelRenderError("too_many", `Print at most ${MAX_LABELS_PER_PDF} labels at a time.`);
  }
  const { dx, dy } = nudgePt(opts.nudgeMm);
  const { doc, fonts } = await newDocument("SPOOLROOM labels");
  const qrCache = new Map<string, boolean[][]>();
  const pages: PDFPage[] = [];
  for (const placed of placeLabels(opts.labels.length, startCell, perSheet)) {
    while (pages.length <= placed.page) pages.push(addLetterPage(doc));
    const page = pages[placed.page];
    const label = opts.labels[placed.labelIndex];
    const cell = shiftCell(cellRect(template, placed.cell), dx, dy);
    let qr: boolean[][] | null = null;
    if (template.qrCapable && label.url) {
      qr = qrCache.get(label.url) ?? labelQrMatrix(label.url);
      qrCache.set(label.url, qr);
    }
    if (opts.showOutlines) drawCellOutline(page, template, cell);
    drawLabel(page, fonts, template, cell, label, qr);
  }
  return doc.save();
}

// ---------------------------------------------------------------------------
// Alignment test
// ---------------------------------------------------------------------------

function drawRuler(page: PDFPage, fonts: Fonts, x0: number, y0: number, vertical: boolean): void {
  const length = 100 * PT_PER_MM;
  const band = 40;
  // White band so the ruler stays readable over the cell outlines.
  if (vertical) page.drawRectangle({ x: x0 - band / 2, y: y0 - length - 8, width: band, height: length + 16, color: WHITE });
  else page.drawRectangle({ x: x0 - 8, y: y0 - band / 2, width: length + 16, height: band, color: WHITE });
  const thickness = 0.6;
  for (let mm = 0; mm <= 100; mm++) {
    const tick = mm % 10 === 0 ? 8 : mm % 5 === 0 ? 5 : 2.5;
    const at = mm * PT_PER_MM;
    if (vertical) {
      const y = y0 - at;
      page.drawLine({ start: { x: x0 - tick, y }, end: { x: x0, y }, thickness: 0.4, color: BLACK });
      if (mm % 10 === 0) page.drawText(String(mm / 10), { x: x0 + 2, y: y - 2, size: 5.5, font: fonts.regular, color: BLACK });
    } else {
      const x = x0 + at;
      page.drawLine({ start: { x, y: y0 }, end: { x, y: y0 + tick }, thickness: 0.4, color: BLACK });
      if (mm % 10 === 0) {
        const label = String(mm / 10);
        const w = fonts.regular.widthOfTextAtSize(label, 5.5);
        page.drawText(label, { x: x - w / 2, y: y0 - 7, size: 5.5, font: fonts.regular, color: BLACK });
      }
    }
  }
  if (vertical) page.drawLine({ start: { x: x0, y: y0 }, end: { x: x0, y: y0 - length }, thickness, color: BLACK });
  else page.drawLine({ start: { x: x0, y: y0 }, end: { x: x0 + length, y: y0 }, thickness, color: BLACK });
}

function signedMm(v: number): string {
  return `${v > 0 ? "+" : v < 0 ? "-" : ""}${Math.abs(v).toFixed(2)} mm`;
}

/**
 * A plain-paper test page for `templateId`: every cell outline and a crosshair at each center
 * (both shifted by the nudge, like real labels), cell numbers, a 100 mm ruler each way (not
 * shifted; it checks the print scale) and the instruction to print at 100% / Actual size.
 */
export async function renderAlignmentTest(templateId: string, nudgeMm?: Partial<NudgeMm>): Promise<Uint8Array> {
  const template = resolveTemplate(templateId);
  const { dx, dy } = nudgePt(nudgeMm);
  const nx = clampNudgeMm(nudgeMm?.x ?? 0);
  const ny = clampNudgeMm(nudgeMm?.y ?? 0);
  const { doc, fonts } = await newDocument("SPOOLROOM label alignment test");
  const page = addLetterPage(doc);

  for (let i = 0; i < cellsPerSheet(template); i++) {
    const cell = shiftCell(cellRect(template, i), dx, dy);
    drawCellOutline(page, template, cell, GUIDE, 0.5);
    const cx = cell.x + cell.width / 2;
    const cy = cell.y + cell.height / 2;
    const arm = Math.min(cell.width, cell.height) * 0.18;
    page.drawLine({ start: { x: cx - arm, y: cy }, end: { x: cx + arm, y: cy }, thickness: 0.4, color: BLACK });
    page.drawLine({ start: { x: cx, y: cy - arm }, end: { x: cx, y: cy + arm }, thickness: 0.4, color: BLACK });
    const num = String(i + 1);
    const numSize = 6;
    if (template.shape === "round") {
      const w = fonts.regular.widthOfTextAtSize(num, numSize);
      page.drawText(num, { x: cx - w / 2, y: cy + arm + 3, size: numSize, font: fonts.regular, color: FAINT });
    } else {
      page.drawText(num, { x: cell.x + 3, y: cell.y + cell.height - numSize - 2, size: numSize, font: fonts.regular, color: FAINT });
    }
  }

  const header = toWinAnsi(`SPOOLROOM label alignment test · ${template.name}`);
  page.drawText(header, { x: 36, y: PAGE_HEIGHT_PT - 20, size: 9, font: fonts.bold, color: BLACK });
  page.drawText(
    toWinAnsi(`Print at 100% / Actual size (Scale: Actual size, Paper: Letter). Nudge now: right ${signedMm(nx)}, down ${signedMm(ny)}.`),
    { x: 36, y: PAGE_HEIGHT_PT - 30, size: 7, font: fonts.regular, color: BLACK },
  );

  // Rulers near the page center, unshifted.
  const length = 100 * PT_PER_MM;
  const hx = (PAGE_WIDTH_PT - length) / 2;
  const hy = PAGE_HEIGHT_PT / 2 + 40;
  drawRuler(page, fonts, hx, hy, false);
  const rulerNote = "If this bar is not exactly 100 mm, set Scale to Actual size";
  const noteW = fonts.regular.widthOfTextAtSize(rulerNote, 7);
  page.drawRectangle({ x: (PAGE_WIDTH_PT - noteW) / 2 - 4, y: hy + 12, width: noteW + 8, height: 11, color: WHITE });
  page.drawText(rulerNote, { x: (PAGE_WIDTH_PT - noteW) / 2, y: hy + 15, size: 7, font: fonts.regular, color: BLACK });
  drawRuler(page, fonts, PAGE_WIDTH_PT / 2, hy - 24, true);

  const footer = [
    "Hold this page against a blank label sheet up to a window. Crosshairs mark each label's center.",
    "If they all sit off by the same amount, adjust the nudge in Settings > Labels and print this page again.",
  ];
  footer.forEach((text, i) => {
    page.drawText(toWinAnsi(text), { x: 36, y: 27 - i * 8, size: 6.5, font: fonts.regular, color: BLACK });
  });
  return doc.save();
}
