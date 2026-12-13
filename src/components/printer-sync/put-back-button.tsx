"use client";

import { useTransition } from "react";
import { assignSlotAction } from "@/app/(app)/printers/actions";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";

/**
 * Home's AMS strip: the AMS reads an RFID spool that is marked empty in SPOOLROOM. One tap puts it
 * back in the slot (reopened, with the grams it had before "Mark empty", then the AMS reading).
 */
export function PutBackButton({ locationId, spoolId, code }: { locationId: number; spoolId: number; code: string }) {
  const [pending, startTransition] = useTransition();
  const { toast } = useToast();
  return (
    <Button
      size="sm"
      variant="secondary"
      className="self-start"
      disabled={pending}
      aria-label={`Put ${code} back in use`}
      onClick={() =>
        startTransition(async () => {
          const r = await assignSlotAction({ locationId, spoolId });
          toast(r.message ?? (r.ok ? `${code} is back in use` : "Couldn't put it back"), { tone: r.ok ? "success" : "error" });
        })
      }
    >
      {pending ? "Working…" : "Put back in use"}
    </Button>
  );
}
