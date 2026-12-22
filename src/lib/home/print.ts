/**
 * The big block on Home (pure, client-safe): what each synced printer is doing, in words and as a
 * scene, ready to be shown. The server fills it in (clock times are the household's), the client
 * component only switches between printers.
 *
 * Every printer has something to say: what it prints now, else its last print, else that nothing is
 * known yet. A figure that isn't known is left out, never guessed: a printer that doesn't answer
 * has no ready time.
 */
import { formatAgo, formatMinutes, trayMaterial } from "@/components/printer-sync/printer-sync-logic";
import type { PrintScene } from "@/components/studio/scene";
import { cleanHexes } from "@/components/swatch";
import { formatGrams, formatPercent, formatReady } from "@/lib/format";
import type { PrinterCardView, SlotView } from "@/lib/printer-sync/view";
import type { PrintOutcome } from "@/lib/prints/models";

/** A printer's newest ended print (last-prints.ts). */
export interface LastPrint {
  jobId: number;
  serial: string;
  name: string;
  nameEnglish: string | null;
  outcome: PrintOutcome;
  endedAt: number;
  durationMs: number | null;
  /** Highest progress seen. */
  lastPercent: number | null;
  /** What it used; null = not known. */
  grams: number | null;
  /** The spool most of it came from. */
  spool: { code: string; colorName: string; hexes: readonly string[]; finish: PrintScene["finish"]; fill: number; remainingG: number } | null;
}

export type HomePrinterState = "printing" | "preparing" | "paused" | "silent" | "done" | "failed" | "idle" | "waiting";

export interface HomeFilament {
  name: string;
  hexes: readonly string[];
  /** "412 g left", or what stands in the way of saying so. */
  value: string;
  /** The spool's code, or what the AMS says the filament is. */
  note: string | null;
  href: string;
}

export interface HomePrinter {
  serial: string;
  name: string;
  state: HomePrinterState;
  /** A print is under way, whether the printer answers or not. */
  busy: boolean;
  /** The huge thing: a percent, or a word when there is none. */
  big: { value: string; unit?: string; label: string };
  /** For the thin bar; null = nothing to show. */
  percent: number | null;
  /** Next to the big thing: "Ready 6:40 PM", "Paused", "3 h ago". */
  when: string | null;
  /** "1 h 24 min left". */
  left: string | null;
  /** "Layer 148 of 239", "Took 2 h 5 min, 164 g". */
  note: string | null;
  /** One or two words for a tab: "1 h 24 min", "Paused", "Done". */
  tab: string;
  /** What the printer is doing, for the heading over its slots: "Printing, 62%", "Idle". */
  doing: string;
  title: string;
  titleEnglish: string | null;
  href: string | null;
  filament: HomeFilament | null;
  scene: PrintScene;
}

/** Where a slot is changed: its sheet on the Printers screen. */
export function slotHref(locationId: number | null | undefined): string {
  return locationId == null ? "/printers" : `/printers?slot=${locationId}`;
}

function slotsOf(p: PrinterCardView): SlotView[] {
  return p.units.flatMap((u) => u.slots);
}

/** The slot in use; between prints the one whose filament is still in the hotend. */
export function slotInUse(p: PrinterCardView): SlotView | null {
  const slots = slotsOf(p);
  return slots.find((s) => s.active) ?? slots.find((s) => s.loaded) ?? null;
}

function filamentOf(slot: SlotView | null): HomeFilament | null {
  if (!slot) return null;
  if (slot.spool) {
    const s = slot.spool;
    return { name: s.colorName, hexes: cleanHexes(s.swatchHex), value: `${formatGrams(s.remainingG)} left`, note: s.code, href: `/inventory/${s.code}` };
  }
  const r = slot.reading;
  if (r?.occupied !== true) return null;
  const href = slotHref(slot.locationId);
  if (slot.markedEmpty) return { name: slot.markedEmpty.colorName, hexes: cleanHexes(slot.markedEmpty.swatchHex), value: "Marked empty", note: slot.markedEmpty.code, href };
  return { name: r.catalogColorName ?? "AMS color", hexes: cleanHexes(r.hex), value: "Not linked yet", note: trayMaterial(r), href };
}

type Look = Pick<PrintScene, "hexes" | "finish" | "fill">;

/** An empty spool: nothing is claimed about a filament nobody knows. */
const UNKNOWN: Look = { hexes: [], fill: 0 };

function lookOf(slot: SlotView | null): Look {
  const d = slot?.drawing;
  return d?.kind === "filament" ? { hexes: d.hexes, finish: d.finish, fill: d.fill ?? 1 } : UNKNOWN;
}

const percentBig = (percent: number) => ({ value: String(percent), unit: "%", label: `${percent} percent done` });
const wordBig = (word: string) => ({ value: word, label: word });
const layers = (layer: number | null, total: number | null) => (layer !== null && total !== null && total > 0 ? `Layer ${layer} of ${total}` : null);
const lastReport = (p: PrinterCardView, now: number) => {
  const at = p.lastMessageAt ?? p.savedAt;
  return at === null ? null : `Last report ${formatAgo(at, now)}`;
};

