"use client";

import { Link2 } from "lucide-react";
import { useActionState, useId, useMemo, useState } from "react";
import { INITIAL_ACTION_STATE, type ActionState } from "@/components/forms/action-state";
import { Input } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { Swatch } from "@/components/swatch";
import type { SpoolStatus } from "@/db/schema/inventory";
import { formatMoney } from "@/lib/format";
import { foldText } from "@/lib/inventory/product-search";
import { attachSpoolsAction } from "../actions";

const MAX_RESULTS = 100;

export type AttachCandidate = {
  id: number;
  code: string;
  status: SpoolStatus;
  colorName: string;
  swatchHex: string | readonly string[] | null;
  productLabel: string;
  pricePaidCents: number | null;
  /** Folded text for search. */
  searchText: string;
};

/**
 * "Attach existing spools": a sheet listing spools that aren't on any purchase yet, filterable,
 * with checkboxes. For spools entered before their order was recorded.
 */
export function AttachSpoolsSheet({
  purchaseId,
  candidates,
  currency,
}: {
  purchaseId: number;
  candidates: AttachCandidate[];
  currency: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const { toast } = useToast();
  const [state, formAction, pending] = useActionState(async (prev: ActionState, formData: FormData) => {
    const result = await attachSpoolsAction(prev, formData);
    if (result.ok) {
      setOpen(false);
      setSelected(new Set());
      if (result.message) toast(result.message, { tone: "success" });
    }
    return result;
  }, INITIAL_ACTION_STATE);
  const formId = `${useId().replace(/[^a-zA-Z0-9_-]/g, "")}-attach`;

  const results = useMemo(() => {
    const tokens = foldText(query).split(/\s+/).filter(Boolean);
    return candidates.filter((c) => tokens.every((t) => c.searchText.includes(t)));
  }, [candidates, query]);

  function toggle(id: number) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const count = selected.size;

  return (
    <>
      <Button
        onClick={() => {
          setQuery("");
          setOpen(true);
        }}
        disabled={candidates.length === 0}
        title={candidates.length === 0 ? "Every spool is already on a purchase" : undefined}
      >
        <Link2 className="size-4" aria-hidden="true" />
        Attach existing spools
      </Button>
      <Sheet
        open={open}
        onOpenChange={setOpen}
        title="Attach existing spools"
        description="Spools that aren't on any purchase yet."
        footer={
          <div className="flex w-full flex-col-reverse gap-3 sm:flex-row sm:justify-end">
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <button
              type="submit"
              form={formId}
              className="btn btn-primary sm:min-w-40"
              disabled={count === 0 || pending}
              aria-disabled={count === 0 || pending || undefined}
            >
              {pending ? "Adding…" : count === 0 ? "Pick spools" : `Add ${count === 1 ? "1 spool" : `${count} spools`}`}
            </button>
          </div>
        }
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
          {state.ok ? null : <FormMessage state={state} />}
          <form id={formId} action={formAction}>
            <input type="hidden" name="purchaseId" value={purchaseId} />
            {/* Selected spools stay in the submission even when a search hides them. */}
            {[...selected]
              .filter((id) => !results.slice(0, MAX_RESULTS).some((c) => c.id === id))
              .map((id) => (
                <input key={id} type="hidden" name="spoolIds" value={id} />
              ))}
            {results.length === 0 ? (
              <p className="muted py-4 text-sm">No spools match &ldquo;{query}&rdquo;.</p>
            ) : (
              <ul className="flex flex-col divide-y divide-line">
                {results.slice(0, MAX_RESULTS).map((c) => (
                  <li key={c.id}>
                    <label className="flex min-h-14 cursor-pointer items-center gap-3 rounded-md px-1 py-2.5 hover:bg-hover">
                      <input
                        type="checkbox"
                        name="spoolIds"
                        value={c.id}
                        checked={selected.has(c.id)}
                        onChange={() => toggle(c.id)}
                        className="size-5 shrink-0 accent-[var(--hotend)]"
                      />
                      <Swatch name={c.colorName} hex={c.swatchHex} size="md" className="w-32 shrink-0 sm:w-44" />
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="truncate text-sm text-fg">{c.productLabel}</span>
                        <span className="flex flex-wrap items-center gap-x-2 text-xs text-fg-muted">
                          <span className="mono">{c.code}</span>
                          {c.pricePaidCents !== null ? (
                            <span className="tabular">{formatMoney(c.pricePaidCents, currency)}</span>
                          ) : null}
                        </span>
                      </span>
                      <StatusPill status={c.status} className="hidden shrink-0 sm:inline-flex" />
                    </label>
                  </li>
                ))}
              </ul>
            )}
            {results.length > MAX_RESULTS ? (
              <p className="muted pt-2 text-xs">
                Showing {MAX_RESULTS} of {results.length}. Keep typing to narrow it down.
              </p>
            ) : null}
          </form>
        </div>
      </Sheet>
    </>
  );
}
