// Shared pieces of the print history screens (server components, no client JS).
import Link from "next/link";
import { Swatch } from "@/components/swatch";
import { Pill, type PillTone } from "@/components/ui/status-pill";
import { formatPercent } from "@/lib/format";
import { PRINT_OUTCOME_LABEL, type PrintOutcome } from "@/lib/prints/models";
import type { PrintLine } from "@/lib/prints/service";
import { cn } from "@/lib/utils";

const OUTCOME_TONE: Readonly<Record<PrintOutcome, PillTone>> = {
  printing: "blue",
  finished: "green",
  failed: "amber",
  unknown: "zinc",
};

export function OutcomePill({ outcome, percent, className }: { outcome: PrintOutcome; percent?: number | null; className?: string }) {
  return (
    <Pill tone={OUTCOME_TONE[outcome]} className={className}>
      <span className="pill-dot" aria-hidden="true" />
      {outcome === "printing" ? `Printing${percent !== null && percent !== undefined ? ` ${formatPercent(percent)}` : ""}` : PRINT_OUTCOME_LABEL[outcome]}
    </Pill>
  );
}

/** Name and hex for a line's swatch: the spool's product color, else what the tray reported. */
export function lineSwatch(line: PrintLine): { name: string; hex: string | readonly string[] | null } {
  if (line.spool) return { name: line.spool.colorName, hex: line.spool.hex };
  return { name: `${line.trayType ?? line.filamentType ?? "Filament"}, no spool`, hex: line.trayHex };
}

/** The filament a print used, as compact swatch chips (name and hex always shown). */
export function FilamentChips({ lines, className }: { lines: readonly PrintLine[]; className?: string }) {
  if (lines.length === 0) return null;
  return (
    <ul aria-label="Filament" className={cn("flex flex-wrap gap-x-3 gap-y-1.5", className)}>
      {lines.map((l) => {
        const s = lineSwatch(l);
        return (
          <li key={l.key} className="min-w-0 max-w-full" data-testid="print-chip">
            <Swatch name={s.name} hex={s.hex} size="xs" layout="inline" wrap />
          </li>
        );
      })}
    </ul>
  );
}

const TAB_ITEMS = [
  { key: "list", href: "/prints", label: "All prints" },
  { key: "models", href: "/prints/models", label: "By model" },
] as const;

/** "All prints" / "By model" switch (links, so it works without JS). */
export function PrintsTabs({ current, query }: { current: "list" | "models"; query?: string }) {
  return (
    <nav aria-label="Print history views" className="mb-4 inline-flex rounded-[0.75rem] bg-sunken p-1">
      {TAB_ITEMS.map((t) => {
        const selected = t.key === current;
        return (
          <Link
            key={t.key}
            href={`${t.href}${query ?? ""}`}
            aria-current={selected ? "page" : undefined}
            className={cn(
              "inline-flex min-h-11 items-center rounded-[0.5rem] px-4 text-sm font-medium transition-colors duration-150 ease-out lg:min-h-9",
              selected ? "bg-surface text-fg shadow-sm" : "text-fg-2 hover:text-fg",
            )}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
