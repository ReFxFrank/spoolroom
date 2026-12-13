"use client";

import { useState, useTransition } from "react";
import type { ActionState } from "@/components/forms/action-state";
import { useToast } from "@/components/ui/toast";

/**
 * Runs a Server Action from a button: a success toast, the refusal kept for display next to the
 * button, and a pending flag so a double tap can't run it twice.
 */
export function useActionRunner() {
  const { toast } = useToast();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<ActionState | null>(null);

  function run(action: () => Promise<ActionState>, onOk?: () => void) {
    if (pending) return;
    setError(null);
    startTransition(async () => {
      const r = await action();
      if (r.ok) {
        if (r.message) toast(r.message, { tone: "success" });
        onOk?.();
      } else {
        setError(r);
      }
    });
  }

  return { run, pending, error };
}
