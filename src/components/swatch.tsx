import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";

/**
 * Filament color swatch.
 *
 * Color accuracy beats style: the fill is always solid (alpha dropped) and
 * sits on a two-part neutral ring (`.swatch` in globals.css): a
 * surface-coloured gap, then a mid-grey hairline, so white, black and mid-grey
 * fills all keep a visible edge in both themes. It is never placed under blur, tint
 * or opacity. The color name and hex are always rendered next to it so
 * similar colors can be told apart, including for color-blind use.
 *
 * Multi-color filaments (dual/tri/rainbow) pass several hex values; the disc
 * is split into equal hard-edged sectors.
 */

const HEX_RE = /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/** Normalizes `#abc`, `abc`, `#aabbcc`, `aabbccff` (AMS RRGGBBAA) to `#AABBCC`, or null. */
export function normalizeHex(value: string): string | null {
  const m = HEX_RE.exec(value.trim());
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = h.replace(/./g, (c) => c + c);
  return `#${h.slice(0, 6).toUpperCase()}`;
}

/** Background for a solid or evenly split multi-color disc. */
export function swatchBackground(hexes: readonly string[]): string {
  if (hexes.length === 1) return hexes[0];
  const step = 360 / hexes.length;
  const stops = hexes.map((h, i) => `${h} ${i * step}deg ${(i + 1) * step}deg`).join(", ");
  return `conic-gradient(from -90deg, ${stops})`;
}

const SIZES = {
  xs: "size-3.5",
  sm: "size-5",
  md: "size-7",
  lg: "size-10",
  xl: "size-14",
} as const;

export type SwatchSize = keyof typeof SIZES;

type SwatchProps = {
  /** Color name as printed by the manufacturer, e.g. "Jade White". */
  name: string;
  /** One hex for solid colors, several for multi-color filaments. */
  hex: string | readonly string[] | null | undefined;
  size?: SwatchSize;
  /** `inline`: name and hex on one line. `stacked`: name above hex. */
  layout?: "inline" | "stacked";
  /**
   * Let the name and hex wrap instead of truncating. Use it where the owner checks the color against
   * the box (catalog confirm sheets, picker results), so neither is ever cut off on a phone.
   */
  wrap?: boolean;
  /** Overrides the name's type style (e.g. the spool card title), keeping it beside the swatch. */
  nameClassName?: string;
  className?: string;
};

export function Swatch({ name, hex, size = "md", layout = "stacked", wrap = false, nameClassName, className }: SwatchProps) {
  const raw = hex == null ? [] : typeof hex === "string" ? [hex] : hex;
  const hexes = raw.map(normalizeHex).filter((h): h is string => h !== null);
  const known = hexes.length > 0;
  const hexLabel = known ? hexes.join(" / ") : "No hex";

  const discStyle: CSSProperties = known
    ? { background: swatchBackground(hexes) }
    : {
        // Unknown color: neutral hatch so it can't be mistaken for a real fill.
        background: "repeating-linear-gradient(45deg, var(--swatch-unknown-a) 0 3px, var(--swatch-unknown-b) 3px 6px)",
      };

  return (
    <span className={cn("inline-flex min-w-0 items-center gap-2.5", className)}>
      <span
        role="img"
        aria-label={`${name}, ${known ? hexLabel : "hex unknown"}`}
        className={cn("swatch", SIZES[size])}
        style={discStyle}
      />
      <span
        className={cn(
          "min-w-0 leading-tight",
          layout === "inline" ? cn("flex items-baseline gap-2", wrap && "flex-wrap gap-y-0.5") : "flex flex-col",
        )}
      >
        <span className={cn("text-sm font-medium text-fg", wrap ? "break-words" : "truncate", nameClassName)}>{name}</span>
        {/* Hex codes in mono (12px, muted); the "No hex" placeholder is prose, so sans. */}
        <span className={cn("text-xs text-fg-muted", wrap ? "break-all" : "truncate", known && "mono")}>{hexLabel}</span>
      </span>
    </span>
  );
}
