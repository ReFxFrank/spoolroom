"use client";

import { useActionState, useEffect, useRef } from "react";
import { fieldError, INITIAL_ACTION_STATE, type ActionState } from "@/components/forms/action-state";
import { NumberInput } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { useToast } from "@/components/ui/toast";
import { setStockRuleAction } from "../actions";

type Props = {
  kind: string;
  nozzleDiameterMm: string;
  nozzleMaterial: string;
  plateType: string;
  minInStock: number | null;
};

/** "Alert below N in stock" for one spec (0 or blank turns it off). */
export function StockRuleForm({ kind, nozzleDiameterMm, nozzleMaterial, plateType, minInStock }: Props) {
  const [state, formAction] = useActionState<ActionState, FormData>(setStockRuleAction, INITIAL_ACTION_STATE);
  const { toast } = useToast();
  const shown = useRef<ActionState>(INITIAL_ACTION_STATE);
  useEffect(() => {
    if (state === shown.current) return;
    shown.current = state;
    if (state.ok && state.message) toast(state.message, { tone: "success" });
  }, [state, toast]);
  const id = `min-${kind}-${nozzleDiameterMm}-${nozzleMaterial}-${plateType}`.replace(/[^a-z0-9-]/gi, "_");

  return (
    <form action={formAction} className="mt-3 flex flex-col gap-2 border-t border-line pt-3">
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="nozzleDiameterMm" value={nozzleDiameterMm} />
      <input type="hidden" name="nozzleMaterial" value={nozzleMaterial} />
      <input type="hidden" name="plateType" value={plateType} />
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={id} className="text-sm text-fg-2">
          Reorder alert below
        </label>
        <NumberInput
          id={id}
          name="minInStock"
          inputMode="numeric"
          defaultValue={minInStock ?? ""}
          placeholder="off"
          className="w-20"
          aria-invalid={fieldError(state, "minInStock") ? true : undefined}
        />
        <span className="text-sm text-fg-2">in stock</span>
        <SubmitButton variant="secondary" size="sm" pendingLabel="Saving…">
          Save
        </SubmitButton>
      </div>
      {!state.ok ? <FormMessage state={state} /> : null}
    </form>
  );
}
