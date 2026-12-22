"use client";

import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import type { ActionState } from "@/components/forms/action-state";
import { Input } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import { filterSpoolOptions, rankSpoolOptions, type SpoolOption } from "@/components/printer-sync/printer-sync-logic";
import { Sheet } from "@/components/ui/sheet";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { formatGrams } from "@/lib/format";
import { PickRow } from "./pick-row";
import { optionDrawing, withoutColor } from "./spool-look";

const MAX_RESULTS = 40;

type SpoolPickerSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  options: readonly SpoolOption[];
  /** What the AMS reports for the slot: matching material and color go first. */
  rankBy: { type: string | null; hex: string | null; locationId: number | null };
  /** Hidden from the list (the spool already in the slot). */
  excludeId?: number | null;
  /** The print still needs this much: a spool with less says so. */
  neededG?: number | null;
  /** Runs the Server Action for the picked spool; the sheet closes on success. */
  onPick: (spoolId: number) => Promise<ActionState>;
  /** Over the list: what is in the slot now. */
  top?: ReactNode;
  /** The list's heading, when there is something over it. */
  listTitle?: string;
  listHint?: string;
  /** Under the list (find it in the catalog). */
  footer?: ReactNode;
};

/**
 * Search-and-tap spool list in a Sheet (Printers screen): "What's in this slot?", and picking the
 * spool for an unbooked print slot. Spools whose material and color agree with the AMS come first.
 */
export function SpoolPickerSheet({ open, onOpenChange, title, description, options, rankBy, excludeId, neededG, onPick, top, listTitle, listHint, footer }: SpoolPickerSheetProps) {
  const [query, setQuery] = useState("");
  const [error, setError] = useState<ActionState | null>(null);
  const [pending, startTransition] = useTransition();
  const { toast } = useToast();
  const headingId = useId();
  const content = useRef<HTMLDivElement>(null);

  // One sheet for many slots: what the last one was scrolled to means nothing to this one.
  useEffect(() => {
    if (open) content.current?.closest(".sheet-body")?.scrollTo(0, 0);
  }, [open]);

  const ranked = useMemo(
    () => rankSpoolOptions(options, rankBy).filter((r) => r.option.id !== excludeId),
    [options, rankBy, excludeId],
  );
  const results = useMemo(() => filterSpoolOptions(ranked, query), [ranked, query]);

  function pick(spoolId: number) {
    setError(null);
    startTransition(async () => {
      const r = await onPick(spoolId);
      if (r.ok) {
        if (r.message) toast(r.message, { tone: "success" });
        setQuery("");
        onOpenChange(false);
      } else {
        setError(r);
      }
    });
  }

  return (
    <Sheet
      open={open}
      onOpenChange={(o) => {
        if (!o) {
          setQuery("");
          setError(null);
        }
        onOpenChange(o);
      }}
      title={title}
      description={description}
    >
      <div ref={content} className="flex flex-col gap-6">
        {top}
        <section aria-labelledby={listTitle ? headingId : undefined} aria-label={listTitle ? undefined : "Spools"} className="flex flex-col gap-3">
          {listTitle ? (
            <div>
              <h3 id={headingId} className="section-title">
                {listTitle}
              </h3>
              {listHint ? <p className="caption mt-0.5 text-pretty">{listHint}</p> : null}
            </div>
          ) : null}
          <Input
            type="search"
            aria-label="Search spools"
            placeholder="Search color, code or brand"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoComplete="off"
            enterKeyHint="search"
          />
          {error ? <FormMessage state={error} /> : null}
          {ranked.length === 0 ? (
            <p className="caption py-2">
              No sealed or open spools to pick.{" "}
              <Link href="/inventory/new" className="link">
                Add spools
              </Link>
            </p>
          ) : results.length === 0 ? (
            <p className="caption py-2">No spools match &ldquo;{query}&rdquo;.</p>
          ) : (
            <ul className="rows" aria-label="Spools">
              {results.slice(0, MAX_RESULTS).map(({ option, reason }) => (
                <SpoolRow key={option.id} option={option} reason={reason} neededG={neededG ?? null} disabled={pending} onPick={pick} />
              ))}
            </ul>
          )}
          {results.length > MAX_RESULTS ? (
            <p className="caption">
              Showing {MAX_RESULTS} of {results.length}. Keep typing to narrow it down.
            </p>
          ) : null}
        </section>
        {footer}
      </div>
    </Sheet>
  );
}

function SpoolRow({ option: o, reason, neededG, disabled, onPick }: { option: SpoolOption; reason: string | null; neededG: number | null; disabled: boolean; onPick: (id: number) => void }) {
  const short = neededG !== null && o.remainingG < neededG;
  return (
    <PickRow
      name={o.colorName}
      code={o.code}
      hex={o.swatchHex}
      picture={o.photo}
      drawing={optionDrawing(o)}
      product={withoutColor(o.productLabel, o.colorName)}
      note={[o.locationLabel, reason].filter(Boolean).join(". ")}
      value={formatGrams(o.remainingG)}
      valueSub={short ? `Needs ${formatGrams(neededG)}` : <StatusPill status={o.status} />}
      short={short}
      label={`${o.code}: ${o.productLabel}, ${formatGrams(o.remainingG)} left${short ? `, the print needs ${formatGrams(neededG)}` : ""}`}
      disabled={disabled}
      onPick={() => onPick(o.id)}
    />
  );
}
