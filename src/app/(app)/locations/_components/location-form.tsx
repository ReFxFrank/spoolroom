"use client";

import Link from "next/link";
import { useActionState } from "react";
import { fieldError, fieldValue, INITIAL_ACTION_STATE, type ActionState } from "@/components/forms/action-state";
import { Field, Input, Select, Textarea } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { SegmentedControl } from "@/components/ui/segmented";
import { buttonVariants } from "@/components/ui/button";
import { LOCATION_TYPE_OPTIONS } from "./location-types";

type LocationFormProps = {
  action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  /** Present when editing. */
  location?: { id: number; name: string; type: string; parentId: number | null; notes: string | null };
  /** Locations this one may sit inside (already without itself and its children). */
  parentOptions: { id: number; label: string }[];
  defaultParentId?: number | null;
  submitLabel: string;
};

/** Add / edit a shelf, dry box, spool holder or other place. AMS slots come from their printer. */
export function LocationForm({ action, location, parentOptions, defaultParentId, submitLabel }: LocationFormProps) {
  const [state, formAction] = useActionState(action, INITIAL_ACTION_STATE);
  const parent = fieldValue(state, "parentId") ?? String(location?.parentId ?? defaultParentId ?? "");
  const type = fieldValue(state, "type") ?? location?.type ?? "shelf";

  return (
    <form action={formAction} className="flex flex-col gap-5" noValidate>
      {location ? <input type="hidden" name="id" value={location.id} /> : null}
      <FormMessage state={state} />

      <Field label="Name" required error={fieldError(state, "name")}>
        <Input
          name="name"
          required
          maxLength={120}
          autoComplete="off"
          placeholder="Dry box 2"
          defaultValue={fieldValue(state, "name") ?? location?.name ?? ""}
          autoFocus={!location}
        />
      </Field>

      <Field label="Type" error={fieldError(state, "type")}>
        {/* key: re-mount with the echoed value after a failed submit. */}
        <SegmentedControl key={type} name="type" defaultValue={type} options={LOCATION_TYPE_OPTIONS} />
      </Field>

      <Field
        label="Inside"
        optional
        hint="For example a dry box on a shelf. Leave empty for a top-level place."
        error={fieldError(state, "parentId")}
      >
        <Select name="parentId" defaultValue={parent} key={parent}>
          <option value="">Nothing (top level)</option>
          {parentOptions.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </Select>
      </Field>

      <Field label="Notes" optional error={fieldError(state, "notes")}>
        <Textarea name="notes" maxLength={2000} defaultValue={fieldValue(state, "notes") ?? location?.notes ?? ""} />
      </Field>

      <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
        <Link href="/locations" className={buttonVariants({ variant: "secondary" })}>
          Cancel
        </Link>
        <SubmitButton className="sm:min-w-36">{submitLabel}</SubmitButton>
      </div>
    </form>
  );
}
