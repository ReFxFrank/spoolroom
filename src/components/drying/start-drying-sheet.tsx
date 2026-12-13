"use client";

import { Droplets } from "lucide-react";
import { useId, useState, useTransition } from "react";
import { fieldError } from "@/components/forms/action-state";
import { Field, Input, NumberInput } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import { useOfflineWrite } from "@/components/offline/offline-provider";
import { Swatch } from "@/components/swatch";
import { Button, buttonVariants } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { newSessionKey } from "@/lib/drying/logic";
import { outcomeState, type QueuedActionState } from "@/lib/offline/form-payloads";

export interface DryableSpool {
  id: number;
  code: string;
  colorName: string;
  /** Swatch hex(es); null = unknown (hatched). */
  hex: string | readonly string[] | null;
}

function spoolCount(n: number): string {
  return `${n} spool${n === 1 ? "" : "s"}`;
}

/**
 * "Start drying" for one or several spools: dryer or method, temperature, planned hours and a note,
 * all optional (SPOOLROOM suggests no temperatures or times). With several spools each has a
 * checkbox (all ticked). Saves through the offline write queue ("drying.start"), so it works with
 * no signal and the session shows on the phone once it syncs.
 */
export function StartDryingSheet({
  open,
  onClose,
  spools,
  methods,
  onStarted,
}: {
  open: boolean;
  onClose: () => void;
  spools: readonly DryableSpool[];
  /** Dryers used before, for suggestions. */
  methods: readonly string[];
  onStarted?: () => void;
}) {
  const { toast } = useToast();
  const save = useOfflineWrite();
  const formId = useId();
  const listId = `${formId}-methods`;
  const [pending, startTransition] = useTransition();
  const [state, setState] = useState<QueuedActionState>({ ok: false });
  const [unticked, setUnticked] = useState<ReadonlySet<number>>(new Set());

  // A fresh form each time the sheet opens.
  const [openedFor, setOpenedFor] = useState(open);
  const [round, setRound] = useState(0);
  if (open !== openedFor) {
    setOpenedFor(open);
    if (open) {
      setState({ ok: false });
      setUnticked(new Set());
      setRound((n) => n + 1);
    }
  }

  const chosen = spools.filter((s) => !unticked.has(s.id));
  const title = spools.length === 1 ? `Dry ${spools[0].code}` : `Dry ${spoolCount(chosen.length)}`;

  function submit(formData: FormData) {
    const str = (k: string) => {
      const v = formData.get(k);
      return typeof v === "string" ? v.trim() : "";
    };
    if (chosen.length === 0) {
      setState({ ok: false, message: "Tick at least one spool." });
      return;
    }
    startTransition(async () => {
      const payload = {
        sessionKey: newSessionKey(),
        spoolIds: chosen.map((s) => s.id),
        temperatureC: str("temperatureC").slice(0, 16),
        plannedHours: str("plannedHours").slice(0, 16),
        method: str("method").slice(0, 80),
        note: str("note").slice(0, 500),
      };
      const label = chosen.length === 1 ? `Start drying ${chosen[0].code}` : `Start drying ${spoolCount(chosen.length)}`;
      const result = outcomeState(await save("drying.start", payload, label), formData);
      setState(result);
      if (result.ok) {
        toast(result.message ?? "Drying", { tone: result.queued ? "info" : "success" });
        onStarted?.();
        onClose();
      }
    });
  }

  return (
    <Sheet
      open={open}
      onOpenChange={(o) => (o ? null : onClose())}
      title={title}
      description="Everything below is optional. Finish the session when they come out, and each spool's dried date is set."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <button type="submit" form={formId} disabled={pending || chosen.length === 0} className={buttonVariants({ variant: "primary" })}>
            <Droplets className="size-[1.125rem]" aria-hidden="true" />
            {pending ? "Starting…" : "Start drying"}
          </button>
        </>
      }
    >
      <form key={round} id={formId} action={submit} className="flex flex-col gap-5" noValidate>
        {spools.length > 1 ? (
          <fieldset className="flex flex-col gap-1">
            <legend className="label">Spools</legend>
            {spools.map((s) => (
              <label key={s.id} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-1 hover:bg-hover">
                <input
                  type="checkbox"
                  className="size-5 shrink-0 cursor-pointer accent-[var(--hotend)]"
                  checked={!unticked.has(s.id)}
                  onChange={(e) =>
                    setUnticked((prev) => {
                      const next = new Set(prev);
                      if (e.target.checked) next.delete(s.id);
                      else next.add(s.id);
                      return next;
                    })
                  }
                />
                <span className="mono shrink-0 text-sm text-fg-2">{s.code}</span>
                <Swatch name={s.colorName} hex={s.hex} size="sm" layout="inline" wrap />
              </label>
            ))}
          </fieldset>
        ) : spools[0] ? (
          <Swatch name={spools[0].colorName} hex={spools[0].hex} size="md" layout="inline" wrap />
        ) : null}

        <Field label="Dryer or method" hint="Like Sunlu S4, AMS 2 Pro or oven." error={fieldError(state, "method")} optional>
          <Input name="method" list={listId} autoComplete="off" maxLength={80} defaultValue={state.values?.method ?? ""} />
        </Field>
        <datalist id={listId}>
          {methods.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Temperature" error={fieldError(state, "temperatureC")} optional>
            <NumberInput name="temperatureC" unit="°C" inputMode="numeric" defaultValue={state.values?.temperatureC ?? ""} />
          </Field>
          <Field label="Planned time" error={fieldError(state, "plannedHours")} optional>
            <NumberInput name="plannedHours" unit="h" defaultValue={state.values?.plannedHours ?? ""} />
          </Field>
        </div>
        <Field label="Note" error={fieldError(state, "note")} optional>
          <Input name="note" autoComplete="off" maxLength={500} defaultValue={state.values?.note ?? ""} />
        </Field>
        {state.ok ? null : <FormMessage state={state} />}
      </form>
    </Sheet>
  );
}
