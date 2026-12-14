"use client";

import { ArrowDown, ArrowUp, Check, ShoppingCart, X } from "lucide-react";
import Link from "next/link";
import { useActionState, useState, useTransition } from "react";
import { INITIAL_ACTION_STATE, fieldError, fieldValue, type ActionState } from "@/components/forms/action-state";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/field";
import { FormMessage } from "@/components/ui/form-message";
import { QuantityStepper } from "@/components/ui/stepper";
import { SubmitButton } from "@/components/ui/submit-button";
import { useToast } from "@/components/ui/toast";
import {
  addMissingToShoppingAction,
  addQueueModelAction,
  clearPrintedQueueAction,
  markQueuePrintedAction,
  moveQueueItemAction,
  printQueueAgainAction,
  removeQueueItemAction,
  updateQueueItemAction,
} from "./actions";

/** Runs one action in a transition and says how it went. */
function useRun() {
  const { toast } = useToast();
  const [pending, startTransition] = useTransition();
  const run = (fn: () => Promise<ActionState>, after?: (r: ActionState) => void) =>
    startTransition(async () => {
      const r = await fn();
      if (!r.ok) toast(r.message ?? "Couldn't save that", { tone: "error" });
      else if (r.message) toast(r.message);
      after?.(r);
    });
  return { pending, run };
}

const iconButton = "grid size-11 shrink-0 place-items-center rounded-md text-fg-2 hover:bg-hover hover:text-fg disabled:opacity-40 lg:size-9";

/** Printed, move up / down and remove for an item still to print. */
export function QueueItemControls({ id, name, isFirst, isLast }: { id: number; name: string; isFirst: boolean; isLast: boolean }) {
  const { pending, run } = useRun();
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Button variant="secondary" size="sm" disabled={pending} onClick={() => run(() => markQueuePrintedAction({ id }))} data-testid="queue-printed">
        <Check className="size-4" aria-hidden="true" />
        Printed<span className="sr-only">: {name}</span>
      </Button>
      <button type="button" className={iconButton} aria-label={`Move up: ${name}`} disabled={pending || isFirst} onClick={() => run(() => moveQueueItemAction({ id, direction: "up" }))} data-testid="queue-up">
        <ArrowUp className="size-4" aria-hidden="true" />
      </button>
      <button type="button" className={iconButton} aria-label={`Move down: ${name}`} disabled={pending || isLast} onClick={() => run(() => moveQueueItemAction({ id, direction: "down" }))} data-testid="queue-down">
        <ArrowDown className="size-4" aria-hidden="true" />
      </button>
      <button type="button" className={iconButton} aria-label={`Remove from the queue: ${name}`} disabled={pending} onClick={() => run(() => removeQueueItemAction({ id }))} data-testid="queue-remove">
        <X className="size-4" aria-hidden="true" />
      </button>
    </div>
  );
}

