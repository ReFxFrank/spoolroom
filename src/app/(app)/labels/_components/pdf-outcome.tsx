"use client";

import { CircleAlert, ExternalLink, Share } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import type { PreparedPdf } from "@/lib/labels/client";

/** What to show after a PDF didn't open on the first try. */
export type PdfOutcome =
  | null
  /** The browser blocked the new tab: a plain link opens it. */
  | { status: "blocked"; url: string }
  /** iOS: the PDF is ready but the share needs a fresh tap. */
  | { status: "needs-tap"; prepared: PreparedPdf }
  /** iOS without file sharing. */
  | { status: "unsupported" }
  | { status: "error"; error: string };

/**
 * The fallback row under a print button: a second "Share" button (iOS needs a fresh tap), a plain
 * link when a popup blocker stopped the new tab, or the error.
 */
export function PdfOutcomeNotice({
  outcome,
  noun,
  onShare,
  onLinkOpened,
}: {
  outcome: PdfOutcome;
  /** "labels" or "test page", for the button text. */
  noun: string;
  onShare: (prepared: PreparedPdf) => void;
  /** Called when the fallback link is followed (the PDF opened in a new tab). */
  onLinkOpened?: () => void;
}) {
  if (!outcome) return null;
  if (outcome.status === "needs-tap") {
    return (
      <div className="flex flex-col gap-2" role="status">
        <p className="text-sm text-fg-2">The PDF is ready. Tap once more to open the share sheet, then choose Print.</p>
        <Button variant="primary" size="block" onClick={() => onShare(outcome.prepared)}>
          <Share className="size-[1.125rem]" aria-hidden="true" />
          Share {noun}
        </Button>
      </div>
    );
  }
  if (outcome.status === "blocked") {
    return (
      <div className="flex flex-col gap-2" role="status">
        <p className="text-sm text-fg-2">Your browser blocked the new tab. Open the PDF from this link instead.</p>
        <a
          href={outcome.url}
          target="_blank"
          rel="noopener"
          className={buttonVariants({ variant: "secondary", size: "block" })}
          onClick={() => onLinkOpened?.()}
        >
          <ExternalLink className="size-[1.125rem]" aria-hidden="true" />
          Open the {noun} PDF
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      </div>
    );
  }
  const message =
    outcome.status === "unsupported"
      ? "This iPhone can't hand a PDF to the share sheet from the home-screen app. Open SPOOLROOM in Safari to print."
      : outcome.error;
  return (
    <p role="alert" className="notice-error">
      <CircleAlert className="size-4 shrink-0 text-danger" aria-hidden="true" />
      <span>{message}</span>
    </p>
  );
}
