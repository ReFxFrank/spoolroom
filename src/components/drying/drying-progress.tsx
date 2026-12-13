"use client";

import { useMinuteClock } from "@/components/offline/offline-provider";
import { dryingProgressText, isPastPlanned } from "@/lib/drying/logic";
import { cn } from "@/lib/utils";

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
