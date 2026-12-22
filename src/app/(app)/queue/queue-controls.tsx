"use client";

import { ArrowDown, ArrowUp, Check, Ellipsis, Pencil, Ruler, ShoppingCart, X } from "lucide-react";
import Link from "next/link";
import { useActionState, useState, useTransition } from "react";
import { INITIAL_ACTION_STATE, fieldError, fieldValue, type ActionState } from "@/components/forms/action-state";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/field";
import { FormMessage } from "@/components/ui/form-message";
import { Sheet } from "@/components/ui/sheet";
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

/**
 * What can be done with a model still to print: "Printed" stands on the row; the order, changing and
 * removing it stand next to it on a wide screen and in a sheet behind "…" on a phone.
 */
export function QueueItemActions({
  id,
  name,
  fitHref,
  isFirst,
  isLast,
  left,
  note,
  autoCount,
}: {
  id: number;
  name: string;
  fitHref: string;
  isFirst: boolean;
  isLast: boolean;
  left: number;
  note: string | null;
  autoCount: boolean;
}) {
  const { pending, run } = useRun();
  const [sheet, setSheet] = useState<"menu" | "edit" | null>(null);
  const close = () => setSheet(null);
  const acts = [
    { key: "up", icon: ArrowUp, words: "Move up", label: `Move up: ${name}`, off: isFirst, act: () => run(() => moveQueueItemAction({ id, direction: "up" }), close) },
    { key: "down", icon: ArrowDown, words: "Move down", label: `Move down: ${name}`, off: isLast, act: () => run(() => moveQueueItemAction({ id, direction: "down" }), close) },
    { key: "edit", icon: Pencil, words: "Change", label: `Change: ${name}`, off: false, act: () => setSheet("edit") },
    { key: "remove", icon: X, words: "Remove from the queue", label: `Remove from the queue: ${name}`, off: false, act: () => run(() => removeQueueItemAction({ id }), close) },
  ];
  return (
    <div className="prints-queue-actions">
      <Button size="sm" className="relative" disabled={pending} onClick={() => run(() => markQueuePrintedAction({ id }))} data-testid="queue-printed">
        <Check className="size-4" aria-hidden="true" />
        <span>
          Printed<span className="sr-only">: {name}</span>
        </span>
      </Button>
      <div className="prints-queue-wide">
        {/* Not `disabled` while saving: a button moved with the keyboard keeps the focus for the next step. */}
        {acts.map((a) => (
          <button key={a.key} type="button" className="prints-icon-button" title={a.words} aria-label={a.label} disabled={a.off} aria-disabled={pending || undefined} onClick={pending ? undefined : a.act} data-testid={`queue-${a.key}`}>
            <a.icon className="size-[1.125rem]" strokeWidth={1.75} aria-hidden="true" />
          </button>
        ))}
      </div>
      <button type="button" className="prints-icon-button prints-queue-narrow" aria-label={`More for ${name}`} aria-haspopup="dialog" onClick={() => setSheet("menu")} data-testid="queue-more">
        <Ellipsis className="size-5" aria-hidden="true" />
      </button>
      <Sheet open={sheet !== null} onOpenChange={(open) => (open ? null : close())} title={sheet === "edit" ? `Change ${name}` : name}>
        {sheet === "menu" ? (
          <ul className="rows">
            {acts.map((a) => (
              <li key={a.key}>
                <button type="button" className="prints-menu-item" disabled={pending || a.off} onClick={a.act}>
                  <a.icon className="size-5" strokeWidth={1.75} aria-hidden="true" />
                  {a.words}
                </button>
              </li>
            ))}
            <li>
              <Link href={fitHref} onClick={close} className="prints-menu-item">
                <Ruler className="size-5" strokeWidth={1.75} aria-hidden="true" />
                Will it fit?
              </Link>
            </li>
          </ul>
        ) : sheet === "edit" ? (
          <QueueItemEdit id={id} name={name} left={left} note={note} autoCount={autoCount} onDone={close} />
        ) : null}
      </Sheet>
    </div>
  );
}

/** Times left, note, automatic counting. */
function QueueItemEdit({ id, name, left, note, autoCount, onDone }: { id: number; name: string; left: number; note: string | null; autoCount: boolean; onDone: () => void }) {
  const { toast } = useToast();
  const [state, formAction] = useActionState(async (prev: ActionState, formData: FormData) => {
    const r = await updateQueueItemAction(prev, formData);
    if (r.ok) {
      toast(r.message ?? "Saved");
      onDone();
    }
    return r;
  }, INITIAL_ACTION_STATE);
  return (
    <form action={formAction} className="flex w-full flex-col gap-4" aria-label={`Change ${name}`}>
      <input type="hidden" name="id" value={id} />
      <Field label="Times to print" error={fieldError(state, "left")}>
        <QuantityStepper name="left" defaultValue={Number(fieldValue(state, "left")) || Math.max(1, left)} min={1} max={99} />
      </Field>
      <Field label="Note" optional error={fieldError(state, "note")}>
        <Input name="note" defaultValue={fieldValue(state, "note") ?? note ?? ""} maxLength={500} autoComplete="off" />
      </Field>
      <label className="flex min-h-11 items-start gap-3 text-[0.9375rem] leading-6 text-fg">
        <input type="checkbox" name="autoCount" defaultChecked={autoCount} className="mt-0.5 size-5 shrink-0" />
        <span>
          Count finished prints by itself
          <span className="caption block">A print of this model that finishes on a synced printer counts as printed.</span>
        </span>
      </label>
      {!state.ok ? <FormMessage state={state} /> : null}
      <div className="grid grid-cols-2 gap-2">
        <Button onClick={onDone}>
          Cancel
        </Button>
        <SubmitButton>Save</SubmitButton>
      </div>
    </form>
  );
}

/** Print again / remove for a printed item. */
export function DoneItemControls({ id, name }: { id: number; name: string }) {
  const { pending, run } = useRun();
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Button size="sm" className="relative" disabled={pending} onClick={() => run(() => printQueueAgainAction({ id }))} data-testid="queue-again">
        <span>
          Print again<span className="sr-only">: {name}</span>
        </span>
      </Button>
      <button type="button" className="prints-icon-button" aria-label={`Remove from the queue: ${name}`} disabled={pending} onClick={() => run(() => removeQueueItemAction({ id }))}>
        <X className="size-[1.125rem]" strokeWidth={1.75} aria-hidden="true" />
      </button>
    </div>
  );
}

export function ClearPrintedButton({ count }: { count: number }) {
  const { pending, run } = useRun();
  return (
    <Button variant="ghost" size="sm" className="-ml-4 lg:-ml-3.5" disabled={pending} onClick={() => run(() => clearPrintedQueueAction())}>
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
export function AddModelForm({ models, main }: { models: readonly QueueModelOption[]; /** Nothing on the page matters more. */ main: boolean }) {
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
    <form key={formKey} action={formAction} className="flex max-w-xl flex-col gap-4" data-testid="queue-add-form">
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
      <SubmitButton pendingLabel="Adding…" variant={main ? "primary" : "secondary"} className="self-start">
        Add to queue
      </SubmitButton>
    </form>
  );
}
