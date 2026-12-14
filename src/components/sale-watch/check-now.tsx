"use client";

import { RefreshCw } from "lucide-react";
import { useActionState } from "react";
import { INITIAL_ACTION_STATE } from "@/components/forms/action-state";
import { FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { checkPriceNowAction } from "@/lib/sale-watch/actions";

/** "Check now": reads the store page right away (once per product per 10 minutes, the server says so). */
export function CheckPriceNow({ productId, waitMinutes }: { productId: number; waitMinutes: number }) {
  const [state, action] = useActionState(checkPriceNowAction, INITIAL_ACTION_STATE);
  return (
    <form action={action} className="flex flex-col gap-2" data-testid="price-watch-check">
      <input type="hidden" name="productId" value={productId} />
      <FormMessage state={state} />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <SubmitButton variant="secondary" size="sm" pendingLabel="Checking…">
          <RefreshCw className="size-4" aria-hidden="true" />
          Check now
        </SubmitButton>
        {waitMinutes > 0 ? <span className="muted text-xs">Again in {waitMinutes} min</span> : null}
      </div>
    </form>
  );
}
