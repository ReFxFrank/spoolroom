import { Check } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { LinkPending } from "./link-pending";

export type FilterChip = {
  key: string;
  label: ReactNode;
  /** Link chip (server-friendly; filters live in the URL). */
  href?: string;
  /** Button chip (client components only). */
  onSelect?: () => void;
  selected?: boolean;
  /** Optional count shown after the label, e.g. 12. */
  count?: number;
  icon?: ReactNode;
};

type FilterChipsProps = {
  /** Accessible name of the chip row, e.g. "Status". */
  label: string;
  chips: readonly FilterChip[];
  className?: string;
};

/**
 * Horizontally scrollable chip row for filters. Link chips mark the selected
 * one with aria-current; button chips use aria-pressed. Works in Server
 * Components when every chip has an href.
 *
 *   <FilterChips label="Status" chips={STATUSES.map((s) => ({
 *     key: s, label: STATUS_LABEL[s], href: hrefWithParam("/inventory", sp, "status", s), selected: s === current,
 *   }))} />
 */
export function FilterChips({ label, chips, className }: FilterChipsProps) {
  return (
    <div role="group" aria-label={label} className={cn("chip-row", className)}>
      {chips.map((chip) => (
        <Chip key={chip.key} chip={chip} />
      ))}
    </div>
  );
}

export function Chip({ chip }: { chip: FilterChip }) {
  const content = (
    <>
      {chip.selected ? <Check className="size-3.5" aria-hidden="true" /> : chip.icon}
      <span>{chip.label}</span>
      {chip.count !== undefined ? <span className="chip-count tabular">{chip.count}</span> : null}
    </>
  );
  if (chip.href !== undefined) {
    return (
      <Link
        href={chip.href}
        scroll={false}
        className="chip"
        data-selected={chip.selected || undefined}
        aria-current={chip.selected ? "true" : undefined}
      >
        {content}
        <LinkPending />
      </Link>
    );
  }
  return (
    <button
      type="button"
      className="chip"
      data-selected={chip.selected || undefined}
      aria-pressed={Boolean(chip.selected)}
      onClick={chip.onSelect}
    >
      {content}
    </button>
  );
}
