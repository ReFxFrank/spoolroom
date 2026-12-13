"use client";

import { useActionState, useEffect, useRef } from "react";
import { fieldError, INITIAL_ACTION_STATE, type ActionState } from "@/components/forms/action-state";
import { Field, Input, Select } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { useToast } from "@/components/ui/toast";
import { addAmsUnitAction } from "../actions";

type AddUnitFormProps = {
  printerId: number;
  kinds: readonly { value: string; label: string; trays: number }[];
};

/** Adds an AMS unit (or the external holder) to a printer; its slots are created with it. */
export function AddUnitForm({ printerId, kinds }: AddUnitFormProps) {
  const [state, formAction] = useActionState(addAmsUnitAction, INITIAL_ACTION_STATE);
  const formRef = useRef<HTMLFormElement>(null);
  const { toast } = useToast();
  const seen = useRef<ActionState>(INITIAL_ACTION_STATE);

  useEffect(() => {
    if (state === seen.current) return;
    seen.current = state;
    if (state.ok) {
      formRef.current?.reset();
      if (state.message) toast(state.message, { tone: "success" });
    }
  }, [state, toast]);

  return (
    <form ref={formRef} action={formAction} className="flex flex-col gap-4" noValidate>
      <input type="hidden" name="printerId" value={printerId} />
      {state.ok ? null : <FormMessage state={state} />}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Type" required error={fieldError(state, "kind")}>
          <Select name="kind" defaultValue="ams" required>
            {kinds.map((k) => (
              <option key={k.value} value={k.value}>
                {k.label} ({k.trays === 1 ? "1 slot" : `${k.trays} slots`})
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Name" optional error={fieldError(state, "name")} hint="Leave empty for “AMS 1”, “AMS 2”…">
          <Input name="name" maxLength={60} autoComplete="off" />
        </Field>
      </div>
      <div className="flex sm:justify-end">
        <SubmitButton variant="secondary" pendingLabel="Adding…" className="w-full sm:w-auto">
          Add unit
        </SubmitButton>
      </div>
    </form>
  );
}
