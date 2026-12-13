"use client";

import { useActionState, useEffect, useRef } from "react";
import { INITIAL_ACTION_STATE, type ActionState } from "@/components/forms/action-state";
import { NumberInput } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { useToast } from "@/components/ui/toast";
import { setPrinterStartHoursAction } from "../../accessories/actions";

/** Print hours a printer had before SPOOLROOM recorded its prints. */
export function StartHoursForm({ printerId, printerName, startHours }: { printerId: number; printerName: string; startHours: number }) {
  const [state, formAction] = useActionState<ActionState, FormData>(setPrinterStartHoursAction, INITIAL_ACTION_STATE);
  const { toast } = useToast();
  const shown = useRef<ActionState>(INITIAL_ACTION_STATE);
  useEffect(() => {
    if (state === shown.current) return;
    shown.current = state;
    if (state.ok && state.message) toast(state.message, { tone: "success" });
  }, [state, toast]);
  const id = `start-hours-${printerId}`;
  return (
    <form action={formAction} className="flex flex-col gap-2">
      <input type="hidden" name="printerId" value={printerId} />
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={id} className="text-sm text-fg-2">
          Hours before SPOOLROOM
        </label>
        <NumberInput id={id} name="startHours" unit="h" defaultValue={startHours ? String(startHours) : ""} placeholder="0" className="w-32" aria-label={`Print hours ${printerName} had before SPOOLROOM`} />
        <SubmitButton variant="secondary" size="sm">
          Save
        </SubmitButton>
      </div>
      {!state.ok ? <FormMessage state={state} /> : null}
    </form>
  );
}
