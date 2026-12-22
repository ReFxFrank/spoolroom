import { barBackground, cleanHexes } from "@/components/swatch";
import { cn } from "@/lib/utils";

/**
 * What there is of a filament, with a mark where the prints would have used up their part: a bar
 * that reaches past the mark is enough. Decorative: the grams stand next to it.
 */
export function NeedGauge({ haveG, needG, fullG, hex, className }: { haveG: number; needG: number; fullG?: number | null; hex: string | readonly string[] | null; className?: string }) {
  const hexes = cleanHexes(hex);
  const scale = Math.max(haveG, needG, fullG ?? 0, 1);
  const at = (grams: number) => `${Math.min(100, Math.max(0, (grams / scale) * 100))}%`;
  return (
    <span aria-hidden="true" className={cn("prints-need-gauge", className)}>
      <span className="gauge">
        <span className="gauge-fill" data-tint={hexes.length > 0 ? "" : undefined} style={{ width: at(haveG), background: hexes.length > 0 ? barBackground(hexes) : undefined }} />
      </span>
      <span className="prints-need-mark" data-short={haveG < needG || undefined} style={{ left: at(needG) }} />
    </span>
  );
}
