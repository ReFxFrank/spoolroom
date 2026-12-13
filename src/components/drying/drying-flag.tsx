/**
 * The drying line on a spool card or table row (server-safe): "Drying · 2 h 10 m of 8 h" while the
 * spool is in a running session, else "Open 45 days, not dried" when the open-too-long rule flags
 * it, else nothing.
 */
import { Droplets, Timer } from "lucide-react";
import { Pill } from "@/components/ui/status-pill";
import type { DryingOpenDays, LocationType, SpoolStatus } from "@/db/schema/inventory";
import { openTooLong, openTooLongText } from "@/lib/drying/logic";
import { DryingProgress } from "./drying-progress";

/** What the cards need (built once per page by dryingCardContext in src/lib/drying/service.ts). */
export interface DryingFlagContext {
  running: ReadonlyMap<number, { startedAt: number; plannedMinutes: number | null }>;
  openDays: DryingOpenDays;
  now: number;
}

export interface DryingFlagSpool {
  id: number;
  status: SpoolStatus;
  openedAt: Date | number | null;
  driedAt: Date | number | null;
  createdAt: Date | number;
  locationType: LocationType | null;
  material: string;
  line: string | null;
}

export function DryingFlag({ spool, ctx, className }: { spool: DryingFlagSpool; ctx: DryingFlagContext | undefined; className?: string }) {
  if (!ctx) return null;
  const running = ctx.running.get(spool.id);
  if (running) {
    return (
      <Pill tone="blue" className={className}>
        <Droplets className="size-3" aria-hidden="true" />
        <DryingProgress startedAt={running.startedAt} plannedMinutes={running.plannedMinutes} serverNow={ctx.now} />
      </Pill>
    );
  }
  const flag = openTooLong(spool, ctx.openDays, ctx.now);
  if (!flag) return null;
  return (
    <Pill tone="amber" className={className}>
      <Timer className="size-3" aria-hidden="true" />
      <span data-testid="open-too-long">{openTooLongText(flag)}</span>
    </Pill>
  );
}
