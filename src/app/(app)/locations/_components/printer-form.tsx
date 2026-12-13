"use client";

import Link from "next/link";
import { useActionState, useEffect, useId, useRef } from "react";
import { fieldError, fieldValue, INITIAL_ACTION_STATE, type ActionState } from "@/components/forms/action-state";
import { Field, Input, Select, Textarea } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { buttonVariants } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";

type PrinterFormProps = {
  action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  /** Present when editing. */
  printer?: { id: number; name: string; model: string; serial: string | null; notes: string | null };
  /** Suggested model names (free text is allowed). */
  models: readonly string[];
  /** AMS kinds offered when creating: value + label. */
  amsKinds?: readonly { value: string; label: string }[];
  submitLabel: string;
};

/** Add / edit a printer. Creating can add its first AMS unit and external holder in one go. */
export function PrinterForm({ action, printer, models, amsKinds, submitLabel }: PrinterFormProps) {
  const [state, formAction] = useActionState(action, INITIAL_ACTION_STATE);
  const listId = `${useId().replace(/[^a-zA-Z0-9_-]/g, "")}-models`;
  const creating = !printer;
  const { toast } = useToast();
  const seen = useRef<ActionState>(INITIAL_ACTION_STATE);

  useEffect(() => {
    if (state === seen.current) return;
    seen.current = state;
    if (state.ok && state.message) toast(state.message, { tone: "success" });
  }, [state, toast]);

  return (
    <form action={formAction} className="flex flex-col gap-5" noValidate>
      {printer ? <input type="hidden" name="id" value={printer.id} /> : null}
      {state.ok ? null : <FormMessage state={state} />}

      <Field label="Name" required error={fieldError(state, "name")} hint="What you call it, e.g. “P1S” or “Garage printer”.">
        <Input
          name="name"
          required
          maxLength={80}
          autoComplete="off"
          defaultValue={fieldValue(state, "name") ?? printer?.name ?? ""}
          autoFocus={creating}
        />
      </Field>

      <Field label="Model" required={!creating} error={fieldError(state, "model")} hint="Pick a suggestion or type any model.">
        <Input
          name="model"
          list={listId}
          maxLength={60}
          autoComplete="off"
          placeholder="P1S"
          defaultValue={fieldValue(state, "model") ?? printer?.model ?? ""}
        />
      </Field>
      <datalist id={listId}>
        {models.map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>

      <Field label="Serial number" optional error={fieldError(state, "serial")} hint="Used to match the printer when sync arrives.">
        <Input
          name="serial"
          maxLength={64}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          className="mono"
          defaultValue={fieldValue(state, "serial") ?? printer?.serial ?? ""}
        />
      </Field>

      {creating && amsKinds ? (
        <>
          <Field label="AMS" optional error={fieldError(state, "kind")} hint="You can add more units later.">
            <Select name="amsKind" defaultValue={fieldValue(state, "amsKind") ?? ""}>
              <option value="">No AMS</option>
              {amsKinds.map((k) => (
                <option key={k.value} value={k.value}>
                  {k.label}
                </option>
              ))}
            </Select>
          </Field>
          <label className="flex min-h-11 items-center gap-3 text-base text-fg lg:text-sm">
            <input
              type="checkbox"
              name="external"
              defaultChecked={state.values ? state.values.external === "on" : true}
              className="size-5 shrink-0 accent-[var(--hotend)]"
            />
            <span>
              Add the external spool holder
              <span className="muted block text-sm">The spool on the back of the printer, outside the AMS.</span>
            </span>
          </label>
        </>
      ) : null}

      <Field label="Notes" optional error={fieldError(state, "notes")}>
        <Textarea name="notes" maxLength={2000} defaultValue={fieldValue(state, "notes") ?? printer?.notes ?? ""} />
      </Field>

      <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
        {creating ? (
          <Link href="/locations" className={buttonVariants({ variant: "secondary" })}>
            Cancel
          </Link>
        ) : null}
        <SubmitButton className="sm:min-w-36">{submitLabel}</SubmitButton>
      </div>
    </form>
  );
}
