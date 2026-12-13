"use client";

import { CircleCheck, LoaderCircle, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { labelsHref, viewHref } from "./flow-logic";

export type SavedNoticeData = {
  /** Changes with every save, so a second save restarts the timer. */
  id: number;
  message: string;
  codes: string[];
  spoolIds: number[];
};

const DURATION_MS = 8000;

/**
 * The toast after a scan save, with the new codes and two actions: View (the spool, or the list
 * for several) and Print label(s). Styled like the app's toasts (same region and card), but with
 * links, which the shared toast doesn't carry. Announced politely; pauses while hovered or focused.
 *
 * `pending` ("Looking up 0212345678909…") shows while a typed or keyboard-wedge code is being
 * looked up with no camera overlay open, so the lookup never looks like it did nothing.
 */
export function SavedNotice({
  notice,
  pending = null,
  onDismiss,
}: {
  notice: SavedNoticeData | null;
  pending?: string | null;
  onDismiss: () => void;
}) {
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (!notice || paused) return;
    const timer = setTimeout(onDismiss, DURATION_MS);
    return () => clearTimeout(timer);
  }, [notice, paused, onDismiss]);

  return (
    <div className="toast-region" aria-live="polite" aria-relevant="additions text" role="region" aria-label="Scan results">
      {pending ? (
        <div className="toast pointer-events-auto" data-tone="info" data-testid="scan-pending">
          <LoaderCircle className="toast-icon size-4 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          <p className="min-w-0 flex-1 text-sm font-medium">{pending}</p>
        </div>
      ) : null}
      {notice ? (
        <div
          key={notice.id}
          className="toast pointer-events-auto flex-wrap"
          data-tone="success"
          data-testid="scan-saved-notice"
          onMouseEnter={() => setPaused(true)}
          onMouseLeave={() => setPaused(false)}
          onFocus={() => setPaused(true)}
          onBlur={() => setPaused(false)}
        >
          <CircleCheck className="toast-icon size-4 shrink-0" aria-hidden="true" />
          <p className="min-w-0 flex-1 text-sm font-medium">{notice.message}</p>
          <span className="flex items-center gap-1">
            <Link href={viewHref(notice.codes)} className="link inline-flex min-h-11 items-center px-1.5 text-sm lg:min-h-8" onClick={onDismiss}>
              View
            </Link>
            <Link href={labelsHref(notice.spoolIds)} className="link inline-flex min-h-11 items-center px-1.5 text-sm lg:min-h-8" onClick={onDismiss}>
              {notice.spoolIds.length === 1 ? "Print label" : "Print labels"}
            </Link>
            <button type="button" className="toast-close" aria-label="Dismiss" onClick={onDismiss}>
              <X className="size-4" aria-hidden="true" />
            </button>
          </span>
        </div>
      ) : null}
    </div>
  );
}
