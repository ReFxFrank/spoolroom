"use client";

import { Check, Droplets } from "lucide-react";
import { useState, useTransition } from "react";
import { FormMessage } from "@/components/forms/form-message";
import { useOfflineWrite } from "@/components/offline/offline-provider";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { useToast } from "@/components/ui/toast";
import { StartDryingSheet, type DryableSpool } from "./start-drying-sheet";

/**
 * "Done drying" and "Cancel" for a running session. Both save through the offline write queue, so
 * a session started on any phone can be finished with no signal.
 */
export function SessionControls({ sessionKey, label, compact = false }: { sessionKey: string; label: string; compact?: boolean }) {
  const { toast } = useToast();
  const save = useOfflineWrite();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function run(op: "drying.finish" | "drying.cancel") {
    setError(null);
    startTransition(async () => {
      const result = await save(op, { sessionKey }, op === "drying.finish" ? `Done drying: ${label}` : `Cancel drying: ${label}`);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      toast(result.message, { tone: result.queued ? "info" : "success" });
    });
  }

  return (
    <div className="flex flex-col gap-2">
      <div className={compact ? "flex flex-wrap gap-2" : "flex flex-wrap gap-2 *:grow *:px-4"}>
        <Button variant="primary" size={compact ? "sm" : "default"} disabled={pending} onClick={() => run("drying.finish")}>
          <Check className="size-4" aria-hidden="true" />
          {pending ? "Saving…" : "Done drying"}
        </Button>
        <ConfirmButton
          variant="secondary"
          size={compact ? "sm" : "default"}
          disabled={pending}
          confirmLabel="Tap again to cancel it"
          onConfirm={() => run("drying.cancel")}
        >
          Cancel session
        </ConfirmButton>
      </div>
      {error ? <FormMessage state={{ ok: false, message: error }} /> : null}
    </div>
  );
}

/** A "Start drying" button that opens the start sheet for the given spools. */
export function StartDryingButton({
  spools,
  methods,
  label = "Start drying",
  variant = "secondary",
  size = "default",
  className,
}: {
  spools: readonly DryableSpool[];
  methods: readonly string[];
  label?: string;
  variant?: "primary" | "secondary" | "ghost";
  size?: "default" | "sm" | "block";
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant={variant} size={size} className={className} onClick={() => setOpen(true)} disabled={spools.length === 0}>
        <Droplets className="size-[1.125rem]" aria-hidden="true" />
        {label}
      </Button>
      <StartDryingSheet open={open} onClose={() => setOpen(false)} spools={spools} methods={methods} />
    </>
  );
}
