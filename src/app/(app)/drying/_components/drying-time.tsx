"use client";

import { DryingProgress } from "@/components/drying/drying-progress";
import { RollingNumber } from "@/components/motion/rolling-number";
import { useMinuteClock } from "@/components/offline/offline-provider";
import { formatDuration, formatPlanned, isPastPlanned } from "@/lib/drying/logic";

/** How long it has been drying, huge. The sentence with the same is there for screen readers. */
export function DryingTime({
  startedAt,
  plannedMinutes,
  serverNow,
}: {
  startedAt: number;
  plannedMinutes: number | null;
  serverNow: number;
}) {
  const now = Math.max(useMinuteClock(), serverNow);
  // "2 h 10 m": pairs of number and unit.
  const words = formatDuration(now - startedAt).split(" ");
  const due = isPastPlanned({ startedAt, plannedMinutes }, now);
  return (
    <div>
      <DryingProgress startedAt={startedAt} plannedMinutes={plannedMinutes} serverNow={serverNow} className="sr-only" />
      <p aria-hidden="true">
        <span className="figure orders-drying-time">
          {words.map((word, i) => (i % 2 === 0 ? <RollingNumber key={words[i + 1]} value={word} unit={words[i + 1]} wide /> : null))}
        </span>
      </p>
      <p className="mt-2 text-fg-2" aria-hidden="true">
        {plannedMinutes !== null ? `of ${formatPlanned(plannedMinutes)}` : "No end time set"}
        {due ? <span className="text-(--hot)"> · time&rsquo;s up</span> : null}
      </p>
    </div>
  );
}
