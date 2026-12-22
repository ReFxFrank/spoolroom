"use client";

import Link from "next/link";
import { useActionState } from "react";
import { fieldError, fieldValue, INITIAL_ACTION_STATE, type ActionState } from "@/components/forms/action-state";
import { Field, Input, NumberInput, Select, Textarea } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { buttonVariants } from "@/components/ui/button";

type Props = {
  action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  /** Editing: the job (no target picker). */
  task?: { id: number; title: string; intervalHours: number; usedHours: number; notes: string | null; targetName: string; suggested: boolean };
  /** New: "p:<id>" printers and "a:<id>" hotends / plates. */
  targets?: { value: string; label: string; group: "Printers" | "Hotends and plates" }[];
  defaultTarget?: string;
  submitLabel: string;
};

export function TaskForm({ action, task, targets, defaultTarget, submitLabel }: Props) {
  const [state, formAction] = useActionState(action, INITIAL_ACTION_STATE);
  const target = fieldValue(state, "target") ?? defaultTarget ?? targets?.[0]?.value ?? "";
  return (
    <form action={formAction} className="flex flex-col gap-5" noValidate>
      {task ? <input type="hidden" name="id" value={task.id} /> : null}
      <FormMessage state={state} />
      {task ? (
        <p className="text-sm text-fg-2">
          For {task.targetName}
          {task.suggested ? " · SPOOLROOM suggestion, not Bambu Lab's official schedule" : ""}
        </p>
      ) : (
        <Field label="For" required error={fieldError(state, "target")}>
          <Select name="target" defaultValue={target} key={target}>
            {(["Printers", "Hotends and plates"] as const).map((g) => {
              const list = (targets ?? []).filter((t) => t.group === g);
              return list.length ? (
                <optgroup key={g} label={g}>
                  {list.map((t) => (
                    <option key={t.value} value={t.value}>
                      {t.label}
                    </option>
                  ))}
                </optgroup>
              ) : null;
            })}
          </Select>
        </Field>
      )}
      <Field label="Job" required error={fieldError(state, "title")}>
        <Input name="title" required maxLength={120} autoComplete="off" placeholder="Clean the nozzle wiper" defaultValue={fieldValue(state, "title") ?? task?.title ?? ""} />
      </Field>
      <Field label="Every" required hint="In print hours." error={fieldError(state, "intervalHours")}>
        <div className="max-w-40">
          <NumberInput name="intervalHours" unit="h" defaultValue={fieldValue(state, "intervalHours") ?? (task ? String(task.intervalHours) : "")} placeholder="200" />
        </div>
      </Field>
      <Field
        label="Hours since it was last done"
        optional
        hint={task ? `Now ${Math.round(task.usedHours * 10) / 10} h. Fill in only to correct it; blank keeps counting.` : "0 or blank if you just did it."}
        error={fieldError(state, "hoursSinceDone")}
      >
        <div className="max-w-40">
          <NumberInput name="hoursSinceDone" unit="h" defaultValue={fieldValue(state, "hoursSinceDone") ?? ""} />
        </div>
      </Field>
      <Field label="Notes" optional error={fieldError(state, "notes")}>
        <Textarea name="notes" maxLength={2000} defaultValue={fieldValue(state, "notes") ?? task?.notes ?? ""} />
      </Field>
      <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
        <Link href="/maintenance" className={buttonVariants({ variant: "secondary" })}>
          Cancel
        </Link>
        <SubmitButton className="sm:min-w-36">{submitLabel}</SubmitButton>
      </div>
    </form>
  );
}
