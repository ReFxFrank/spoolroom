/** How a print is told and drawn wherever prints are listed (pure, client-safe). */
import { cleanHexes } from "@/components/swatch";
import { fillOf, finishFromName, type PrintScene } from "@/components/studio/scene";
import { formatGrams, formatPercent } from "@/lib/format";
import { PRINT_OUTCOME_LABEL, type PrintOutcome } from "@/lib/prints/models";
import type { PrintLine, PrintListItem } from "@/lib/prints/service";
import { mergeColors, type BandColor } from "./filament-band-logic";

/** Name and hex for a line's swatch: the spool's product color, else what the tray reported. */
export function lineSwatch(line: Pick<PrintLine, "spool" | "trayType" | "trayHex" | "filamentType">): { name: string; hex: string | readonly string[] | null } {
  if (line.spool) return { name: line.spool.colorName, hex: line.spool.hex };
  return { name: `${line.trayType ?? line.filamentType ?? "Filament"}, no spool`, hex: line.trayHex };
}

export function lineColors(lines: readonly PrintLine[]): BandColor[] {
  return mergeColors(lines.map((l) => ({ key: l.key, ...lineSwatch(l), grams: l.grams })));
}

/**
 * "Printing 35%", "Failed or cancelled at 63%" (the printer reports both the same way, so they can't
 * be told apart), "Finished", "End not seen".
 */
export function outcomeText(outcome: PrintOutcome, percent: number | null): string {
  const label = PRINT_OUTCOME_LABEL[outcome];
  if (percent === null) return label;
  if (outcome === "printing") return `${label} ${formatPercent(percent)}`;
  return outcome === "failed" ? `${label} at ${formatPercent(percent)}` : label;
}

/** A figure with its unit apart, for the huge number: "1,240" "g", "12.3" "kg". */
export function splitUnit(text: string): { value: string; unit?: string } {
  const at = text.lastIndexOf(" ");
  return at < 0 ? { value: text } : { value: text.slice(0, at), unit: text.slice(at + 1) };
}

/** The line most of a print came from; before its grams are known the first one. */
export function mainLine<L extends Pick<PrintLine, "grams">>(lines: readonly L[]): L | null {
  return lines.reduce<L | null>((best, l) => (best === null || (l.grams ?? 0) > (best.grams ?? 0) ? l : best), null);
}

type SpoolNow = { remainingG: number; initialNetG: number };

/** The print as an object: a part as tall as it got, next to the spool it came from as it is now. */
export function printScene(print: Pick<PrintListItem, "outcome" | "lastPercent" | "lines">, spoolNow: (id: number) => SpoolNow | undefined): PrintScene {
  const line = mainLine(print.lines);
  const hexes = line ? cleanHexes(lineSwatch(line).hex) : [];
  const now = line?.spool ? spoolNow(line.spool.id) : undefined;
  const pct = print.outcome === "finished" ? 1 : Math.min(1, Math.max(0, (print.lastPercent ?? 0) / 100));
  return {
    kind: "print",
    hexes,
    finish: line?.spool ? finishFromName(line.spool.line, line.spool.material) : "basic",
    fill: now ? fillOf(now.remainingG, now.initialNetG) : hexes.length > 0 ? 1 : 0,
    pct,
    run: print.outcome === "printing" ? 1 : 0,
    send: 1,
  };
}

/** Its first layer, before anything has happened. */
export const firstLayer = (scene: PrintScene): PrintScene => ({ ...scene, pct: Math.min(scene.pct, 0.02), run: 0, send: 0 });

/** The part of a print's cost that has no price, in words. */
export const noPriceFor = (grams: number) => `no price for ${formatGrams(grams)}`;
