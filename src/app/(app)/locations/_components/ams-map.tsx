"use client";

import { Plus } from "lucide-react";
import Link from "next/link";
import { useActionState, useEffect, useMemo, useRef, useState } from "react";
import { INITIAL_ACTION_STATE, type ActionState } from "@/components/forms/action-state";
import { FormMessage } from "@/components/forms/form-message";
import { Input } from "@/components/forms/field";
import { Sheet } from "@/components/ui/sheet";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { SlotPicture } from "@/components/printer-sync/slot-picture";
import { Swatch } from "@/components/swatch";
import { formatGrams } from "@/lib/format";
import { foldText } from "@/lib/inventory/product-search";
import { percentRemaining } from "@/lib/inventory/weights";
import { cn } from "@/lib/utils";
import { loadSpoolIntoSlotAction, unloadSpoolAction } from "../actions";
import type { AmsSlotItem, AmsUnitItem, SlotCandidate } from "./types";

const MAX_RESULTS = 50;

type AmsMapProps = {
  units: AmsUnitItem[];
  /** Spools that can be loaded (sealed, open, or loaded in another slot). */
  candidates: SlotCandidate[];
  /** Show an "Unload" button under occupied slots (printer page). */
  allowUnload?: boolean;
};

/**
 * One printer's AMS units as rows of trays. A filled slot links to its spool; an empty slot opens a
 * sheet to pick the spool that went in. This is the manual slot assignment that works for any
 * brand (no RFID needed); Bambu sync fills the same slots automatically in a later phase.
 */
