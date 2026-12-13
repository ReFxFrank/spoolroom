/**
 * Pure helpers for the Print labels screen and its Server Action (client-safe, no directive).
 * Tested in labels-logic.test.ts.
 *
 * Cells are 0-based everywhere in code (`start`, `label_next_cell`, the route's `start` query).
 * The owner sees them 1-based: "label #N" with N = start + 1.
 */
import { z } from "zod";
import { MAX_LABEL_IDS } from "@/lib/labels/request";
import { planPrint } from "@/lib/labels/plan";
import {
  cellsPerSheet,
  clampNudgeMm,
  describeCell,
  findLabelTemplate,
  isLabelTemplateId,
  type LabelTemplate,
} from "@/lib/labels/templates";

/** Labels per print from this screen (the /api/labels ids cap). */
export const MAX_LABELS_PER_PRINT = MAX_LABEL_IDS;

export type IdsParse = { ok: true; ids: number[] } | { ok: false; error: string };

/**
 * `?ids=12,13,13` from the URL. A repeated id stays repeated (two stickers for one spool). Null
 * when there is no ids parameter at all (show the unlabeled list instead).
 */
export function parseIdsParam(raw: string | string[] | undefined): IdsParse | null {
  if (raw === undefined) return null;
  const joined = Array.isArray(raw) ? raw.join(",") : raw;
  const parts = joined.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return { ok: false, error: "No spools were picked. Choose from the unlabeled list instead." };
  if (parts.length > MAX_LABELS_PER_PRINT) {
    return { ok: false, error: `Print at most ${MAX_LABELS_PER_PRINT} labels at a time.` };
  }
  const ids: number[] = [];
  for (const p of parts) {
    if (!/^\d{1,15}$/.test(p)) return { ok: false, error: "That link has a spool id that isn't a number." };
    const id = Number(p);
    if (!Number.isSafeInteger(id) || id < 1) return { ok: false, error: "That link has a spool id that isn't a number." };
    ids.push(id);
  }
  return { ok: true, ids };
}

/** True for `?open=1` / `?open=true`. */
export function isOpenParam(raw: string | string[] | undefined): boolean {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return v === "1" || v === "true";
}

/** The start cell to prefill for a template: the remembered next free cell when it's on that template, else 0. */
export function startCellFor(
  nextCell: { templateId: string; index: number } | null | undefined,
  templateId: string,
): number {
  const t = findLabelTemplate(templateId);
  if (!t || !nextCell || nextCell.templateId !== templateId) return 0;
  return nextCell.index >= 0 && nextCell.index < cellsPerSheet(t) ? nextCell.index : 0;
}

/** Clamps a 0-based start cell onto the sheet. */
export function clampStartCell(template: Pick<LabelTemplate, "cols" | "rows">, start: number): number {
  const per = cellsPerSheet(template);
  if (!Number.isFinite(start)) return 0;
  return Math.min(per - 1, Math.max(0, Math.trunc(start)));
}

/** "label #4 (row 2, column 1)". */
export function describeStart(template: LabelTemplate, start: number): string {
  const c = describeCell(template, clampStartCell(template, start));
  return `label #${c.number} (row ${c.row}, column ${c.col})`;
}

export type CellState = "used" | "print" | "start" | "free";

/**
 * How a cell of the first sheet looks in the picker: cells before the start are already used,
 * the start cell and the cells after it that this print fills are "print", the rest are free.
 */
export function cellState(index: number, start: number, count: number): CellState {
  if (index < start) return "used";
  if (index === start) return "start";
  if (index < start + count) return "print";
  return "free";
}

/** "12 labels: #4 to #15 on this sheet." / "40 labels: #4 to #30 on this sheet, then 1 more sheet (13 labels)." */
export function printSummary(template: LabelTemplate, count: number, start: number): string {
  if (count <= 0) return "Pick at least one spool.";
  const s = clampStartCell(template, start);
  const plan = planPrint(template, count, s);
  const first = plan.pages[0];
  const noun = count === 1 ? "label" : "labels";
  const firstPart =
    first.firstCell === first.lastCell
      ? `#${first.firstCell + 1} on this sheet`
      : `#${first.firstCell + 1} to #${first.lastCell + 1} on this sheet`;
  const rest = plan.pages.slice(1);
  if (rest.length === 0) return `${count} ${noun}: ${firstPart}.`;
  const restCount = rest.reduce((n, p) => n + p.count, 0);
  const sheets = rest.length === 1 ? "1 more sheet" : `${rest.length} more sheets`;
  return `${count} ${noun}: ${firstPart}, then ${sheets} (${restCount} ${restCount === 1 ? "label" : "labels"}).`;
}

