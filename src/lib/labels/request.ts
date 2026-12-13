/**
 * Query strings for the label PDF routes (pure, client-safe), so the route handlers and the client
 * helpers agree on one format.
 *
 *   /api/labels?ids=12,13,13&template=avery-5160&start=4&outline=1
 *   /api/labels?scope=unlabeled&open=1
 *   /api/labels/test?template=avery-22807&x=0.5&y=-0.25
 *
 * `start` is the 0-based cell index (cell 1 on the sheet is start=0), the same index the
 * renderer and the `label_next_cell` setting use. A repeated id prints that spool twice.
 */
import { clampNudgeMm, isLabelTemplateId, type LabelTemplateId, type NudgeMm } from "./templates";

/** Spool ids per print request (ten 5160 sheets). */
export const MAX_LABEL_IDS = 300;

export type LabelsSelection = { ids: number[] } | { scope: "unlabeled"; includeOpen?: boolean };

export interface LabelsQuery {
  selection: LabelsSelection;
  /** Omitted: the template chosen in Settings. */
  template?: LabelTemplateId;
  /** 0-based start cell; omitted: the remembered next free cell for that template, else 0. */
  start?: number;
  outline?: boolean;
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

function parseStart(raw: string | null): ParseResult<number | undefined> {
  if (raw === null || raw.trim() === "") return { ok: true, value: undefined };
  if (!/^\d{1,4}$/.test(raw.trim())) return { ok: false, error: "The start cell must be a whole number (0 is the first label)." };
  return { ok: true, value: Number(raw.trim()) };
}

function parseTemplate(raw: string | null): ParseResult<LabelTemplateId | undefined> {
  if (raw === null || raw.trim() === "") return { ok: true, value: undefined };
  const id = raw.trim();
  return isLabelTemplateId(id) ? { ok: true, value: id } : { ok: false, error: "Pick one of the listed label sheets." };
}

const isOn = (raw: string | null) => raw === "1" || raw === "true";

/** Parses /api/labels query parameters. */
export function parseLabelsQuery(params: URLSearchParams): ParseResult<LabelsQuery> {
  const idsRaw = params.get("ids");
  const scope = params.get("scope");
  let selection: LabelsSelection;
  if (idsRaw !== null && scope !== null) return { ok: false, error: "Ask for either ids or a scope, not both." };
  if (idsRaw !== null) {
    const parts = idsRaw.split(",").map((p) => p.trim()).filter(Boolean);
    if (parts.length === 0) return { ok: false, error: "Pick at least one spool." };
    if (parts.length > MAX_LABEL_IDS) return { ok: false, error: `Print at most ${MAX_LABEL_IDS} labels at a time.` };
    const ids: number[] = [];
    for (const p of parts) {
      if (!/^\d{1,15}$/.test(p)) return { ok: false, error: "Spool ids must be whole numbers." };
      const id = Number(p);
      if (!Number.isSafeInteger(id) || id < 1) return { ok: false, error: "Spool ids must be whole numbers." };
      ids.push(id);
    }
    selection = { ids };
  } else if (scope === "unlabeled") {
    selection = { scope: "unlabeled", includeOpen: isOn(params.get("open")) };
  } else if (scope !== null) {
    return { ok: false, error: 'The only scope is "unlabeled".' };
  } else {
    return { ok: false, error: "Pick the spools to print." };
  }
  const template = parseTemplate(params.get("template"));
  if (!template.ok) return template;
  const start = parseStart(params.get("start"));
  if (!start.ok) return start;
  return { ok: true, value: { selection, template: template.value, start: start.value, outline: isOn(params.get("outline")) } };
}

/** Builds the query string (without "?") for a labels request. */
export function labelsQueryString(q: LabelsQuery): string {
  const p = new URLSearchParams();
  if ("ids" in q.selection) p.set("ids", q.selection.ids.join(","));
  else {
    p.set("scope", "unlabeled");
    if (q.selection.includeOpen) p.set("open", "1");
  }
  if (q.template) p.set("template", q.template);
  if (q.start !== undefined) p.set("start", String(q.start));
  if (q.outline) p.set("outline", "1");
  return p.toString();
}

export interface AlignmentQuery {
  template?: LabelTemplateId;
  /** Override the saved nudge (e.g. to test before saving); each axis optional. */
  nudge: Partial<NudgeMm>;
}

function parseMm(raw: string | null): ParseResult<number | undefined> {
  if (raw === null || raw.trim() === "") return { ok: true, value: undefined };
  const v = Number(raw.trim());
  if (!Number.isFinite(v)) return { ok: false, error: "The nudge must be a number of millimetres." };
  return { ok: true, value: clampNudgeMm(v) };
}

/** Parses /api/labels/test query parameters. */
export function parseAlignmentQuery(params: URLSearchParams): ParseResult<AlignmentQuery> {
  const template = parseTemplate(params.get("template"));
  if (!template.ok) return template;
  const x = parseMm(params.get("x"));
  if (!x.ok) return x;
  const y = parseMm(params.get("y"));
  if (!y.ok) return y;
  const nudge: Partial<NudgeMm> = {};
  if (x.value !== undefined) nudge.x = x.value;
  if (y.value !== undefined) nudge.y = y.value;
  return { ok: true, value: { template: template.value, nudge } };
}

/** Builds the query string (without "?") for the alignment test. */
export function alignmentQueryString(q: { template?: string; nudge?: Partial<NudgeMm> }): string {
  const p = new URLSearchParams();
  if (q.template) p.set("template", q.template);
  if (q.nudge?.x !== undefined) p.set("x", String(clampNudgeMm(q.nudge.x)));
  if (q.nudge?.y !== undefined) p.set("y", String(clampNudgeMm(q.nudge.y)));
  return p.toString();
}

/** Response headers the labels route sets so a client that fetched the PDF knows what it holds. */
export const LABEL_HEADERS = {
  ids: "X-Spoolroom-Label-Ids",
  count: "X-Spoolroom-Label-Count",
  template: "X-Spoolroom-Label-Template",
  start: "X-Spoolroom-Label-Start",
  truncated: "X-Spoolroom-Label-Truncated",
} as const;
