"use client";

import Link from "next/link";
import { useMemo, useState, useTransition, type ReactNode } from "react";
import type { ActionState } from "@/components/forms/action-state";
import { Input } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import { Swatch } from "@/components/swatch";
import { Sheet } from "@/components/ui/sheet";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { filterSpoolOptions, rankSpoolOptions, type SpoolOption } from "@/components/printer-sync/printer-sync-logic";
import { formatGrams } from "@/lib/format";
import { percentRemaining } from "@/lib/inventory/weights";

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
  /** Runs the Server Action for the picked spool; the sheet closes on success. */
  onPick: (spoolId: number) => Promise<ActionState>;
  /** Extra controls under the list (find in catalog, empty the slot). */
  footer?: ReactNode;
};

/**
 * Search-and-tap spool list in a Sheet (Printers screen): "This slot holds ...", and picking the
 * spool for an unbooked print slot. Spools whose material and color agree with the AMS come first.
 */
export function SpoolPickerSheet({ open, onOpenChange, title, description, options, rankBy, excludeId, onPick, footer }: SpoolPickerSheetProps) {
  const [query, setQuery] = useState("");
  const [error, setError] = useState<ActionState | null>(null);
  const [pending, startTransition] = useTransition();
  const { toast } = useToast();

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
      <div className="flex flex-col gap-3">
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
          <p className="muted py-3 text-sm">
            No sealed or open spools to pick.{" "}
            <Link href="/inventory/new" className="link">
              Add spools
            </Link>
          </p>
        ) : results.length === 0 ? (
          <p className="muted py-3 text-sm">No spools match &ldquo;{query}&rdquo;.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-line" aria-label="Spools">
            {results.slice(0, MAX_RESULTS).map(({ option: o, reason }) => (
              <li key={o.id}>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => pick(o.id)}
                  className="flex min-h-14 w-full items-center gap-3 rounded-md px-1 py-2.5 text-left transition-colors duration-150 ease-out hover:bg-hover active:bg-press disabled:opacity-60"
                  aria-label={`${o.code}: ${o.productLabel}`}
                >
                  <Swatch name={o.colorName} hex={o.swatchHex} size="md" className="w-36 shrink-0 sm:w-44" />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate text-sm text-fg">{o.productLabel}</span>
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-muted">
                      <span className="mono">{o.code}</span>
                      <span className="tabular">
                        {formatGrams(o.remainingG)} · {percentRemaining(o.remainingG, o.initialNetG)}%
                      </span>
                      {o.locationLabel ? <span className="truncate">{o.locationLabel}</span> : null}
                    </span>
                    {reason ? <span className="text-xs font-medium text-success">{reason}</span> : null}
                  </span>
                  <StatusPill status={o.status} className="shrink-0" />
                </button>
              </li>
            ))}
          </ul>
        )}
        {results.length > MAX_RESULTS ? (
          <p className="muted text-xs">
            Showing {MAX_RESULTS} of {results.length}. Keep typing to narrow it down.
          </p>
        ) : null}
        {footer ? <div className="flex flex-col gap-2 border-t border-line pt-3">{footer}</div> : null}
      </div>
    </Sheet>
  );
}
