"use client";

import type { ReactNode } from "react";
import type { ActionState } from "@/components/forms/action-state";
import { FormMessage } from "@/components/forms/form-message";
import { Button } from "@/components/ui/button";
import { useActionRunner } from "./use-action-runner";

/**
 * A button that runs a bound Server Action (`someAction.bind(null, input)` from a Server Component):
 * a toast on success, the refusal under the button.
 */
export function ActionButton({
  action,
  children,
  pendingLabel = "Working…",
  variant = "secondary",
  className,
}: {
  action: () => Promise<ActionState>;
  children: ReactNode;
  pendingLabel?: ReactNode;
  variant?: "primary" | "secondary" | "ghost";
  className?: string;
}) {
  const { run, pending, error } = useActionRunner();
  return (
    <div className="flex flex-col gap-2">
      <Button size="sm" variant={variant} className={className} disabled={pending} onClick={() => run(action)}>
        {pending ? pendingLabel : children}
      </Button>
      {error ? <FormMessage state={error} /> : null}
    </div>
  );
}
