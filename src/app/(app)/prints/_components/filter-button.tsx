"use client";

import { SlidersHorizontal, X } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Sheet } from "@/components/ui/sheet";

export type FilterGroup = {
  label: string;
  /** The first one is "all of them". */
  chips: readonly { key: string; label: string; href: string; selected: boolean }[];
};

/**
 * The printer and project filters on a phone: a button in the search pill that opens them in a
 * sheet, and what is on under it, each with a way out. Wide screens show the groups themselves.
 */
export function PrintsFilterButton({ groups }: { groups: readonly FilterGroup[] }) {
  const [open, setOpen] = useState(false);
  if (groups.length === 0) return null;
  const on = groups.flatMap((g) => g.chips.slice(1).filter((c) => c.selected).map((c) => ({ ...c, group: g.label, off: g.chips[0].href })));
  return (
    <div className="prints-filter">
      <button type="button" className="prints-filter-button" aria-label={on.length > 0 ? `Filter, ${on.length} on` : "Filter"} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <SlidersHorizontal className="size-5" strokeWidth={1.75} aria-hidden="true" />
        {on.length > 0 ? <span className="prints-filter-count">{on.length}</span> : null}
      </button>
      {on.length > 0 ? (
        <div className="prints-filter-on" role="group" aria-label="Filters that are on">
          {on.map((c) => (
            <Link key={c.group} href={c.off} scroll={false} className="chip">
              <span className="sr-only">Remove filter </span>
              <span className="min-w-0 truncate">{c.label}</span>
              <X className="size-4 shrink-0" aria-hidden="true" />
            </Link>
          ))}
        </div>
      ) : null}
      <Sheet open={open} onOpenChange={setOpen} title="Filter prints">
        {open ? (
          <div className="flex flex-col gap-5">
            {groups.map((g) => (
              <div key={g.label} role="group" aria-label={g.label}>
                <p className="label" aria-hidden="true">
                  {g.label}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {g.chips.map((c) => (
                    <Link key={c.key} href={c.href} scroll={false} onClick={() => setOpen(false)} className="chip" data-selected={c.selected || undefined} aria-current={c.selected ? "true" : undefined}>
                      <span className="min-w-0 truncate">{c.label}</span>
                    </Link>
                  ))}
                </div>
              </div>
            ))}
          </div>
        ) : null}
      </Sheet>
    </div>
  );
}
