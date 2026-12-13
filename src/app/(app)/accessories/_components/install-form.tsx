"use client";

import Link from "next/link";
import { useActionState } from "react";
import { fieldError, INITIAL_ACTION_STATE, type ActionState } from "@/components/forms/action-state";
import { Field, Select } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { buttonVariants } from "@/components/ui/button";
import { installAccessoryAction } from "../actions";

export type InstallChoice = { id: number; title: string; label: string | null; where: string; hours: string };

type Props = {
  printerId: number;
  printerName: string;
  choices: InstallChoice[];
  /** The item of this kind on the printer now (goes back to stock). */
  current: { title: string } | null;
  locations: { id: number; label: string }[];
  returnTo: string;
  kindWord: string;
};

/** Pick which hotend / plate is on a printer now; the one it replaces goes back to stock. */
export function InstallForm({ printerId, printerName, choices, current, locations, returnTo, kindWord }: Props) {
  const [state, formAction] = useActionState<ActionState, FormData>(installAccessoryAction, INITIAL_ACTION_STATE);
  return (
    <form action={formAction} className="flex flex-col gap-5">
      <input type="hidden" name="printerId" value={printerId} />
      <input type="hidden" name="returnTo" value={returnTo} />
      <FormMessage state={state} />
      <fieldset className="min-w-0">
        <legend className="label">Which {kindWord} is on {printerName} now?</legend>
        <ul className="mt-2 flex flex-col gap-2">
          {choices.map((c, i) => (
            <li key={c.id}>
              <label className="surface-raised flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2.5">
                <input type="radio" name="accessoryId" value={c.id} defaultChecked={i === 0} className="size-4 shrink-0" />
                <span className="min-w-0 flex-1 text-sm">
                  <span className="text-fg">
                    {c.title}
                    {c.label ? <span className="text-fg-muted"> · {c.label}</span> : null}
                  </span>
                  <span className="block text-xs text-fg-muted">{c.where}</span>
                </span>
                <span className="shrink-0 text-xs text-fg-muted tabular">{c.hours}</span>
              </label>
            </li>
          ))}
        </ul>
        {fieldError(state, "accessoryId") ? <p className="field-error">{fieldError(state, "accessoryId")}</p> : null}
      </fieldset>
      {current ? (
        <Field label={`Put the ${current.title} in`} optional hint="It goes back to stock, nothing is archived." error={fieldError(state, "previousLocationId")}>
          <Select name="previousLocationId" defaultValue="">
            <option value="">No place set</option>
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
      <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
        <Link href={returnTo} className={buttonVariants({ variant: "secondary" })}>
          Cancel
        </Link>
        <SubmitButton className="sm:min-w-36" pendingLabel="Installing…">
          Install on {printerName}
        </SubmitButton>
      </div>
    </form>
  );
}
