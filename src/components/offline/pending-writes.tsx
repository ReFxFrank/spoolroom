"use client";

import { CircleAlert, Clock, RotateCcw } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { Sheet } from "@/components/ui/sheet";
import { discardEntry, retryEntry } from "@/lib/offline/engine";
import { syncStatusText, whenText } from "@/lib/offline/status-text";
import { useMinuteClock, useOfflineState } from "./offline-provider";

/**
 * Changes waiting to sync, oldest first: each with what it is, when it was made, and why it is
 * waiting (offline, refused by the server with its reason, or made by someone else on this phone).
 * Retry sends it again now; Discard (two taps) drops it for good. Reads only IndexedDB, so it works
 * offline. Used in the status bar's sheet and on /sync.
 */
export function PendingWritesList() {
  const s = useOfflineState();
  const now = useMinuteClock();
  const [busy, setBusy] = useState<string | null>(null);

  if (!s.ready) return <p className="muted text-sm">Loading…</p>;
  if (s.entries.length === 0) {
    return <p className="muted text-sm">Nothing waiting. Every change on this phone has synced.</p>;
  }

  return (
    <div className="flex flex-col gap-3">
      {s.needsSignIn ? (
        <p className="surface flex items-start gap-2 p-3 text-sm text-fg">
          <CircleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
          <span>
            Your session ended. Nothing is lost: <Link href="/login?next=/sync" className="link">sign in again</Link> and these changes sync.
          </span>
        </p>
      ) : null}
      <ol className="surface divide-y divide-line overflow-hidden" aria-label="Changes waiting to sync">
        {s.entries.map((e) => {
          const otherPerson = s.userKey !== null && e.userKey !== s.userKey;
          const reason =
            e.state === "failed"
              ? e.lastError ?? "SPOOLROOM refused this change."
              : otherPerson
                ? `Made by ${e.actorName}. It syncs when they sign in on this phone.`
                : !s.online
                  ? "Waiting for a connection."
                  : e.lastError ?? "Waiting to sync.";
          return (
            <li key={e.key} className="flex flex-col gap-2 px-4 py-3" data-testid="pending-write">
              <div className="flex items-start gap-2">
                {e.state === "failed" ? (
                  <CircleAlert className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden="true" />
                ) : (
                  <Clock className="mt-0.5 size-4 shrink-0 text-fg-muted" aria-hidden="true" />
                )}
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium break-words text-fg">{e.label}</p>
                  <p className="muted text-xs tabular">{whenText(e.createdAt, now)}</p>
                  <p className={e.state === "failed" ? "mt-1 text-sm text-danger" : "muted mt-1 text-sm"}>{reason}</p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  disabled={busy !== null || !s.online}
                  onClick={async () => {
                    setBusy(e.key);
                    try {
                      await retryEntry(e.key);
                    } finally {
                      setBusy(null);
                    }
                  }}
                >
                  <RotateCcw className="size-4" aria-hidden="true" />
                  {busy === e.key ? "Retrying…" : "Retry"}
                </Button>
                <ConfirmButton
                  size="sm"
                  variant="ghost"
                  confirmLabel="Tap again to discard"
                  onConfirm={() => void discardEntry(e.key)}
                >
                  Discard
                </ConfirmButton>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/**
 * One quiet line at the top of every signed-in screen, only when there is something to say:
 * "Offline · last synced 10:02", "3 changes waiting to sync", "Syncing…", "Synced". Tapping
 * Review opens the waiting list.
 */
export function SyncStatusBar() {
  const s = useOfflineState();
  const now = useMinuteClock();
  const [open, setOpen] = useState(false);
  const text = syncStatusText(s, now);
  if (!text) return null;
  const hasEntries = s.entries.length > 0;
  return (
    <>
      <div
        role="status"
        aria-live="polite"
        data-testid="sync-status"
        className="surface mb-4 flex min-h-11 items-center justify-between gap-3 px-3 py-1.5 text-sm text-fg-2"
      >
        <span className="min-w-0">{text}</span>
        {hasEntries ? (
          <button type="button" className={buttonVariants({ variant: "ghost", size: "sm" })} onClick={() => setOpen(true)}>
            Review
          </button>
        ) : null}
      </div>
      <Sheet open={open} onOpenChange={setOpen} title="Changes waiting to sync" description="They sync in the order you made them, with the time you made them.">
        {open ? <PendingWritesList /> : null}
      </Sheet>
    </>
  );
}
