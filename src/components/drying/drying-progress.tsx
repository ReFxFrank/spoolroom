"use client";

import { useMinuteClock } from "@/components/offline/offline-provider";
import { dryingProgressText, isPastPlanned } from "@/lib/drying/logic";
import { cn } from "@/lib/utils";
import type { CSSProperties } from "react";

/**
 * "Drying · 2 h 10 m of 8 h", updated every minute. Rendered first with the server's clock
 * (`serverNow`), so the text is right before the page hydrates and never mismatches.
 */
export function DryingProgress({
  startedAt,
  plannedMinutes,
  serverNow,
  className,
}: {
  startedAt: number;
  plannedMinutes: number | null;
  serverNow: number;
  className?: string;
}) {
  const clock = useMinuteClock();
  const now = Math.max(clock, serverNow);
  const session = { startedAt, plannedMinutes };
  return (
    <span className={cn("tabular", className)} data-testid="drying-progress" data-due={isPastPlanned(session, now) || undefined}>
      {dryingProgressText(session, now)}
    </span>
  );
}

/** The same as a bar; nothing without a planned time. The text beside it says it in words. */
export function DryingBar({ startedAt, plannedMinutes, serverNow }: { startedAt: number; plannedMinutes: number | null; serverNow: number }) {
  const now = Math.max(useMinuteClock(), serverNow);
  if (!plannedMinutes) return null;
  const part = Math.min(1, Math.max(0, (now - startedAt) / (plannedMinutes * 60_000)));
  return (
    <span className="spool-drying-bar" aria-hidden="true">
      <span style={{ "--part": part.toFixed(3) } as CSSProperties} />
    </span>
  );
}
