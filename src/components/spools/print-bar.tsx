import { barBackground, cleanHexes } from "@/components/swatch";
import { cn } from "@/lib/utils";

/**
 * How far a print is, in the color it prints with. `warnAt` puts a small orange-red mark where its
 * spool may run out.
 */
export function PrintBar({
  percent,
  hex,
  warnAt,
  label = "Print progress",
  className,
}: {
  percent: number | null;
  /** The filament in use: one hex, several, or null when it isn't known (then the bar is ink). */
  hex: string | readonly string[] | null | undefined;
  warnAt?: number | null;
  label?: string;
  className?: string;
}) {
  const hexes = cleanHexes(hex);
  const done = Math.min(100, Math.max(0, Math.round(percent ?? 0)));
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent === null ? undefined : done}
      className={cn("print-bar", className)}
    >
      <span className="gauge">
        <span
          className="gauge-fill"
          data-tint={hexes.length > 0 ? "" : undefined}
          style={{ width: `${done}%`, background: hexes.length > 0 ? barBackground(hexes) : "var(--ink)" }}
        />
      </span>
      {typeof warnAt === "number" ? <span className="print-bar-mark" style={{ left: `${Math.min(100, Math.max(0, warnAt))}%` }} /> : null}
    </div>
  );
}
