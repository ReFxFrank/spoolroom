/**
 * Run-out warning mid-print: the math and the wording (pure, client-safe; no DB, no server-only
 * imports). The owner (2026-12-13): when a running print needs more grams than the spool loaded in its
 * slot has left, push a warning early, and show a quiet line on the Printers card while it applies.
 *
 * Per slot the print uses, with the slicer's planned grams for that slot (`planG`) and the print's
 * progress (`percent`, 0-100):
 * - needed from now = planG x (1 - progress);
 * - left now = the spool's remaining grams (SPOOLROOM's estimate, as the app shows it) minus what this
 *   print already took from it (planG x progress). The app books a print's grams only when it ends,
 *   so the shown remaining still includes them. Not subtracted when the remaining was set during the
 *   print (a weigh-in, a hand edit or an AMS value after the print started using the slot) or when
 *   another spool sits in the slot than at the start (it took none of the print so far);
 * - warn when left now < needed + margin (5 % of what is needed, at least 5 g);
 * - run-out point = progress + left now / planG x 100, rounded to 5 %, said as "around 70 %"
 *   ("near the end" when it only falls inside the margin).
 * Nothing is guessed: a slot without planned grams, without a spool, or a print at 100 % says nothing.
 *
 * Message: title "P1S: S-0066 may run out around 70 %", body "Needs about 95 g, about 64 g left
 * (SPOOLROOM's estimate). Load a fuller spool or keep an eye on it." plus, when another loaded spool
 * of the same filament sits in the same printer, "S-0071 in AMS 1 slot 3 may take over if AMS backup
 * is on." (SPOOLROOM can't see whether AMS backup is on, so it never says it will.) Opens /printers.
 */
import { z } from "zod";
import type { PrintRunoutPlan } from "@/db/schema/printer-sync";
import { formatGrams } from "@/lib/format";

/** Margin on top of what is needed: 5 % of it, at least 5 g. */
export const RUNOUT_MARGIN_SHARE = 0.05;
export const RUNOUT_MARGIN_MIN_G = 5;
/** Run-out points are rounded to this many percent. */
export const RUNOUT_ROUND_PERCENT = 5;
/** Most slots a plan keeps (4 AMS x 4 + 8 AMS HT + external is 25; anything beyond is junk). */
const MAX_PLAN_SLOTS = 32;

// ---------------------------------------------------------------------------
// The stored plan (printer_sync_print_jobs.plan_grams_json)
// ---------------------------------------------------------------------------

export function slotKeyOf(slot: { unit: number; tray: number }): string {
  return `${slot.unit}:${slot.tray}`;
}

/** A fresh plan: waiting for its first lookup. */
export function pendingPlan(): PrintRunoutPlan {
  return { state: "pending", tries: 0, source: null, pastJobId: null, slots: [], reason: null, decidedAt: null, warned: [], noted: [] };
}

const keyList = z.array(z.string().max(16)).max(MAX_PLAN_SLOTS).catch([]);
const planSchema = z.object({
  state: z.enum(["pending", "known", "none"]),
  tries: z.number().int().min(0).max(10).catch(0),
  source: z.enum(["cloud", "cloud_total", "past_print"]).nullable().catch(null),
  pastJobId: z.number().int().positive().nullable().optional().catch(null),
  slots: z
    .array(z.object({ unit: z.number().int().min(0).max(255), tray: z.number().int().min(0).max(3), grams: z.number().finite().min(0).max(100_000) }))
    .max(MAX_PLAN_SLOTS)
    .catch([]),
  reason: z.string().max(300).nullable().optional().catch(null),
  decidedAt: z.number().finite().nullable().optional().catch(null),
  warned: keyList.default([]),
  noted: keyList.default([]),
});

/** The stored plan, read leniently (null = none stored, or unreadable). */
export function parseRunoutPlan(raw: unknown): PrintRunoutPlan | null {
  if (raw === null || raw === undefined) return null;
  let value = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  const r = planSchema.safeParse(value);
  if (!r.success) return null;
  return { ...r.data, pastJobId: r.data.pastJobId ?? null, reason: r.data.reason ?? null, decidedAt: r.data.decidedAt ?? null };
}

/** Same slots (order ignored). */
export function sameSlotSet(a: readonly { unit: number; tray: number }[], b: readonly { unit: number; tray: number }[]): boolean {
  const ka = new Set(a.map(slotKeyOf));
  const kb = new Set(b.map(slotKeyOf));
  if (ka.size !== kb.size || ka.size === 0) return false;
  for (const k of ka) if (!kb.has(k)) return false;
  return true;
}