/** "Change": times left, note, automatic counting. */
export function QueueItemEdit({ id, name, left, note, autoCount }: { id: number; name: string; left: number; note: string | null; autoCount: boolean }) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [state, formAction] = useActionState(async (prev: ActionState, formData: FormData) => {
    const r = await updateQueueItemAction(prev, formData);
    if (r.ok) {
      toast(r.message ?? "Saved");
      setOpen(false);
    }
    return r;
  }, INITIAL_ACTION_STATE);
  if (!open) {
    return (
      <button type="button" className="link inline-flex min-h-11 items-center text-sm lg:min-h-0" onClick={() => setOpen(true)} data-testid="queue-edit">
        Change<span className="sr-only">: {name}</span>
      </button>
    );
  }
  return (
    <form action={formAction} className="mt-2 flex w-full flex-col gap-3 rounded-md border border-line p-3" aria-label={`Change ${name}`}>
      <input type="hidden" name="id" value={id} />
      <Field label="Times to print" error={fieldError(state, "left")}>
        <QuantityStepper name="left" defaultValue={Number(fieldValue(state, "left")) || Math.max(1, left)} min={1} max={99} />
      </Field>
      <Field label="Note" optional error={fieldError(state, "note")}>
        <Input name="note" defaultValue={fieldValue(state, "note") ?? note ?? ""} maxLength={500} autoComplete="off" />
      </Field>
      <label className="flex min-h-11 items-start gap-3 text-sm text-fg">
        <input type="checkbox" name="autoCount" defaultChecked={autoCount} className="mt-0.5 size-5 shrink-0 accent-[var(--hotend)]" />
        <span>
          Count finished prints by itself
          <span className="muted block text-xs">A print of this model that finishes on a synced printer counts as printed.</span>
        </span>
      </label>
      {!state.ok ? <FormMessage state={state} /> : null}
      <div className="flex flex-wrap gap-2">
        <SubmitButton size="sm">Save</SubmitButton>
        <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** Print again / remove for a printed item. */
export function DoneItemControls({ id, name }: { id: number; name: string }) {
  const { pending, run } = useRun();
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Button variant="ghost" size="sm" disabled={pending} onClick={() => run(() => printQueueAgainAction({ id }))} data-testid="queue-again">
        Print again<span className="sr-only">: {name}</span>
      </Button>
      <button type="button" className={iconButton} aria-label={`Remove from the queue: ${name}`} disabled={pending} onClick={() => run(() => removeQueueItemAction({ id }))}>
        <X className="size-4" aria-hidden="true" />
      </button>
    </div>
  );
}

export function ClearPrintedButton({ count }: { count: number }) {
  const { pending, run } = useRun();
  return (
    <Button variant="ghost" size="sm" disabled={pending} onClick={() => run(() => clearPrintedQueueAction())}>
      Clear printed ({count})
    </Button>
  );
}

/** "Add missing to Shopping list", then what it did (also in a status line). */
export function AddMissingButton() {
  const { pending, run } = useRun();
  const [said, setSaid] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-2">
      <Button variant="primary" disabled={pending} onClick={() => run(() => addMissingToShoppingAction(), (r) => setSaid(r.ok ? (r.message ?? null) : null))} data-testid="queue-add-missing">
        <ShoppingCart className="size-4" aria-hidden="true" />
        {pending ? "Adding…" : "Add missing to Shopping list"}
      </Button>
      <p role="status" className="text-sm text-fg" data-testid="queue-add-missing-result">
        {said ? (
          <>
            {said}{" "}
            <Link href="/shopping" className="link">
              Open the Shopping list
            </Link>
          </>
        ) : null}
      </p>
    </div>
  );
}

export interface QueueModelOption {
  key: string;
  label: string;
}

/** "Add a model": any named model printed before. */
export function AddModelForm({ models }: { models: readonly QueueModelOption[] }) {
  const { toast } = useToast();
  const [formKey, setFormKey] = useState(0);
  const [state, formAction] = useActionState(async (prev: ActionState, formData: FormData) => {
    const r = await addQueueModelAction(prev, formData);
    if (r.ok) {
      toast(r.message ?? "Added");
      setFormKey((k) => k + 1);
    }
    return r;
  }, INITIAL_ACTION_STATE);
  return (
    <form key={formKey} action={formAction} className="mt-3 flex flex-col gap-4" data-testid="queue-add-form">
      <Field label="Model" error={fieldError(state, "key")}>
        <Select name="key" defaultValue={fieldValue(state, "key") ?? ""} required>
          <option value="" disabled>
            Pick a model you printed before
          </option>
          {models.map((m) => (
            <option key={m.key} value={m.key}>
              {m.label}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Times to print" error={fieldError(state, "times")}>
        <QuantityStepper name="times" defaultValue={Number(fieldValue(state, "times")) || 1} min={1} max={99} />
      </Field>
      <Field label="Note" optional error={fieldError(state, "note")}>
        <Input name="note" defaultValue={fieldValue(state, "note")} maxLength={500} autoComplete="off" />
      </Field>
      {!state.ok ? <FormMessage state={state} /> : null}
      <SubmitButton pendingLabel="Adding…" size="block">
        Add to queue
      </SubmitButton>
    </form>
  );
}