export function AmsMap({ units, candidates, allowUnload }: AmsMapProps) {
  const [slot, setSlot] = useState<AmsSlotItem | null>(null);
  const [query, setQuery] = useState("");
  const { toast } = useToast();
  const [loadState, loadAction, loadPending] = useActionState(async (prev: ActionState, formData: FormData) => {
    const result = await loadSpoolIntoSlotAction(prev, formData);
    if (result.ok) {
      setSlot(null);
      if (result.message) toast(result.message, { tone: "success" });
    }
    return result;
  }, INITIAL_ACTION_STATE);

  const results = useMemo(() => {
    if (!slot) return [];
    const tokens = foldText(query).split(/\s+/).filter(Boolean);
    return candidates.filter((c) => c.locationId !== slot.locationId && tokens.every((t) => c.searchText.includes(t)));
  }, [candidates, query, slot]);

  function openSlot(s: AmsSlotItem) {
    setQuery("");
    setSlot(s);
  }

  if (units.length === 0) {
    return <p className="muted text-sm">No AMS units or spool holders yet.</p>;
  }

  return (
    <>
      <div className="flex flex-col gap-4">
        {units.map((unit) => (
          <section key={unit.id} aria-label={unit.displayName}>
            <div className="mb-2 flex items-baseline justify-between gap-3">
              <h3 className="text-sm font-semibold text-fg">{unit.displayName}</h3>
              <span className="muted text-xs">{unit.kindLabel}</span>
            </div>
            <ul className={cn("grid gap-2", unit.trayCount > 1 ? "grid-cols-2 md:grid-cols-4" : "grid-cols-1 sm:max-w-[50%] md:max-w-[25%]")}>
              {unit.slots.map((s) => (
                <li key={s.locationId} className="flex min-w-0 flex-col gap-1">
                  {s.spool ? <FilledSlot slot={s} /> : <EmptySlot slot={s} onOpen={() => openSlot(s)} />}
                  {allowUnload && s.spool ? <UnloadButton spoolId={s.spool.id} code={s.spool.code} /> : null}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>

      <Sheet
        open={slot !== null}
        onOpenChange={(open) => {
          if (!open) setSlot(null);
        }}
        title={slot ? `Load ${slot.name}` : "Load slot"}
        description="Pick the spool you put in this slot. Sealed and open spools are marked loaded."
      >
        {slot ? (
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
            {loadState.ok ? null : <FormMessage state={loadState} />}
            {candidates.length === 0 ? (
              <p className="muted py-4 text-sm">
                No sealed or open spools to load.{" "}
                <Link href="/inventory/new" className="link">
                  Add spools
                </Link>
              </p>
            ) : results.length === 0 ? (
              <p className="muted py-4 text-sm">No spools match &ldquo;{query}&rdquo;.</p>
            ) : (
              <form action={loadAction}>
                <input type="hidden" name="locationId" value={slot.locationId} />
                <ul className="flex flex-col divide-y divide-line">
                  {results.slice(0, MAX_RESULTS).map((c) => (
                    <li key={c.id}>
                      <button
                        type="submit"
                        name="spoolId"
                        value={c.id}
                        disabled={loadPending}
                        className="flex min-h-14 w-full items-center gap-3 rounded-md px-1 py-2.5 text-left transition-colors duration-150 ease-out hover:bg-hover active:bg-press disabled:opacity-60"
                      >
                        <Swatch name={c.colorName} hex={c.swatchHex} size="md" className="w-36 shrink-0 sm:w-44" />
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className="truncate text-sm text-fg">{c.productLabel}</span>
                          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-muted">
                            <span className="mono">{c.code}</span>
                            <span className="tabular">
                              {formatGrams(c.remainingG)} · {percentRemaining(c.remainingG, c.initialNetG)}%
                            </span>
                            {c.inSlot && c.locationLabel ? <span className="truncate">In {c.locationLabel}</span> : null}
                          </span>
                        </span>
                        <StatusPill status={c.status} className="shrink-0" />
                      </button>
                    </li>
                  ))}
                </ul>
                {results.length > MAX_RESULTS ? (
                  <p className="muted pt-2 text-xs">
                    Showing {MAX_RESULTS} of {results.length}. Keep typing to narrow it down.
                  </p>
                ) : null}
              </form>
            )}
          </div>
        ) : null}
      </Sheet>
    </>
  );
}

function FilledSlot({ slot }: { slot: AmsSlotItem }) {
  const s = slot.spool!;
  return (
    <Link
      href={`/inventory/${s.code}`}
      className="surface-raised flex min-h-[6.5rem] min-w-0 flex-col gap-2 p-3 transition-colors duration-150 ease-out hover:bg-hover active:bg-press"
      aria-label={`${slot.shortName}: ${s.colorName}, ${s.code}. Open spool`}
    >
      <span className="muted flex items-center justify-between gap-2 text-xs">
        <span className="truncate">{slot.shortName}</span>
        {slot.extraCount > 0 ? <span className="text-warning">+{slot.extraCount} more</span> : null}
      </span>
      <span className="flex min-w-0 items-center gap-2.5">
        <SlotPicture picture={slot.picture} drawing={slot.drawing} size="sm" className="md:size-[4.5rem] md:rounded-[0.625rem]" />
        <span className="flex min-w-0 flex-col gap-0.5 text-xs text-fg-muted">
          <span className="mono truncate">{s.code}</span>
          <span className="tabular">{formatGrams(s.remainingG)}</span>
        </span>
      </span>
      <Swatch name={s.colorName} hex={s.swatchHex} size="md" />
    </Link>
  );
}

function EmptySlot({ slot, onOpen }: { slot: AmsSlotItem; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex min-h-[6.5rem] min-w-0 flex-col justify-between gap-2 rounded-[var(--radius-control)] border border-dashed border-line-strong p-3 text-left transition-colors duration-150 ease-out hover:bg-hover active:bg-press"
      aria-label={`${slot.name}: empty. Load a spool`}
    >
      <span className="muted truncate text-xs">{slot.shortName}</span>
      <span className="text-sm text-fg-2">Empty slot</span>
      <span className="flex items-center gap-1 text-xs font-medium text-hotend-text">
        <Plus className="size-3.5" aria-hidden="true" />
        Load a spool
      </span>
    </button>
  );
}

function UnloadButton({ spoolId, code }: { spoolId: number; code: string }) {
  const [state, action, pending] = useActionState(unloadSpoolAction, INITIAL_ACTION_STATE);
  const { toast } = useToast();
  const seen = useRef<ActionState>(INITIAL_ACTION_STATE);
  useEffect(() => {
    if (state === seen.current) return;
    seen.current = state;
    if (state.ok && state.message) toast(state.message, { tone: "success" });
  }, [state, toast]);
  return (
    <form action={action}>
      <input type="hidden" name="spoolId" value={spoolId} />
      <button
        type="submit"
        disabled={pending}
        className="btn btn-ghost min-h-11 w-full px-2 text-[0.8125rem] lg:min-h-8"
        aria-label={`Unload ${code}`}
      >
        {pending ? "Unloading…" : "Unload"}
      </button>
      {!state.ok && state.message ? <FormMessage state={state} /> : null}
    </form>
  );
}