function running(p: PrinterCardView, now: number): HomePrinter | null {
  const print = p.print;
  if (!print?.active || print.gcodeState === "FINISH" || print.gcodeState === "FAILED") return null;
  const talking = p.source === "live" && p.online !== false;
  const state: HomePrinterState = !talking ? "silent" : print.gcodeState === "PAUSE" ? "paused" : print.gcodeState === "RUNNING" ? "printing" : "preparing";
  const word = { printing: "Printing", preparing: "Preparing", paused: "Paused", silent: p.online === false ? "Offline" : "No signal" }[state as "printing" | "preparing" | "paused" | "silent"];
  const percent = print.percent === null ? null : Math.round(print.percent);
  const minutes = talking && state !== "preparing" && print.remainingMin ? formatMinutes(print.remainingMin) : null;
  const when = state !== "printing" ? word : print.readyAt !== null ? `Ready ${formatReady(print.readyAt, now)}` : percent === null ? null : word;
  const slot = slotInUse(p);
  return {
    serial: p.serial,
    name: p.name,
    state,
    busy: true,
    big: percent === null ? wordBig(word) : percentBig(percent),
    percent,
    when: percent === null && when === word ? null : when,
    left: minutes && `${minutes} left`,
    note: talking ? layers(print.layer, print.totalLayers) : lastReport(p, now),
    tab: state === "printing" ? (minutes ?? (percent === null ? word : formatPercent(percent))) : word,
    doing: percent === null ? word : `${word}, ${formatPercent(percent)}`,
    title: print.name?.trim() || "Untitled print",
    titleEnglish: print.nameEnglish,
    href: print.jobId === null ? null : `/prints/${print.jobId}`,
    filament: filamentOf(slot),
    scene: { kind: "print", ...lookOf(slot), pct: (percent ?? 0) / 100, run: state === "printing" ? 1 : 0, send: 1 },
  };
}

/** No print under way: the last one, standing there; else what there is to say without one. */
function resting(p: PrinterCardView, last: LastPrint | null, now: number): HomePrinter {
  const silent = p.online === false ? "Offline" : p.source === "none" ? "No report yet" : null;
  const doing = silent ?? (p.source === "saved" ? (lastReport(p, now) ?? "Idle") : "Idle");
  const slot = slotInUse(p);
  const base = { serial: p.serial, name: p.name, busy: false, left: null, doing };
  if (!last) {
    const waiting = p.source === "none";
    return {
      ...base,
      state: waiting ? "waiting" : "idle",
      big: wordBig(waiting ? "Waiting" : "Idle"),
      percent: null,
      when: p.online === false ? "Offline" : null,
      note: p.online === false ? lastReport(p, now) : null,
      tab: p.online === false ? "Offline" : waiting ? "Waiting" : "Idle",
      title: waiting ? "Waiting for the printer's first report" : "No prints yet",
      titleEnglish: null,
      href: null,
      filament: filamentOf(slot),
      scene: { kind: "print", ...lookOf(slot), pct: 0, run: 0, send: slot ? 1 : 0 },
    };
  }
  const state: HomePrinterState = last.outcome === "finished" ? "done" : last.outcome === "failed" ? "failed" : "idle";
  const word = state === "done" ? "Done" : state === "failed" ? "Failed" : "Idle";
  const percent = state === "done" ? 100 : last.lastPercent;
  const took = last.durationMs === null ? null : formatMinutes(Math.max(1, last.durationMs / 60_000));
  const facts = [state === "idle" ? "End not seen" : took && `Took ${took}`, last.grams !== null ? formatGrams(last.grams) : null].filter(Boolean).join(", ");
  const s = last.spool;
  return {
    ...base,
    state,
    big: wordBig(word),
    percent: state === "idle" ? null : percent,
    when: now - last.endedAt < 60_000 ? "Just now" : formatAgo(last.endedAt, now),
    note: [state === "failed" && percent !== null ? `At ${formatPercent(percent)}` : null, facts || null].filter(Boolean).join(". ") || null,
    tab: silent === "Offline" ? "Offline" : word,
    title: last.name,
    titleEnglish: last.nameEnglish,
    href: `/prints/${last.jobId}`,
    filament: s ? { name: s.colorName, hexes: s.hexes, value: `${formatGrams(s.remainingG)} left`, note: s.code, href: `/inventory/${s.code}` } : filamentOf(slot),
    scene: { kind: "print", ...(s ? { hexes: s.hexes, finish: s.finish, fill: s.fill } : lookOf(slot)), pct: (percent ?? 0) / 100, run: 0, send: 1 },
  };
}

export function homePrinter(p: PrinterCardView, last: LastPrint | null, now: number): HomePrinter {
  return running(p, now) ?? resting(p, last, now);
}

/** Which printer Home opens with: the first that prints, else the first one busy, else the first. */
export function firstChoice(printers: readonly HomePrinter[]): HomePrinter {
  return printers.find((p) => p.state === "printing") ?? printers.find((p) => p.busy) ?? printers[0];
}

/** Nearly nothing printed yet, the strand still at the spool: where the big scene comes from. */
export function openingOf(scene: PrintScene): PrintScene {
  return { ...scene, pct: Math.min(scene.pct, 0.02), run: 0, send: 0 };
}
