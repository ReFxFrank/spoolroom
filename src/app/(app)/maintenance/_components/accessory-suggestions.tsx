"use client";

import { useActionState, useEffect, useRef } from "react";
import { INITIAL_ACTION_STATE, type ActionState } from "@/components/forms/action-state";
import { NumberInput } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { accessorySuggestionAction } from "../actions";

export interface SuggestionItem {
  key: string;
  title: string;
  intervalHours: number;
  notes: string;
  sourceUrl: string | null;
  sourceLabel: string | null;
}

/**
 * SPOOLROOM's suggested jobs for one hotend or plate. Each is offered, never added by itself:
 * "Add" (with the hours changed if wanted) or "Dismiss" (not offered again for this item).
 */
export function AccessorySuggestions({ accessoryId, itemName, items, disclaimer }: { accessoryId: number; itemName: string; items: SuggestionItem[]; disclaimer: string }) {
  if (items.length === 0) return null;
  return (
    <div className="mt-3 flex flex-col gap-3 border-t border-line pt-3" data-testid={`suggestions-${accessoryId}`}>
      <p className="text-sm font-medium text-fg">SPOOLROOM suggests for {itemName}</p>
      <ul className="flex flex-col gap-3">
        {items.map((s) => (
          <li key={s.key}>
            <SuggestionRow accessoryId={accessoryId} item={s} />
          </li>
        ))}
      </ul>
      <p className="muted text-xs">{disclaimer}</p>
    </div>
  );
}

function SuggestionRow({ accessoryId, item }: { accessoryId: number; item: SuggestionItem }) {
  const [state, formAction] = useActionState<ActionState, FormData>(accessorySuggestionAction, INITIAL_ACTION_STATE);
  const { toast } = useToast();
  const shown = useRef<ActionState>(INITIAL_ACTION_STATE);
  useEffect(() => {
    if (state === shown.current) return;
    shown.current = state;
    if (state.ok && state.message) toast(state.message, { tone: "success" });
  }, [state, toast]);
  const id = `sg-${accessoryId}-${item.key.replace(/[^a-z_]/g, "-")}`;
  return (
    <form action={formAction} className="flex flex-col gap-2" data-testid={`suggestion-${item.key}`}>
      <input type="hidden" name="accessoryId" value={accessoryId} />
      <input type="hidden" name="key" value={item.key} />
      <div>
        <p className="text-sm text-fg">{item.title}</p>
        <p className="text-xs text-fg-muted">
          {item.notes}
          {item.sourceUrl ? (
            <>
              {" "}
              <a href={item.sourceUrl} className="link" target="_blank" rel="noopener noreferrer">
                {item.sourceLabel ?? "Source"}
              </a>
            </>
          ) : null}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={id} className="text-sm text-fg-2">
          Every
        </label>
        <NumberInput id={id} name="intervalHours" unit="h" defaultValue={String(item.intervalHours)} className="w-28" aria-label={`Print hours between "${item.title}" jobs`} />
        <Button type="submit" name="intent" value="accept" variant="secondary" size="sm">
          Add
        </Button>
        <Button type="submit" name="intent" value="dismiss" variant="ghost" size="sm" formNoValidate>
          Dismiss
        </Button>
      </div>
      {!state.ok ? <FormMessage state={state} /> : null}
    </form>
  );
}
