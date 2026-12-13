"use client";

import { FlaskConical, Trash2 } from "lucide-react";
import { useActionState } from "react";
import { FormMessage } from "@/components/forms/form-message";
import { INITIAL_ACTION_STATE } from "@/components/forms/action-state";
import { SubmitButton } from "@/components/forms/submit-button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { loadSampleDataAction, removeSampleDataAction } from "@/app/(app)/sample-data/actions";

/** "Load sample data": one tap, no confirmation needed (it is removable). */
export function LoadSampleForm({ variant = "secondary" }: { variant?: "primary" | "secondary" | "ghost" }) {
  const [state, action] = useActionState(loadSampleDataAction, INITIAL_ACTION_STATE);
  return (
    <form action={action} className="flex flex-col items-center gap-2" data-testid="sample-load-form">
      <SubmitButton variant={variant} pendingLabel="Loading sample data…">
        <span className="inline-flex items-center gap-2">
          <FlaskConical className="size-[1.125rem]" aria-hidden="true" />
          Load sample data
        </span>
      </SubmitButton>
      {state.ok ? null : <FormMessage state={state} />}
    </form>
  );
}

/** "Remove sample data": two taps. Says why when it can't (something added uses a sample row). */
export function RemoveSampleForm({ variant = "secondary" }: { variant?: "secondary" | "danger" }) {
  const [state, action] = useActionState(removeSampleDataAction, INITIAL_ACTION_STATE);
  return (
    <form action={action} className="flex shrink-0 flex-col gap-2" data-testid="sample-remove-form">
      <ConfirmButton submit variant={variant} confirmLabel="Tap again to remove" pendingLabel="Removing…" className="whitespace-nowrap">
        <span className="inline-flex items-center gap-2">
          <Trash2 className="size-4" aria-hidden="true" />
          Remove sample data
        </span>
      </ConfirmButton>
      {state.ok ? null : <FormMessage state={state} />}
    </form>
  );
}
