import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";

/**
 * Filament color swatch.
 *
 * Color accuracy beats style: the fill is always solid (alpha dropped) and
 * sits on a two-part neutral ring (`.swatch` in globals.css): a gap in the
 * ground's color, then a mid-grey hairline, so white, black and mid-grey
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

/**
 * Several colors side by side in a bar (what is left on a spool, a print's progress), in the
 * product's order and with hard edges like the swatch. One hex: just that.
 */
export function barBackground(hexes: readonly string[]): string {
  if (hexes.length <= 1) return hexes[0] ?? "";
  const step = 100 / hexes.length;
  return `linear-gradient(90deg, ${hexes.map((h, i) => `${h} ${i * step}% ${(i + 1) * step}%`).join(", ")})`;
}

/** Hexes as given (one, several, none) to clean "#RRGGBB" ones. */
export function cleanHexes(hex: string | readonly string[] | null | undefined): string[] {
  const raw = hex == null ? [] : typeof hex === "string" ? [hex] : hex;
  return raw.map(normalizeHex).filter((h): h is string => h !== null);
}

const hexText = (hexes: readonly string[]) => (hexes.length > 0 ? hexes.join(" / ") : "No hex");

const SIZES = {
  dot: "swatch-dot",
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

/**
 * The disc alone, for a layout that writes the name and the hex next to it itself. Never without
 * them: a color on a screen is a guess, its hex isn't.
 */
export function SwatchDisc({ name, hex, size = "md", className }: { name: string; hex: SwatchProps["hex"]; size?: SwatchSize; className?: string }) {
  const hexes = cleanHexes(hex);
  const style: CSSProperties =
    hexes.length > 0
      ? { background: swatchBackground(hexes) }
      : {
          // Unknown color: neutral hatch so it can't be mistaken for a real fill.
          background: "repeating-linear-gradient(45deg, var(--swatch-unknown-a) 0 3px, var(--swatch-unknown-b) 3px 6px)",
        };
  return (
    <span
      role="img"
      aria-label={`${name}, ${hexes.length > 0 ? hexText(hexes) : "hex unknown"}`}
      className={cn("swatch", SIZES[size], className)}
      style={style}
    />
  );
}

/** A dot and its hex on one small line, for right under the color's name. */
export function SwatchHex({ name, hex, className }: { name: string; hex: SwatchProps["hex"]; className?: string }) {
  return (
    <span className={cn("swatch-hex", className)}>
      <SwatchDisc name={name} hex={hex} size="dot" />
      <span className="min-w-0 [overflow-wrap:anywhere]">{hexText(cleanHexes(hex))}</span>
    </span>
  );
}

export function Swatch({ name, hex, size = "md", layout = "stacked", wrap = false, nameClassName, className }: SwatchProps) {
  const hexes = cleanHexes(hex);
  const known = hexes.length > 0;

  return (
    <span className={cn("inline-flex min-w-0 items-center gap-2.5", className)}>
      <SwatchDisc name={name} hex={hex} size={size} />
      <span
        className={cn(
          "min-w-0 leading-tight",
          layout === "inline" ? cn("flex items-baseline gap-2", wrap && "flex-wrap gap-y-0.5") : "flex flex-col",
        )}
      >
        <span className={cn("text-sm font-semibold text-fg", wrap ? "break-words" : "truncate", nameClassName)}>{name}</span>
        <span className={cn("text-xs text-fg-muted", wrap ? "break-words" : "truncate", known && "mono")}>{hexText(hexes)}</span>
      </span>
    </span>
  );
}
