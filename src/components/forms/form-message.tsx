import { CircleAlert, CircleCheck } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Form-level result from a Server Action (`ActionState`):
 * success as role=status (polite), failure as role=alert. Renders nothing
 * without a message.
 *
 *   <FormMessage state={state} />
 */
export function FormMessage({
  state,
  className,
}: {
  state: { ok?: boolean; message?: string } | null | undefined;
  className?: string;
}) {
  if (!state?.message) return null;
  if (state.ok) {
    return (
      <p role="status" className={cn("notice-success", className)}>
        <CircleCheck className="size-4 shrink-0 text-success" aria-hidden="true" />
        <span>{state.message}</span>
      </p>
    );
  }
  return (
    <p role="alert" className={cn("notice-error", className)}>
      <CircleAlert className="size-4 shrink-0 text-danger" aria-hidden="true" />
      <span>{state.message}</span>
    </p>
  );
}
