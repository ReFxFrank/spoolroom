import { formatGrams } from "@/lib/format";
import { percentRemaining } from "@/lib/inventory/weights";
import { cn } from "@/lib/utils";
import { gaugeTone } from "./gauge-logic";

type RemainingGaugeProps = {
  remainingG: number | null | undefined;
  initialNetG: number | null | undefined;
  /** sm: thin bar for list rows; md: default; lg: spool detail. */
  size?: "sm" | "md" | "lg";
  /** Hide the "812 g · 81%" text (it's still the accessible value). */
  hideLabel?: boolean;
  /**
   * Paint the bar in the filament's own hex (spool cards). Low (amber) and critical (red) still
   * win, so low stock never depends on the filament color; the label and value carry it too.
   */
  tint?: string | null;
  className?: string;
};

/**
 * Remaining filament as a bar plus "812 g · 81%". The fill is neutral (or, with `tint`, the
 * filament's hex on a neutral hairline), amber under 25 % and red under 10 %.
 *
 *   <RemainingGauge remainingG={spool.remainingG} initialNetG={spool.initialNetG} />
 */
export function RemainingGauge({ remainingG, initialNetG, size = "md", hideLabel, tint, className }: RemainingGaugeProps) {
  const known = typeof remainingG === "number" && Number.isFinite(remainingG);
  const net = typeof initialNetG === "number" && initialNetG > 0 ? initialNetG : null;
  const pct = known && net ? percentRemaining(remainingG, net) : null;
  const tone = pct === null ? "ok" : gaugeTone(pct);
  const text = known ? (pct === null ? formatGrams(remainingG) : `${formatGrams(remainingG)} · ${pct}%`) : "Unknown";

  return (
    <div className={cn("flex min-w-0 items-center gap-2.5", size === "lg" && "flex-col items-stretch gap-1.5", className)}>
      <div
        role="meter"
        aria-label="Remaining"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct ?? 0}
        aria-valuetext={known ? text : "Remaining unknown"}
        // flex-1 only in the row layout: in the lg column layout a 0 flex-basis collapses the bar to 0 px.
        className={cn("gauge", size === "sm" && "gauge-sm", size === "lg" ? "gauge-lg w-full" : "min-w-8 flex-1")}
        data-tone={tone}
      >
        <span
          className="gauge-fill"
          data-tint={tint && tone === "ok" ? "" : undefined}
          style={tint && tone === "ok" ? { width: `${pct ?? 0}%`, backgroundColor: tint } : { width: `${pct ?? 0}%` }}
        />
      </div>
      {hideLabel ? null : (
        <span
          className={cn(
            // Shrinks (and wraps) only once the bar is down to its minimum: large text never overflows.
            "min-w-0 tabular text-fg-2",
            size === "lg" ? "text-sm font-medium" : "text-xs",
            tone === "low" && "text-warning",
            tone === "critical" && "text-danger",
          )}
        >
          {text}
        </span>
      )}
    </div>
  );
}
