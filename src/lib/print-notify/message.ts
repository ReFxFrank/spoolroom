/**
 * Print-done notifications: the message text (pure, client-safe; no DB, no server-only imports).
 *
 * Title: "P1S finished: Benchy", "P2S failed at 63 %: Benchy" (the English title follows a name in
 * another script: "P1S finished: 厨房手机支架 · Kitchen Phone Stand"). Bambu reports a cancelled print
 * as failed, so a cancel reads "failed" too.
 * Body, one short line each:
 *   "2 h 05 min · 54 g · $0.84 of filament"   (duration, grams, cost; cost left out when unknown)
 *   "42 g S-0042 PLA Basic Jade White"         (per spool, largest first)
 *   "12 g AMS 1 slot 4, no spool"              (a slot line SPOOLROOM couldn't tie to a spool)
 *   "Grams not known yet."                     (Bambu Cloud hadn't given them when it was sent)
 *   "Needs a check in SPOOLROOM."               (the print is in review)
 * Tapping it opens /prints/<id>.
 */
import { formatGrams, formatMoney } from "@/lib/format";
import { formatDuration } from "@/lib/prints/models";

/** One slot line of the print, as print history builds it (src/lib/prints/service.ts PrintLine). */
export interface PrintNoticeLine {
  slotLabel: string;
  grams: number | null;
  spool: { code: string; line: string | null; material: string; colorName: string } | null;
  /** Booking state; "unbooked" = SPOOLROOM couldn't tie the grams to a spool. */
  status: "booked" | "skipped" | "unbooked" | null;
}

/** What the message needs about a print (a subset of print history's PrintDetail). */
export interface PrintNoticeInput {
  id: number;
  printerName: string;
  /** Display name ("Untitled print" when the printer gave none). */
  name: string;
  englishName: string | null;
  outcome: "finished" | "failed";
  /** Job status: booked, needs_review, awaiting_task, dismissed. */
  status: string;
  lastPercent: number | null;
  durationMs: number | null;
  hasUsage: boolean;
  gramsTotal: number | null;
  lines: readonly PrintNoticeLine[];
  /** Integer cents per currency, the app currency first (rounded once, prints/cost.ts moneyList). */
  cost: readonly { currency: string; cents: number }[];
  /** Grams of lines without a price. */
  unpricedG: number;
}

export interface PrintNotice {
  jobId: number;
  outcome: "finished" | "failed";
  title: string;
  body: string;
  /** In-app path the notification opens. */
  href: string;
  /** Same tag = a newer notification for the same print replaces the older one. */
  tag: string;
}

/** Spool lines listed before "+ N more". */
export const NOTICE_MAX_LINES = 6;
const TITLE_MAX = 120;
const BODY_MAX = 600;

function clip(text: string, max: number): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
}

/** "PLA Basic Jade White", "PLA Lilac": line (or material) plus color name. */
function spoolWords(s: NonNullable<PrintNoticeLine["spool"]>): string {
  const middle = s.line && s.line.trim() ? s.line.trim() : s.material;
  return `${middle} ${s.colorName}`.replace(/\s+/g, " ").trim();
}

function lineText(l: PrintNoticeLine): string {
  const g = formatGrams(l.grams);
  if (l.spool && l.status !== "unbooked") return `${g} ${l.spool.code} ${spoolWords(l.spool)}`;
  return `${g} ${l.slotLabel}, no spool`;
}

/** The whole notification for one ended print. */
export function buildPrintNotice(p: PrintNoticeInput): PrintNotice {
  const name = p.englishName ? `${p.name} · ${p.englishName}` : p.name;
  const verb =
    p.outcome === "finished"
      ? "finished"
      : p.lastPercent !== null && p.lastPercent >= 0 && p.lastPercent < 100
        ? `failed at ${Math.round(p.lastPercent)} %`
        : "failed";
  const title = clip(`${p.printerName} ${verb}: ${name}`, TITLE_MAX);

  const lines = p.lines.filter((l) => l.grams !== null && l.grams > 0).sort((a, b) => (b.grams ?? 0) - (a.grams ?? 0));
  const known = p.hasUsage && p.gramsTotal !== null;

  const summary: string[] = [];
  if (p.durationMs !== null) summary.push(formatDuration(p.durationMs));
  if (known) summary.push(formatGrams(p.gramsTotal));
  if (known && p.cost.length > 0) {
    const money = p.cost.map((m) => formatMoney(m.cents, m.currency)).join(" + ");
    summary.push(p.unpricedG > 0 ? `${money} of filament (${formatGrams(p.unpricedG)} without a price)` : `${money} of filament`);
  }

  const body: string[] = [];
  if (summary.length) body.push(summary.join(" · "));
  if (known) {
    for (const l of lines.slice(0, NOTICE_MAX_LINES)) body.push(lineText(l));
    if (lines.length > NOTICE_MAX_LINES) body.push(`+ ${lines.length - NOTICE_MAX_LINES} more`);
  } else {
    // Still waiting for Bambu Cloud when the wait ran out, or a print it has no grams for.
    body.push(p.status === "awaiting_task" ? "Grams not known yet." : "Grams not known.");
  }
  if (p.status === "needs_review") body.push("Needs a check in SPOOLROOM.");

  let text = body.join("\n");
  if (text.length > BODY_MAX) text = `${text.slice(0, BODY_MAX - 1).trimEnd()}…`;
  return { jobId: p.id, outcome: p.outcome, title, body: text, href: `/prints/${p.id}`, tag: `print-${p.id}` };
}
