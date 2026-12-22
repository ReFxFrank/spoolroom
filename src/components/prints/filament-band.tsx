/**
 * What a print, a model or a project took, as one line of filament: cut into its colors, each as
 * long as its grams. Hatched where the color isn't known. Decorative: the colors stand next to it
 * with their names and hexes (FilamentColors). Server-safe.
 */
import type { CSSProperties } from "react";
import { barBackground, Swatch } from "@/components/swatch";
import { formatGrams } from "@/lib/format";
import { cn } from "@/lib/utils";
import { bandEdge, bandLength, type BandColor, type BandPart } from "./filament-band-logic";

export function FilamentBand({ parts, size = 6, of, className }: { parts: readonly BandPart[]; size?: 6 | 14; of?: number; className?: string }) {
  if (parts.length === 0) return null;
  const total = parts.reduce((s, p) => s + p.grams, 0);
  return (
    <span aria-hidden="true" className={cn("prints-band", className)} data-size={size} style={{ width: `${bandLength(total, of)}%` }}>
      {parts.map((p) => (
        <span
          key={p.key}
          className="prints-band-part"
          data-unknown={(p.hexes.length === 0 && !p.rest) || undefined}
          data-rest={p.rest || undefined}
          data-edge={bandEdge(p.hexes) ?? undefined}
          style={{ flexGrow: p.grams, background: p.hexes.length > 0 ? barBackground(p.hexes) : undefined } as CSSProperties}
        />
      ))}
    </span>
  );
}

/** The colors of a band in words: name and hex, the first few of them. */
export function FilamentColors({
  colors,
  max = 3,
  more = 0,
  grams = false,
  label = "Filament",
  testId,
  className,
}: {
  colors: readonly BandColor[];
  max?: number;
  /** Colors there are beyond the ones given. */
  more?: number;
  /** With each color's grams. */
  grams?: boolean;
  label?: string;
  testId?: string;
  className?: string;
}) {
  if (colors.length === 0) return null;
  // "+ 1 more" takes the room of the one it leaves out.
  const shown = colors.length <= max + 1 ? colors : colors.slice(0, max);
  const left = colors.length - shown.length + more;
  return (
    <ul aria-label={label} className={cn("prints-colors", className)}>
      {shown.map((c) => (
        <li key={c.key} data-testid={testId}>
          <Swatch name={c.name} hex={c.hex} size="xs" layout="inline" wrap />
          {grams && c.grams !== null ? <span className="caption">{formatGrams(c.grams)}</span> : null}
        </li>
      ))}
      {left > 0 ? <li className="caption">+ {left} more</li> : null}
    </ul>
  );
}
