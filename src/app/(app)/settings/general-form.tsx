"use client";

import { useActionState } from "react";
import { fieldError, fieldValue, INITIAL_ACTION_STATE } from "@/components/forms/action-state";
import { Field, Input, Select } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { saveGeneralSettings } from "./actions";
import { currencyOptions } from "./settings-logic";

/** Currency for prices and the vendor pre-filled when adding a purchase. */
export function GeneralForm({ currency, defaultVendor }: { currency: string; defaultVendor: string }) {
  const [state, formAction] = useActionState(saveGeneralSettings, INITIAL_ACTION_STATE);
  const currentCurrency = fieldValue(state, "currency") ?? currency;
  return (
    <form action={formAction} className="flex flex-col gap-4">
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Currency" hint="Used for prices and totals." error={fieldError(state, "currency")}>
          <Select name="currency" defaultValue={currentCurrency} key={currentCurrency}>
            {currencyOptions(currentCurrency).map((c) => (
              <option key={c.code} value={c.code}>
                {c.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label="Default vendor"
          optional
          hint="Pre-filled when you add a purchase."
          error={fieldError(state, "default_vendor")}
        >
          <Input
            name="default_vendor"
            defaultValue={fieldValue(state, "default_vendor") ?? defaultVendor}
            maxLength={120}
            autoComplete="off"
            placeholder="e.g. Bambu Lab store"
          />
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton variant="secondary" pendingLabel="Saving…">
          Save
        </SubmitButton>
        <FormMessage state={state} />
      </div>
    </form>
  );
}
