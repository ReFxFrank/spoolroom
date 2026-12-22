"use client";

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
      <div className="spool-line">
        {printedLabel ? <p data-testid="label-printed">Label printed {printedLabel}</p> : <p>No label printed yet.</p>}
        <div className="flex flex-wrap items-center justify-end gap-1">
          {printedLabel ? (
            <form action={formAction}>
              <input type="hidden" name="spoolId" value={spoolId} />
              <SubmitButton variant="ghost" size="sm" pendingLabel="Clearing…">
                Clear<span className="sr-only"> the printed label date</span>
              </SubmitButton>
            </form>
          ) : null}
          <Link href={printHref} className={buttonVariants({ variant: "secondary", size: "sm" })}>
            Print label
          </Link>
        </div>
      </div>
      {state.ok ? null : <FormMessage state={state} />}
    </div>
  );
}
