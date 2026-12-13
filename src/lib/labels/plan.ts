/**
 * Where a batch of labels lands on the sheets (pure, client-safe). Cells are filled row-major.
 * Only the first page honours the start cell (a partly used sheet); later pages start at cell 0.
 */
import { cellsPerSheet, type LabelTemplate } from "./templates";

export interface PlacedLabel {
  /** Position in the label list. */
  labelIndex: number;
  /** 0-based page. */
  page: number;
  /** 0-based cell on that page. */
  cell: number;
}

export interface PrintPlanPage {
  page: number;
  /** First and last cell used on this page (0-based, inclusive). */
  firstCell: number;
  lastCell: number;
  count: number;
}

export interface PrintPlan {
  perSheet: number;
  startCell: number;
  count: number;
  pages: PrintPlanPage[];
  /** The next free cell after this print, or 0 when the last sheet is used up (start a new sheet). */
  nextCell: number;
  /** True when the last sheet has no cells left. */
  lastSheetFull: boolean;
}

/** Throws RangeError unless `start` is a whole cell index on this sheet size. */
export function assertStartCell(start: number, perSheet: number): number {
  if (!Number.isInteger(start) || start < 0 || start >= perSheet) {
    throw new RangeError(`Start cell ${start} is outside the sheet (0-${perSheet - 1}).`);
  }
  return start;
}

/** Page and cell for every label, in order. */
export function placeLabels(count: number, startCell: number, perSheet: number): PlacedLabel[] {
  assertStartCell(startCell, perSheet);
  const out: PlacedLabel[] = [];
  for (let i = 0; i < count; i++) {
    const slot = startCell + i;
    out.push({ labelIndex: i, page: Math.floor(slot / perSheet), cell: slot % perSheet });
  }
  return out;
}

/** The next free cell after printing `count` labels from `startCell` (0 when the sheet ran out). */
export function nextCellAfter(startCell: number, count: number, perSheet: number): number {
  assertStartCell(startCell, perSheet);
  if (!Number.isInteger(count) || count < 0) throw new RangeError("Label count must be a whole number.");
  return (startCell + count) % perSheet;
}

/** Summary of a print for the UI: "12 labels: this sheet cells 4-15" or "... + page 2 from cell 1". */
export function planPrint(template: Pick<LabelTemplate, "cols" | "rows">, count: number, startCell: number): PrintPlan {
  const perSheet = cellsPerSheet(template);
  const placed = placeLabels(count, startCell, perSheet);
  const pages: PrintPlanPage[] = [];
  for (const p of placed) {
    const last = pages[pages.length - 1];
    if (last && last.page === p.page) {
      last.lastCell = p.cell;
      last.count++;
    } else {
      pages.push({ page: p.page, firstCell: p.cell, lastCell: p.cell, count: 1 });
    }
  }
  const nextCell = nextCellAfter(startCell, count, perSheet);
  return { perSheet, startCell, count, pages, nextCell, lastSheetFull: count > 0 && nextCell === 0 };
}
