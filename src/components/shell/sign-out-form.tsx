"use client";

import { LogOut } from "lucide-react";
import { useState, type FormEvent } from "react";
import { clearOfflineData, getState as getOfflineState, replayNow } from "@/lib/offline/engine";
import { cn } from "@/lib/utils";
import { buttonVariants } from "@/components/ui/button";

/** Longest we hold up sign-out waiting for Cache Storage. */
const CACHE_CLEAR_TIMEOUT_MS = 1500;
/** Longest we try to sync waiting offline changes before signing out. */
const SYNC_BEFORE_SIGN_OUT_MS = 4000;

function within<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return Promise.race([promise, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ms))]);
}

/**
 * Deletes every Cache Storage entry except the service worker's precache (hashed static assets,
 * icons, /offline), so no signed-in page or RSC payload a previous worker cached survives sign-out.
 */
async function clearRuntimeCaches(): Promise<void> {
  if (typeof caches === "undefined") return;
  const names = await caches.keys();
  await Promise.all(names.filter((name) => !name.includes("-precache-")).map((name) => caches.delete(name)));
}

/**
 * Plain form POST, so sign-out works without JavaScript. With JavaScript, runtime caches are cleared
 * first (bounded by a timeout so a stuck Cache API can never block signing out), then the same form
 * is submitted natively.
 *
 * Offline writes (Phase 7): changes still waiting to sync are sent first (a few seconds at most).
 * If some still wait, the first tap only says so; a second tap signs out and deletes them, with
 * the offline snapshot and the cached pages, so nothing of this person stays on a shared device.
 */
export function SignOutForm({ className, compact = false }: { className?: string; compact?: boolean }) {
  const [unsynced, setUnsynced] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    if (busy) return;
    setBusy(true);
    try {
      if (unsynced === null && getOfflineState().entries.length > 0) {
        if (navigator.onLine !== false) await within(replayNow({ force: true }), SYNC_BEFORE_SIGN_OUT_MS).catch(() => undefined);
        const left = getOfflineState().entries.length;
        if (left > 0) {
          setUnsynced(left);
          return;
        }
      }
      await within(clearOfflineData(), CACHE_CLEAR_TIMEOUT_MS).catch(() => undefined);
      await within(clearRuntimeCaches(), CACHE_CLEAR_TIMEOUT_MS);
    } catch {
      // Sign out regardless.
    } finally {
      setBusy(false);
    }
    // form.submit() does not fire another submit event, so this doesn't loop.
    form.submit();
  }

  return (
    <form action="/api/auth/logout" method="post" className={className} onSubmit={onSubmit}>
      <button
        type="submit"
        className={cn(
          buttonVariants({ variant: compact ? "ghost" : "danger", size: compact ? "sm" : "block" }),
          compact && "w-full justify-start gap-3 px-3 text-sidebar-foreground",
        )}
      >
        <LogOut className="size-4" aria-hidden="true" />
        {unsynced !== null ? `Sign out and discard ${unsynced === 1 ? "1 change" : `${unsynced} changes`}` : "Sign out"}
      </button>
      {unsynced !== null ? (
        <p role="alert" className="mt-2 px-3 text-xs text-danger">
          {unsynced === 1 ? "1 change hasn't" : `${unsynced} changes haven't`} synced yet. Signing out deletes {unsynced === 1 ? "it" : "them"} from
          this phone. Sync first by getting back online, or tap again to sign out anyway.
        </p>
      ) : null}
    </form>
  );
}
