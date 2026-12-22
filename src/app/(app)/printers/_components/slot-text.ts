/**
 * What the Printers screen says about a slot (pure, client-safe): the few lines under its bay, the
 * notes under the unit when something is wrong there, and what goes to the top of its sheet.
 */
import { amsRemainText, trayMaterial } from "@/components/printer-sync/printer-sync-logic";
import { formatGrams } from "@/lib/format";
import type { RunoutWarningView, SlotView, UnitView } from "@/lib/printer-sync/view";

type Hexes = string | readonly string[] | null;

/** The lines under a bay. */
export interface BayText {
  /** Grams of the spool on record. */
  grams: number | null;
  /** The color's name, or the slot's state in words. */
  name: string;
  /** Nothing is in there (or nobody knows): a quiet word, no color. */
  quiet: boolean;
  /** The color, always with its hex. */
  color: { name: string; hex: Hexes } | null;
  /** The spool's code, or what the AMS says the filament is. */
  note: string | null;
}

const AMS_COLOR = "AMS color";

export function bayText(slot: SlotView): BayText {
  const s = slot.spool;
  if (s) return { grams: s.remainingG, name: s.colorName, quiet: false, color: { name: s.colorName, hex: s.swatchHex }, note: s.code };
  const r = slot.reading;
  if (r?.occupied === true) {
    if (slot.markedEmpty) {
      const m = slot.markedEmpty;
      return { grams: null, name: "Marked empty", quiet: false, color: { name: m.colorName, hex: m.swatchHex }, note: m.code };
    }
    const question = slot.promptKind === "claim" ? "Is this one of your spools?" : r.settled ? "Which spool is this?" : "Reading the spool…";
    return {
      grams: null,
      name: question,
      quiet: false,
      color: { name: r.catalogColorName ?? AMS_COLOR, hex: r.hex },
      note: [trayMaterial(r) ?? "Unknown filament", r.colorCode].filter(Boolean).join(", "),
    };
  }
  return { grams: null, name: r?.occupied === false ? "Empty" : "Not reported yet", quiet: true, color: null, note: null };
}

/** Four bays side by side; the others (external holder, AMS HT) have one place. */
export function isTray(unit: Pick<UnitView, "kind">): boolean {
  return unit.kind !== "external" && unit.kind !== "ams_ht";
}

/** "slot 2" where the printer has one tray, else "AMS 1 slot 2"; "the external holder". */
export function slotWords(slot: Pick<SlotView, "label">, oneTray: boolean): string {
  if (slot.label.startsWith("External spool")) return slot.label === "External spool" ? "the external holder" : "the left external holder";
  return oneTray ? slot.label.replace(/^AMS \d+ (slot \d+)$/, "$1") : slot.label;
}

/** Something about a slot that shouldn't wait behind a tap. */
export interface SlotNote {
  key: string;
  slot: SlotView;
  /** The print may stop because of it. */
  hot: boolean;
  title: string;
  sub: string;
  act: "swap" | "weigh" | "put-back" | "look";
}

/**
 * The notes under a unit, the ones that may stop a print first. SPOOLROOM never claims that the
 * other spool takes over: that is a setting in the printer it can't see.
 */
export function slotNotes(unit: UnitView, warnings: readonly RunoutWarningView[], oneTray: boolean): SlotNote[] {
  const out: SlotNote[] = [];
  for (const slot of unit.slots) {
    const w = warnings.find((x) => x.slotKey === slot.key);
    if (w) {
      const backup = w.backup ? ` ${w.backup.code} in ${slotWords({ label: w.backup.slotLabel }, oneTray)} may take over.` : "";
      out.push({ key: `run:${slot.key}`, slot, hot: true, title: w.text, sub: `Needs about ${formatGrams(w.neededG)}, about ${formatGrams(w.leftG)} left (SPOOLROOM's estimate).${backup}`, act: "swap" });
    }
  }
  for (const slot of unit.slots) {
    const where = slotWords(slot, oneTray);
    if (slot.markedEmpty) {
      out.push({ key: `gone:${slot.key}`, slot, hot: false, title: `${slot.markedEmpty.code} is marked empty`, sub: `The AMS still reads it in ${where}.`, act: "put-back" });
    }
    if (!slot.spool) continue;
    if (slot.drift?.drifting) {
      out.push({
        key: `drift:${slot.key}`,
        slot,
        hot: false,
        title: `${slot.spool.code} doesn't match the AMS`,
        sub: `${formatGrams(slot.spool.remainingG)} here, ${formatGrams(slot.drift.amsG)} in the AMS (${slot.drift.amsPercent}%).`,
        act: "weigh",
      });
    }
    if (slot.reading?.occupied === false) {
      out.push({ key: `empty:${slot.key}`, slot, hot: false, title: `The ${unit.kind === "external" ? "printer" : "AMS"} reports ${where} empty`, sub: `${slot.spool.code} is on record there.`, act: "look" });
    }
  }
  return out;
}

/** "PLA Matte, 62%, 620 g": what the AMS says about the tray, for the slot's sheet. */
export function amsSays(slot: SlotView): string | null {
  const r = slot.reading;
  if (r?.occupied !== true) return null;
  return [trayMaterial(r), r.colorCode, amsRemainText(r)?.replace(" · ", ", ")].filter(Boolean).join(", ") || null;
}

/** `?slot=<location id>` on the Printers screen: the slot whose sheet it opens on arrival. */
export const SLOT_PARAM = "slot";

export function slotFromQuery(value: string | null | undefined): number | null {
  return value && /^\d{1,9}$/.test(value) ? Number(value) : null;
}
