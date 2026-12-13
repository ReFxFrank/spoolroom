"use client";

import Link from "next/link";
import { useActionState } from "react";
import { INITIAL_ACTION_STATE, type ActionState } from "@/components/forms/action-state";
import { Field, Input, NumberInput, Textarea } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { buttonVariants } from "@/components/ui/button";
import { saveBrandAction } from "../actions";

type FormState = ActionState & { seq?: number };

type BrandFormProps = {
  mode: "create" | "edit";
  brandId?: number;
  initialValues: { name: string; website: string; defaultEmptySpoolWeightG: string; notes: string };
  cancelHref: string;
};

/** Add / edit brand: name, website, default empty spool weight, notes. */
export function BrandForm({ mode, brandId, initialValues, cancelHref }: BrandFormProps) {
  const [state, formAction] = useActionState<FormState, FormData>(async (prev, formData) => {
    const result = await saveBrandAction(prev, formData);
    return { ...result, seq: (prev.seq ?? 0) + 1 };
  }, INITIAL_ACTION_STATE);
  const values: Record<string, string> = state.values ?? initialValues;
  const errors = state.fieldErrors ?? {};

  return (
    <form action={formAction} noValidate className="flex flex-col gap-5">
      {brandId ? <input type="hidden" name="id" value={brandId} /> : null}
      <section key={state.seq ?? 0} className="surface flex flex-col gap-5 p-4 lg:p-5" aria-label="Brand">
        <Field label="Name" required error={errors.name}>
          <Input name="name" defaultValue={values.name} autoComplete="off" maxLength={120} autoFocus={mode === "create"} />
        </Field>

        <Field
          label="Empty spool weight"
          optional
          error={errors.defaultEmptySpoolWeightG}
          hint="What an empty spool from this brand weighs. With it, putting a spool on a scale tells you how much filament is left. Products can override it."
        >
          <NumberInput
            name="defaultEmptySpoolWeightG"
            unit="g"
            defaultValue={values.defaultEmptySpoolWeightG}
            className="max-w-[12rem]"
          />
        </Field>

        <Field label="Website" optional error={errors.website}>
          <Input
            name="website"
            type="url"
            inputMode="url"
            defaultValue={values.website}
            placeholder="https://"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
          />
        </Field>

        <Field label="Notes" optional error={errors.notes}>
          <Textarea name="notes" defaultValue={values.notes} rows={3} />
        </Field>
      </section>

      <FormMessage state={state} />

      <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
        <Link href={cancelHref} className={buttonVariants({ variant: "secondary" })}>
          Cancel
        </Link>
        <SubmitButton size="block" className="sm:w-auto" pendingLabel={mode === "create" ? "Adding…" : "Saving…"}>
          {mode === "create" ? "Add brand" : "Save changes"}
        </SubmitButton>
      </div>
    </form>
  );
}
