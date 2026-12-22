/**
 * What leads a printer on the Printers screen, in words (pure, client-safe): how far the print is or
 * the state it is in, what it prints, when it is ready. A figure that isn't known is left out, never
 * guessed: a printer that doesn't answer has no ready time, and a print being prepared no percent.
 */
import { formatAgo, formatMinutes } from "@/components/printer-sync/printer-sync-logic";
import { formatPercent, formatReady } from "@/lib/format";
import type { PrinterCardView, PrintJobView } from "@/lib/printer-sync/view";

/** A print that is over. */
export type EndedPrint = Pick<PrintJobView, "jobId" | "name" | "nameEnglish" | "result" | "endedAt" | "startedAt" | "lastPercent">;

export interface PrinterHead {
  /** What it is doing, quietly beside its name; null when another line says it already. */
  word: string | null;
  /** The big thing: how far the print is, or the state in a word. */
  big: { value: string; unit?: "%"; label: string };
  /** The printer doesn't answer: this is where it was. */
  stale: boolean;
  /** For the bar; null = no print under way, no bar. */
  percent: number | null;
  title: string | null;
  titleEnglish: string | null;
  href: string | null;
  /** "Ready 6:40 PM", "Paused", "Finished 3 h ago". */
  when: string | null;
  left: string | null;
  note: string | null;
}

const WORDS: Record<string, string> = { RUNNING: "Printing", PREPARE: "Preparing", SLICING: "Slicing", PAUSE: "Paused" };
const ENDED = { FINISH: "Finished", FAILED: "Failed or cancelled", UNKNOWN: "Ended" } as const;

const word = (text: string) => ({ value: text, label: text });

/** Something is being printed, or about to be. */
export function printUnderWay(p: PrinterCardView): boolean {
  return Boolean(p.print?.active) && p.print?.gcodeState !== "FINISH" && p.print?.gcodeState !== "FAILED";
}

/** What to call a printer that doesn't answer; null when it does. */
function silence(p: PrinterCardView): string | null {
  if (p.online === false) return "Offline";
  return p.source === "live" ? null : "No signal";
}

function lastReport(p: PrinterCardView, now: number): string | null {
  const at = p.lastMessageAt ?? p.savedAt;
  return at === null ? null : `Last report ${formatAgo(at, now)}`;
}

function underWay(p: PrinterCardView, now: number): PrinterHead {
  const print = p.print!;
  const silent = silence(p);
  const state = print.gcodeState ?? "RUNNING";
  const doing = WORDS[state] ?? "Printing";
  const preparing = state === "PREPARE" || state === "SLICING";
  const percent = print.percent === null || preparing ? null : Math.min(100, Math.max(0, Math.round(print.percent)));
  const minutes = !silent && !preparing && print.remainingMin ? formatMinutes(print.remainingMin) : null;
  const big = percent === null ? word(silent ?? doing) : { value: String(percent), unit: "%" as const, label: `${percent} percent done` };
  const when = silent ?? (state === "PAUSE" ? doing : print.readyAt !== null ? `Ready ${formatReady(print.readyAt, now)}` : null);
  return {
    word: silent || big.value === doing || when === doing ? null : doing,
    big,
    stale: silent !== null,
    percent,
    title: print.name?.trim() || "Untitled print",
    titleEnglish: print.nameEnglish,
    href: print.jobId === null ? null : `/prints/${print.jobId}`,
    when: when === big.value ? null : when,
    left: minutes && `${minutes} left`,
    note: silent ? lastReport(p, now) : !preparing && print.layer !== null && print.totalLayers ? `Layer ${print.layer} of ${print.totalLayers}` : null,
  };
}

/** "Finished 3 h ago", "Failed or cancelled at 63%, 3 h ago". */
function endText(result: keyof typeof ENDED, percent: number | null, at: number | null, now: number): string {
  const time = at === null ? null : now - at < 60_000 ? "just now" : formatAgo(at, now);
  if (result === "FAILED" && percent) return [`${ENDED.FAILED} at ${formatPercent(percent)}`, time].filter(Boolean).join(", ");
  return [ENDED[result], time].filter(Boolean).join(" ");
}

function atRest(p: PrinterCardView, last: EndedPrint | null, now: number): PrinterHead {
  const state = p.print?.gcodeState;
  const ended = state === "FINISH" || state === "FAILED" ? state : null;
  // The printer goes on naming its last print; the newest one on record may be another.
  const shown = ended && (p.print?.name?.trim() || null);
  const job = last && (!shown || last.name === shown) ? last : null;
  const offline = p.online === false;
  const big = offline ? "Offline" : p.source === "none" ? "Waiting" : ended === "FINISH" ? "Done" : ended === "FAILED" ? "Failed" : "Idle";
  return {
    word: null,
    big: word(big),
    stale: offline,
    percent: null,
    title: job?.name ?? shown,
    titleEnglish: job ? job.nameEnglish : shown ? (p.print?.nameEnglish ?? null) : null,
    href: job ? `/prints/${job.jobId}` : null,
    when: job
      ? endText(job.result ?? ended ?? "UNKNOWN", job.lastPercent, job.endedAt ?? job.startedAt, now)
      : shown && ended
        ? endText(ended, p.print?.percent ?? null, null, now)
        : null,
    left: null,
    note: offline ? lastReport(p, now) : null,
  };
}

export function printerHead(p: PrinterCardView, last: EndedPrint | null, now: number): PrinterHead {
  return printUnderWay(p) ? underWay(p, now) : atRest(p, last, now);
}

/** Each printer's newest ended print among the ones the screen has loaded. */
export function newestEnded(jobs: readonly PrintJobView[]): Map<string, EndedPrint> {
  const at = (j: PrintJobView) => j.endedAt ?? j.startedAt;
  const out = new Map<string, PrintJobView>();
  for (const j of jobs) {
    const have = out.get(j.serial);
    if (!have || at(j) > at(have)) out.set(j.serial, j);
  }
  return out;
}
