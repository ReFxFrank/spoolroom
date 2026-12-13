"use client";

import { useActionState, useEffect, useRef, type ReactNode } from "react";
import { INITIAL_ACTION_STATE, type ActionState } from "@/components/forms/action-state";
import { FormMessage } from "@/components/forms/form-message";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";

type ActionFormProps = {
  action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  /** Hidden fields sent with the form (ids). */
  hidden?: Record<string, string | number>;
  /** The button(s): a SubmitButton or a ConfirmButton with `submit`. */
  children: ReactNode;
  className?: string;
};

/**
 * One-button form for an in-page Server Action (archive, receive, remove...). Success shows a
 * toast; a refusal (InventoryError message) shows under the button.
 *
 *   <ActionForm action={archiveLocationAction} hidden={{ id }}>
 *     <ConfirmButton submit variant="secondary">Archive</ConfirmButton>
 *   </ActionForm>
 */
export function ActionForm({ action, hidden, children, className }: ActionFormProps) {
  const [state, formAction] = useActionState(action, INITIAL_ACTION_STATE);
  const { toast } = useToast();
  const shown = useRef<ActionState>(INITIAL_ACTION_STATE);

  useEffect(() => {
    if (state === shown.current) return;
    shown.current = state;
    if (state.ok && state.message) toast(state.message, { tone: "success" });
  }, [state, toast]);

  return (
    <form action={formAction} className={cn("flex flex-col gap-2", className)}>
      {hidden
        ? Object.entries(hidden).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)
        : null}
      {children}
      {!state.ok ? <FormMessage state={state} /> : null}
    </form>
  );
}
