"use client";

import { useActionState, useEffect, useRef, type ReactNode } from "react";
import { INITIAL_ACTION_STATE, type ActionState } from "@/components/forms/action-state";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";

type InlineActionFormProps = {
  /** Server Action with the useActionState signature. */
  action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  /** Hidden fields (e.g. the row id). */
  fields: Record<string, string | number>;
  /** The submit control: SubmitButton or ConfirmButton with `submit`. */
  children: ReactNode;
  className?: string;
};

/**
 * One-button form for archive / restore / delete. A result message shows as a toast, and a
 * failure also stays next to the button (role=alert), so it is never only in the toast.
 *
 *   <InlineActionForm action={archiveProductAction} fields={{ id: product.id }}>
 *     <SubmitButton variant="secondary">Archive</SubmitButton>
 *   </InlineActionForm>
 */
export function InlineActionForm({ action, fields, children, className }: InlineActionFormProps) {
  const [state, formAction] = useActionState(action, INITIAL_ACTION_STATE);
  const { toast } = useToast();
  const shown = useRef<ActionState>(INITIAL_ACTION_STATE);

  useEffect(() => {
    if (state === shown.current) return;
    shown.current = state;
    if (state.message) toast(state.message, { tone: state.ok ? "success" : "error" });
  }, [state, toast]);

  return (
    <form action={formAction} className={cn("min-w-0", className)}>
      {Object.entries(fields).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={String(value)} />
      ))}
      {children}
      {!state.ok && state.message ? (
        <p role="alert" className="field-error">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
