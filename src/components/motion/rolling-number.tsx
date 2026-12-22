import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";
import { digitCells, digitWidth } from "./digits";

type RollingNumberProps = {
  /** The number as shown: "62", "6,556", "$24.99". Digits roll, everything else stands still. */
  value: string;
  /** Smaller unit after the number ("%", "g"). */
  unit?: string;
  /** Read out loud instead of the number and its unit, e.g. "62 percent done". */
  label?: string;
  /** Roll up from 0 the first time it is shown. Later changes always roll. */
  opening?: boolean;
  /** Inside `.figure` (wide digits, tight tracking). */
  wide?: boolean;
  className?: string;
};

/**
 * A number whose digits roll like a counter when it changes. Plain CSS (a transition on each
 * digit's strip), so it works in Server Components: a refresh with a new number is enough.
 *
 * The page's text holds the number once. What you see is CSS content, hidden from screen readers,
 * copy and tests; the real number is there in full for all of them.
 */
export function RollingNumber({ value, unit, label, opening = false, wide = false, className }: RollingNumberProps) {
  const tracking = wide ? -0.045 : 0;
  return (
    <span className={cn("rolling", className)}>
      <span className="sr-only">{label ?? (unit ? `${value} ${unit}` : value)}</span>
      <span aria-hidden="true" className="rolling-line">
        {digitCells(value).map((cell) =>
          cell.digit === null ? (
            <span key={cell.key} className="rolling-char" data-char={cell.char} />
          ) : (
            <span key={cell.key} className="reel" style={{ width: `${digitWidth(cell.digit, wide, tracking)}em` }}>
              <span className="reel-strip" data-roll={opening ? "" : undefined} style={{ "--digit": cell.digit } as CSSProperties} />
            </span>
          ),
        )}
        {unit ? <span className="rolling-char figure-unit" data-char={unit} /> : null}
      </span>
    </span>
  );
}

/** The one huge number of a screen (see `.figure`), rolling up when the screen opens. */
export function Figure({
  value,
  unit,
  label,
  size,
  className,
}: {
  value: string;
  unit?: string;
  label?: string;
  /** Font size, e.g. "4rem". Default 6.5rem (104px). */
  size?: string;
  className?: string;
}) {
  return (
    <span className={cn("figure", className)} style={size ? ({ "--figure": size } as CSSProperties) : undefined}>
      <RollingNumber value={value} unit={unit} label={label} opening wide />
    </span>
  );
}