/** What the next print will offer after this one, for the confirm sheet ("Next print starts at label #16."). */
export function nextStartNote(template: LabelTemplate, count: number, start: number): string {
  if (count <= 0) return "";
  const plan = planPrint(template, count, clampStartCell(template, start));
  return plan.lastSheetFull ? "That uses up the sheet, so the next print starts on a new one." : `Next print starts at label #${plan.nextCell + 1}.`;
}

/** "Print 12 labels" / "Print 1 label". */
export function printButtonLabel(count: number): string {
  return count === 1 ? "Print 1 label" : `Print ${count} labels`;
}

/** What a print put on paper: the confirm form's hidden fields. */
export interface PrintedBatch {
  spoolIds: number[];
  templateId: string;
  /** 0-based start cell. */
  start: number;
  count: number;
}

/**
 * The batch to confirm after an iOS share: what the server says the PDF held (its
 * X-Spoolroom-Label-* headers, read by prepareLabelsPdf), falling back to what was asked for.
 */
export function batchFromPrepared(
  prepared: { spoolIds: readonly number[]; templateId: string | null; startCell: number | null; count: number },
  requested: PrintedBatch,
): PrintedBatch {
  const spoolIds = prepared.spoolIds.length > 0 ? [...prepared.spoolIds] : requested.spoolIds;
  return {
    spoolIds,
    templateId: prepared.templateId && isLabelTemplateId(prepared.templateId) ? prepared.templateId : requested.templateId,
    start: prepared.startCell ?? requested.start,
    count: prepared.count > 0 ? prepared.count : spoolIds.length,
  };
}

// ---------------------------------------------------------------------------
// Calibration nudge (Settings > Labels)
// ---------------------------------------------------------------------------

/** One nudge step from the current value, rounded to 0.25 mm and clamped to ±6 mm. */
export function stepNudge(current: number, delta: number): number {
  return clampNudgeMm(current + delta);
}

/** "+0.25 mm", "−1.5 mm", "0 mm". */
export function formatNudge(mm: number): string {
  const v = clampNudgeMm(mm);
  if (v === 0) return "0 mm";
  return `${v > 0 ? "+" : "−"}${Math.abs(v)} mm`;
}

/** Parses a typed nudge ("0,5" or "-1.25"); null when it isn't a number. */
export function parseNudgeText(text: string): number | null {
  const t = text.trim().replace(",", ".").replace("−", "-");
  if (t === "" || !/^[+-]?\d*\.?\d+$/.test(t)) return null;
  return clampNudgeMm(Number(t));
}

// ---------------------------------------------------------------------------
// "Yes, mark printed"
// ---------------------------------------------------------------------------

const idList = z.preprocess(
  (v) => (typeof v === "string" ? v.split(",").map((x) => x.trim()).filter(Boolean).map(Number) : v),
  z
    .array(z.number().int().positive(), { error: "No labels to mark." })
    .min(1, "No labels to mark.")
    .max(MAX_LABELS_PER_PRINT, `Mark at most ${MAX_LABELS_PER_PRINT} labels at a time.`),
);

const intFromForm = (message: string, min: number) =>
  z.preprocess(
    (v) => (typeof v === "string" && /^\d{1,4}$/.test(v.trim()) ? Number(v.trim()) : v),
    z.number({ error: message }).int(message).min(min, message),
  );

/** Hidden fields of the confirm form: what the PDF actually held (headers on iOS, the request on desktop). */
export const markPrintedSchema = z
  .object({
    spoolIds: idList,
    templateId: z.string().refine(isLabelTemplateId, "Pick one of the listed label sheets."),
    start: intFromForm("The start label is missing.", 0),
    count: intFromForm("The label count is missing.", 1),
  })
  .refine((v) => v.start < cellsPerSheet(findLabelTemplate(v.templateId) ?? { cols: 0, rows: 0 }), {
    message: "That start label isn't on this sheet.",
    path: ["start"],
  });
export type MarkPrintedInput = z.output<typeof markPrintedSchema>;
