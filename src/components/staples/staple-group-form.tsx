"use client";

import { useActionState, useEffect, useRef } from "react";
import { fieldError, fieldValue, INITIAL_ACTION_STATE, type ActionState } from "@/components/forms/action-state";
import { Field, NumberInput, Select } from "@/components/forms/field";
import { SubmitButton } from "@/components/forms/submit-button";
import { useToast } from "@/components/ui/toast";
import { createStapleGroupAction, removeStapleGroupAction, updateStapleGroupAction } from "@/app/(app)/staples/actions";

export interface StapleGroupChoiceOption {
  value: string;
  label: string;
}

type Mode =
  /** From a product page: the product's own type + color. */
  | { kind: "product"; productId: number }
  /** From the new-rule screen: pick a type + color in use. */
  | { kind: "choice"; options: readonly StapleGroupChoiceOption[]; selected?: string }
  /** An existing rule; `removeNext` "home" leaves its own page after Remove. */
  | { kind: "edit"; groupId: number; removeNext?: "home" };

type Props = {
  mode: Mode;
  /** Current limits (edit) or the defaults (keep 1 sealed, no grams limit). */
  minSealed?: number;
  minGrams?: number | null;
  minDays?: number | null;
  /** Prefix for test ids ("staple-group"). */
  testId?: string;
};

function useToastOnChange(state: ActionState) {
  const { toast } = useToast();
  const shown = useRef<ActionState>(INITIAL_ACTION_STATE);
  useEffect(() => {
    if (state === shown.current) return;
    shown.current = state;
    if (state.message) toast(state.message, { tone: state.ok ? "success" : "error" });
  }, [state, toast]);
}

/**
 * Editor for an any-brand staple (staple group): the same three limits as a product staple, "Keep
 * at least N sealed" (0 = off), "Remind me under N g" (blank = off) and "Days left under N days"
 * at the group's recent pace (blank = off), at least one on.
 */
export function StapleGroupForm({ mode, minSealed = 1, minGrams = null, minDays = null, testId = "staple-group" }: Props) {
  const [state, formAction] = useActionState(mode.kind === "edit" ? updateStapleGroupAction : createStapleGroupAction, INITIAL_ACTION_STATE);
  const [removeState, removeAction] = useActionState(removeStapleGroupAction, INITIAL_ACTION_STATE);
  useToastOnChange(state);
  useToastOnChange(removeState);

  const sealedValue = fieldValue(state, "minSealed") ?? String(minSealed);
  const gramsValue = fieldValue(state, "minGrams") ?? (minGrams === null ? "" : String(minGrams));
  const daysValue = fieldValue(state, "minDays") ?? (minDays === null ? "" : String(minDays));

  return (
    <div className="flex flex-col gap-3">
      <form action={formAction} className="flex flex-col gap-3" data-testid={`${testId}-form`}>
        {mode.kind === "product" ? <input type="hidden" name="productId" value={mode.productId} /> : null}
        {mode.kind === "edit" ? <input type="hidden" name="groupId" value={mode.groupId} /> : null}
        {mode.kind === "choice" ? (
          <>
            <input type="hidden" name="next" value="group" />
            <Field label="Filament type and color" error={fieldError(state, "choice")} hint="Types and colors of the products in your catalog.">
              <Select name="choice" defaultValue={fieldValue(state, "choice") ?? mode.selected ?? ""} required>
                <option value="" disabled>
                  Pick one…
                </option>
                {mode.options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
            </Field>
          </>
        ) : null}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Keep at least" hint="0 = off" error={fieldError(state, "minSealed")}>
            <NumberInput key={`s${sealedValue}`} name="minSealed" inputMode="numeric" unit="sealed" defaultValue={sealedValue} />
          </Field>
          <Field label="Remind me under" hint="Blank = off" error={fieldError(state, "minGrams")}>
            <NumberInput key={`g${gramsValue}`} name="minGrams" inputMode="decimal" unit="g" placeholder="500" defaultValue={gramsValue} />
          </Field>
          <Field label="Days left under" hint="Blank = off" error={fieldError(state, "minDays")}>
            <NumberInput key={`d${daysValue}`} name="minDays" inputMode="numeric" unit="days" placeholder="14" defaultValue={daysValue} />
          </Field>
        </div>
        <p className="field-hint -mt-1">
          Days left use how fast every matching brand was used in the last 60 days; until there are 2 weeks and 50 g of
          use, that limit waits.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton variant={mode.kind === "choice" ? "primary" : "secondary"} size={mode.kind === "edit" ? "sm" : "block"}>
            {mode.kind === "edit" ? "Save" : "Keep any brand stocked"}
          </SubmitButton>
        </div>
        {!state.ok && state.message && !state.fieldErrors ? (
          <p role="alert" className="field-error">
            {state.message}
          </p>
        ) : null}
      </form>
      {mode.kind === "edit" ? (
        <form action={removeAction} data-testid={`${testId}-remove`}>
          <input type="hidden" name="groupId" value={mode.groupId} />
          {mode.removeNext ? <input type="hidden" name="next" value={mode.removeNext} /> : null}
          <SubmitButton variant="ghost" size="sm" pendingLabel="Removing…">
            Remove any-brand rule
          </SubmitButton>
        </form>
      ) : null}
    </div>
  );
}
