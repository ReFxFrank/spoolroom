import type { SpoolStatus } from "@/db/schema/inventory";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Pill tones defined in globals.css (`.pill[data-tone=...]`): text + 10-15% tint. */
export type PillTone = "violet" | "blue" | "amber" | "green" | "zinc" | "muted";

/** Spool status -> pill tone. One hue per lifecycle stage; empty and archived stay neutral. */
export const STATUS_TONE: Readonly<Record<SpoolStatus, PillTone>> = {
  ordered: "violet",
  sealed: "blue",
  open: "amber",
  loaded: "green",
  empty: "zinc",
  archived: "muted",
};

export const STATUS_LABEL: Readonly<Record<SpoolStatus, string>> = {
  ordered: "Ordered",
  sealed: "Sealed",
  open: "Open",
  loaded: "Loaded",
  empty: "Empty",
  archived: "Archived",
};

export function Pill({ tone = "zinc", className, children }: { tone?: PillTone; className?: string; children: ReactNode }) {
  return (
    <span className={cn("pill", className)} data-tone={tone}>
      {children}
    </span>
  );
}

export function StatusPill({ status, className }: { status: SpoolStatus; className?: string }) {
  return (
    <Pill tone={STATUS_TONE[status]} className={className}>
      <span className="pill-dot" aria-hidden="true" />
      {STATUS_LABEL[status]}
    </Pill>
  );
}
