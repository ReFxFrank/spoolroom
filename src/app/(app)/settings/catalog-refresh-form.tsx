"use client";

import { RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState } from "react";
import { INITIAL_ACTION_STATE } from "@/components/forms/action-state";
import { FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { refreshCatalogsAction } from "@/lib/catalog/actions";
import { refreshStarted } from "./settings-logic";

/** How often the page re-reads the catalog status while an update runs in the background. */
const POLL_MS = 5000;

/**
 * Settings > Catalogs "Update now". Runs on the server; at most once per 10 minutes unless
 * "Download again" is ticked. The action answers within a few seconds and a longer download keeps
 * running in the background (Server Actions run one at a time, so a minute-long await would hold up
 * scanning), so the page re-reads the status every few seconds while an update is running.
 */
export function CatalogRefreshForm({ refreshing }: { refreshing: boolean }) {
  const router = useRouter();
  const [state, formAction] = useActionState(refreshCatalogsAction, INITIAL_ACTION_STATE);
  /** Polls left after "started" before the server's own "refreshing" flag takes over. */
  const [gracePolls, setGracePolls] = useState(0);
  const [lastMessage, setLastMessage] = useState(state.message);
  if (state.message !== lastMessage) {
    setLastMessage(state.message);
    if (refreshStarted(state.message)) setGracePolls(3);
  }

  // Poll while the server says a refresh runs, and a few times after "started".
  const polling = refreshing || gracePolls > 0;
  useEffect(() => {
    if (!polling) return;
    const timer = setInterval(() => {
      if (!refreshing) setGracePolls((n) => Math.max(0, n - 1));
      router.refresh();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [polling, refreshing, router]);

  return (
    <form action={formAction} className="flex flex-col gap-3">
      <label className="flex min-h-11 items-center gap-3 text-sm text-fg-2 lg:min-h-0">
        <input type="checkbox" name="force" value="1" className="size-5 shrink-0 accent-[var(--hotend)] lg:size-4" />
        Download again even if they were checked in the last 10 minutes
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton variant="secondary" pendingLabel="Updating…">
          <RefreshCw className="size-4" aria-hidden="true" />
          Update now
        </SubmitButton>
      </div>
      {refreshing && !refreshStarted(state.message) ? (
        <p className="muted text-sm" role="status">
          An update is running. This page shows the result when it&apos;s done.
        </p>
      ) : null}
      <FormMessage state={state} />
    </form>
  );
}
