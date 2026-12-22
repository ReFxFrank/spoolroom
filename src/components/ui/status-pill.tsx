import type { ReactNode } from "react";
import type { SpoolStatus } from "@/db/schema/inventory";
import { cn } from "@/lib/utils";

/**
 * Pill tones, defined in globals.css (`.pill[data-tone=...]`):
 *   neutral  a fact: grey (the default)
 *   outline  on its way, not there yet, not confirmed
 *   strong   good news that matters now: ink
 *   hot      heat, or something needs you: the one orange-red
 *   quiet    past or put away: plain grey words
 * There is no green, blue or amber: filament is the only color in the app.
 */
export type PillTone = "neutral" | "outline" | "strong" | "hot" | "quiet";

export const STATUS_LABEL: Readonly<Record<SpoolStatus, string>> = {
  ordered: "Ordered",
  sealed: "Sealed",
  open: "Open",
  loaded: "Loaded",
  empty: "Empty",
  archived: "Archived",
};

/**
 * One mark per state, told apart by shape alone: still to come (dashed), full and closed (ring),
 * in use (half), in a printer (solid), used up (struck through), put away (a dash).
 */
const STATUS_MARK: Readonly<Record<SpoolStatus, ReactNode>> = {
  ordered: <circle cx="6" cy="6" r="4.25" strokeDasharray="2.225 2.225" />,
  sealed: <circle cx="6" cy="6" r="4.25" />,
  open: (
    <>
      <circle cx="6" cy="6" r="4.25" />
      <path d="M1.75 6a4.25 4.25 0 0 0 8.5 0Z" fill="currentColor" stroke="none" />
    </>
  ),
  loaded: <circle cx="6" cy="6" r="5" fill="currentColor" stroke="none" />,
  empty: (
    <>
      <circle cx="6" cy="6" r="4.25" />
      <path d="m3 9 6-6" />
    </>
  ),
  archived: <path d="M2.5 6h7" />,
};

export function Pill({ tone = "neutral", className, children }: { tone?: PillTone; className?: string; children: ReactNode }) {
  return (
    <span className={cn("pill", className)} data-tone={tone}>
      {children}
    </span>
  );
}

/** A spool's state: a small mark and the word, no box around it. */
export function StatusPill({ status, className }: { status: SpoolStatus; className?: string }) {
  const past = status === "empty" || status === "archived";
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-xs font-semibold whitespace-nowrap", past ? "text-fg-muted" : "text-fg-2", className)}>
      <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className="size-3 shrink-0" aria-hidden="true">
        {STATUS_MARK[status]}
      </svg>
      {STATUS_LABEL[status]}
    </span>
  );
}
