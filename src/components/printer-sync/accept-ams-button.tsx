"use client";

import { useTransition } from "react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { acceptAmsValueAction } from "@/app/(app)/printers/actions";

/**
 * "Use AMS value": sets the spool's remaining grams to what the AMS reports (an AMS sync usage event).
 * Only on the owner's tap; a weigh-in stays the better anchor and is suggested next to it.
 */
export function AcceptAmsButton({ spoolId, amsG, className }: { spoolId: number; amsG: number; className?: string }) {
  const { toast } = useToast();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      size="sm"
      variant="secondary"
      className={className}
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          const r = await acceptAmsValueAction({ spoolId });
          toast(r.message ?? (r.ok ? "Updated" : "Couldn't update"), { tone: r.ok ? "success" : "error" });
        })
      }
    >
      {pending ? "Saving…" : `Use AMS value (${Math.round(amsG)} g)`}
    </Button>
  );
}