// ---------------------------------------------------------------------------
// The math
// ---------------------------------------------------------------------------

export interface RunoutAssessInput {
  /** The slicer's planned grams for this slot (the whole print). */
  planG: number;
  /** Progress 0-100 (null = not known yet: counted as 0). */
  percent: number | null;
  /** The spool's remaining grams as SPOOLROOM shows it. */
  remainingG: number;
  /**
   * True when the remaining already excludes what this print took so far (set during the print, or
   * a different spool than at the start): nothing is subtracted.
   */
  remainingIsCurrent: boolean;
}

export interface RunoutAssessment {
  /** Grams still to print from this slot. */
  neededG: number;
  /** Grams left on the spool now (estimate). */
  leftG: number;
  marginG: number;
  atRisk: boolean;
  /** Where it may run out, rounded to RUNOUT_ROUND_PERCENT (>= 100: only inside the margin). */
  runoutPercent: number;
}

export function runoutMargin(neededG: number): number {
  return Math.max(RUNOUT_MARGIN_MIN_G, neededG * RUNOUT_MARGIN_SHARE);
}

/** One slot of a running print. Null when there is nothing to judge (no planned grams). */
export function assessRunout(input: RunoutAssessInput): RunoutAssessment | null {
  const { planG } = input;
  if (!Number.isFinite(planG) || planG <= 0 || !Number.isFinite(input.remainingG)) return null;
  const p = Math.max(0, Math.min(100, input.percent ?? 0)) / 100;
  const neededG = planG * (1 - p);
  const leftG = Math.max(0, input.remainingIsCurrent ? input.remainingG : input.remainingG - planG * p);
  const marginG = runoutMargin(neededG);
  const atRisk = neededG > 0 && p < 1 && leftG < neededG + marginG;
  const raw = p * 100 + (leftG / planG) * 100;
  const rounded = Math.round(raw / RUNOUT_ROUND_PERCENT) * RUNOUT_ROUND_PERCENT;
  // Never earlier than where the print already is (rounded up to the next step).
  const floor = Math.ceil((p * 100) / RUNOUT_ROUND_PERCENT) * RUNOUT_ROUND_PERCENT;
  return { neededG, leftG, marginG, atRisk, runoutPercent: Math.max(rounded, floor, RUNOUT_ROUND_PERCENT) };
}

/** "around 70 %", or "near the end" when it only falls inside the margin. */
export function runoutPointText(runoutPercent: number): string {
  return runoutPercent >= 100 ? "near the end" : `around ${runoutPercent} %`;
}

/** The Printers card line: "S-0066 may run out around 70 %". */
export function runoutCardText(spoolCode: string, runoutPercent: number): string {
  return `${spoolCode} may run out ${runoutPointText(runoutPercent)}`;
}

// ---------------------------------------------------------------------------
// The notification
// ---------------------------------------------------------------------------

export interface RunoutNoticeInput {
  jobId: number;
  printerName: string;
  slot: { unit: number; tray: number };
  spoolCode: string;
  neededG: number;
  leftG: number;
  runoutPercent: number;
  /** Another loaded spool of the same filament in the same printer. */
  backup: { code: string; slotLabel: string } | null;
}

export interface RunoutNotice {
  jobId: number;
  slotKey: string;
  title: string;
  body: string;
  /** In-app path the notification opens. */
  href: string;
  /** Same tag = a newer notification for the same print slot replaces the older one. */
  tag: string;
}

const TITLE_MAX = 120;

function clip(text: string, max: number): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
}

/** Whole grams, "about 64 g" style. */
function grams(g: number): string {
  return formatGrams(Math.max(0, Math.round(g)));
}

export function buildRunoutNotice(n: RunoutNoticeInput): RunoutNotice {
  const slotKey = slotKeyOf(n.slot);
  const title = clip(`${n.printerName}: ${n.spoolCode} may run out ${runoutPointText(n.runoutPercent)}`, TITLE_MAX);
  const lines = [`Needs about ${grams(n.neededG)}, about ${grams(n.leftG)} left (SPOOLROOM's estimate). Load a fuller spool or keep an eye on it.`];
  if (n.backup) lines.push(`${n.backup.code} in ${n.backup.slotLabel} may take over if AMS backup is on.`);
  return { jobId: n.jobId, slotKey, title, body: lines.join("\n"), href: "/printers", tag: `runout-${n.jobId}-${slotKey}` };
}
