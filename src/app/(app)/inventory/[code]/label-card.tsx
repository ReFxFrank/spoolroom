"use client";

import { Printer } from "lucide-react";
import Link from "next/link";
import { useActionState } from "react";
import { INITIAL_ACTION_STATE, type ActionState } from "@/components/forms/action-state";
import { FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { buttonVariants } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { clearLabelPrintedAction } from "./actions";

/**
 * The spool's QR label: when it was printed, "Clear" to put it back on the Print labels list
 * (lost or misprinted sticker), and "Print label" for this one spool.
 */
export function LabelCard({
  spoolId,
  printedLabel,
  printHref,
}: {
  spoolId: number;
  /** Formatted labelPrintedAt, or null when no label was printed. */
  printedLabel: string | null;
  printHref: string;
}) {
  const { toast } = useToast();
  const [state, formAction] = useActionState(async (prev: ActionState, formData: FormData) => {
    const result = await clearLabelPrintedAction(prev, formData);
    if (result.ok) toast(result.message ?? "Label cleared");
    return result;
  }, INITIAL_ACTION_STATE);

  return (
    <div className="flex flex-col gap-3">
      {printedLabel ? (
        <form action={formAction} className="flex flex-wrap items-center justify-between gap-2">
          <input type="hidden" name="spoolId" value={spoolId} />
          <p className="text-sm text-fg-2" data-testid="label-printed">
            Label printed {printedLabel}
          </p>
          <SubmitButton variant="ghost" size="sm" pendingLabel="Clearing…">
            Clear<span className="sr-only"> the printed label date</span>
          </SubmitButton>
        </form>
      ) : (
        <p className="text-sm text-fg-2">No label printed yet.</p>
      )}
      {state.ok ? null : <FormMessage state={state} />}
      <Link href={printHref} className={buttonVariants({ variant: "secondary" })}>
        <Printer className="size-4" aria-hidden="true" />
        Print label
      </Link>
    </div>
  );
}
