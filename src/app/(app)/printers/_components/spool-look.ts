/**
 * How the Printers screen draws and names a spool it has as a chip, an option or only as what the
 * AMS says about it (pure, client-safe).
 */
import type { FilamentSpec } from "@/components/pictures/drawn";
import { filamentDrawing } from "@/components/pictures/specs";
import type { SpoolOption } from "@/components/printer-sync/printer-sync-logic";
import { cleanHexes } from "@/components/swatch";
import type { PrintJobView, SpoolChipView } from "@/lib/printer-sync/view";

export function chipDrawing(s: SpoolChipView): FilamentSpec {
  return filamentDrawing({
    storeHex: null,
    colorHexes: cleanHexes(s.swatchHex),
    format: s.format,
    line: s.line,
    material: s.material,
    remainingG: s.remainingG,
    initialNetG: s.initialNetG,
    status: s.status,
  });
}

export function optionDrawing(o: SpoolOption): FilamentSpec {
  return filamentDrawing({
    storeHex: null,
    colorHexes: cleanHexes(o.swatchHex),
    format: o.format ?? "spool",
    line: o.productLabel,
    remainingG: o.remainingG,
    initialNetG: o.initialNetG,
    status: o.status,
  });
}

/** A tray as the AMS sees it: its color, and as much on it as it says (drawn full when it doesn't). */
export function trayDrawing(hex: string | null, remainPct?: number | null): FilamentSpec {
  const spec: FilamentSpec = { kind: "filament", hexes: cleanHexes(hex), format: "spool" };
  if (typeof remainPct === "number") spec.fill = Math.min(1, Math.max(0, remainPct / 100));
  return spec;
}

/** "Bambu Lab PLA Basic" of "Bambu Lab PLA Basic Jade White", for where the color stands beside it. */
export function withoutColor(productLabel: string, colorName: string): string {
  return productLabel.endsWith(` ${colorName}`) ? productLabel.slice(0, -colorName.length - 1) : productLabel;
}

type ColorOf = { colorName: string; swatchHex: string | readonly string[] | null };

/** The color a print is remembered by: of the spool that gave the most, else the first one it fed from. */
export function printColor(job: Pick<PrintJobView, "usage" | "slotsUsed" | "slotsUsedFrom">): ColorOf | null {
  const booked = job.usage.filter((u) => u.spool).sort((a, b) => b.grams - a.grams)[0]?.spool;
  // Everything that was loaded isn't what it printed with, unless it was the only one.
  const fed = job.slotsUsedFrom === "timeline" || job.slotsUsed.length === 1 ? job.slotsUsed.find((s) => s.spool)?.spool : null;
  return booked ?? fed ?? null;
}
