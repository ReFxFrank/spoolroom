"use client";

import { Camera, ImageIcon } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useId, useRef, useState, type ChangeEvent, type SyntheticEvent } from "react";
import { Button } from "@/components/ui/button";
import type { LabelPhotoStatus } from "@/lib/label-photo/types";
import { cn } from "@/lib/utils";
import { downscaleLabelPhoto } from "./downscale";
import { labelPhotoStatusForMount, loadLabelPhotoStatus, uploadLabelPhoto } from "./label-photo-client";
import { LABEL_PHOTO_SETTINGS_HREF, READER_ERRORS, labelPhotoBlock, type LabelConfirmed, type ReaderPhase } from "./label-photo-logic";
import { LabelReviewSheet } from "./label-review-sheet";

/**
 * React passes a dialog's non-bubbling close/cancel events up the component tree to every
 * ancestor's onClose. Inside another Sheet (the scan learn sheet), closing the review sheet would
 * close that sheet too, so they stop here. Spread onto the root (onClose isn't typed on a div).
 */
const stopEvent = (event: SyntheticEvent) => event.stopPropagation();
const KEEP_DIALOG_EVENTS_HERE = { onClose: stopEvent, onCancel: stopEvent };

function useLabelPhotoStatus() {
  const [status, setStatus] = useState<LabelPhotoStatus | null>(null);
  useEffect(() => {
    let live = true;
    // Shared across the page (label-photo-client.ts); a cached "blocked" is always re-checked.
    void labelPhotoStatusForMount().then((s) => {
      if (live) setStatus(s);
    });
    return () => {
      live = false;
    };
  }, []);
  const refresh = useCallback(() => {
    void loadLabelPhotoStatus(true).then(setStatus);
  }, []);
  return { status, refresh };
}

type LabelPhotoButtonProps = {
  /** The owner confirmed a match or chose "Enter it yourself". Nothing else has been saved. */
  onConfirm: (confirmed: LabelConfirmed) => void;
  label?: string;
  /** Turn a chosen catalog color into the owner's product first (default). Off for the scan learn sheet. */
  materialize?: boolean;
  /** The barcode that was scanned, so a different code on the label gets a warning. */
  scannedCode?: string | null;
  /** The review sheet's line under its title: what happens after "Use this". */
  reviewDescription?: string;
  /** Also offer "Choose a photo" (library / file) next to the camera button. Default true. */
  showLibrary?: boolean;
  variant?: "primary" | "secondary";
  /** The host is busy (e.g. saving): the buttons are disabled. */
  disabled?: boolean;
  className?: string;
};

/**
 * "Read a label": opens the camera (capture="environment"; a file chooser on desktop), downscales
 * the photo on this device, posts it to /api/label-photo (a fetch Cancel can abort, outside the
 * page's Server Action queue) and shows LabelReviewSheet. When
 * label reading isn't set up, is off, or the month's cap is used up, the button stays visible but
 * disabled with the reason and a link to Settings. The photo is held in memory only; its preview
 * is a local object URL, released when the sheet closes.
 */
export function LabelPhotoButton({
  onConfirm,
  label = "Read a label",
  materialize = true,
  scannedCode = null,
  reviewDescription,
  showLibrary = true,
  variant = "secondary",
  disabled = false,
  className,
}: LabelPhotoButtonProps) {
  const { status, refresh } = useLabelPhotoStatus();
  const block = labelPhotoBlock(status);
  const [phase, setPhase] = useState<ReaderPhase>({ kind: "idle" });
  const cameraRef = useRef<HTMLInputElement>(null);
  const libraryRef = useRef<HTMLInputElement>(null);
  /** Bumped on every new read and on cancel: a late answer to an older read is dropped. */
  const seq = useRef(0);
  const thumbRef = useRef<string | null>(null);
  const lastPhoto = useRef<{ blob: Blob; url: string } | null>(null);
  /** The upload in flight; Cancel and unmount abort it. */
  const inflight = useRef<AbortController | null>(null);

  const abortUpload = useCallback(() => {
    inflight.current?.abort();
    inflight.current = null;
  }, []);
  useEffect(() => abortUpload, [abortUpload]);

  const releasePhoto = useCallback(() => {
    if (thumbRef.current) URL.revokeObjectURL(thumbRef.current);
    thumbRef.current = null;
    lastPhoto.current = null;
  }, []);
  useEffect(() => releasePhoto, [releasePhoto]);

  async function send(blob: Blob, url: string, mine: number) {
    setPhase({ kind: "reading", thumbUrl: url });
    abortUpload();
    const controller = new AbortController();
    inflight.current = controller;
    const response = await uploadLabelPhoto(blob, controller.signal);
    if (inflight.current === controller) inflight.current = null;
    if (mine !== seq.current || (!response.ok && response.code === "aborted")) return;
    refresh();
    if (response.ok) setPhase({ kind: "review", thumbUrl: url, result: response.result, readId: mine });
    else if (response.code === "network") {
      setPhase({ kind: "error", thumbUrl: url, code: "network", message: response.message || READER_ERRORS.network.fallback });
    } else setPhase({ kind: "error", thumbUrl: url, code: response.code, message: response.message });
  }

  async function read(file: File) {
    const mine = ++seq.current;
    releasePhoto();
    setPhase({ kind: "preparing" });
    const shrunk = await downscaleLabelPhoto(file);
    if (mine !== seq.current) return;
    if (!shrunk.ok) {
      const code = shrunk.reason === "decode" ? "decode" : "too_large";
      setPhase({ kind: "error", thumbUrl: null, code, message: READER_ERRORS[code].fallback });
      return;
    }
    const url = URL.createObjectURL(shrunk.blob);
    thumbRef.current = url;
    lastPhoto.current = { blob: shrunk.blob, url };
    await send(shrunk.blob, url, mine);
  }

  function handleFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    // Reset so choosing the same photo again still fires a change.
    event.target.value = "";
    if (file) void read(file);
  }

  function retry() {
    const photo = lastPhoto.current;
    if (photo) void send(photo.blob, photo.url, ++seq.current);
  }

  function close() {
    seq.current++;
    // Stops waiting and frees the page; the read itself still finishes (and is logged) on the server.
    abortUpload();
    setPhase({ kind: "idle" });
    releasePhoto();
  }

  function confirm(confirmed: LabelConfirmed) {
    close();
    onConfirm(confirmed);
  }

  const off = disabled || block !== null;
  const reasonId = `${useId().replace(/[^a-zA-Z0-9_-]/g, "")}-reason`;

  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)} data-testid="label-photo" {...KEEP_DIALOG_EVENTS_HERE}>
      <div className="flex flex-wrap gap-2">
        <Button
          variant={variant}
          className="min-h-12 flex-1 sm:min-h-11 sm:flex-none"
          disabled={off}
          aria-describedby={block ? reasonId : undefined}
          onClick={() => cameraRef.current?.click()}
          data-testid="label-photo-button"
        >
          <Camera className="size-4" aria-hidden="true" />
          {label}
        </Button>
        {showLibrary ? (
          <Button
            variant="ghost"
            className="min-h-12 sm:min-h-11"
            disabled={off}
            aria-describedby={block ? reasonId : undefined}
            onClick={() => libraryRef.current?.click()}
            data-testid="label-photo-library"
          >
            <ImageIcon className="size-4" aria-hidden="true" />
            Choose a photo
          </Button>
        ) : null}
      </div>
      {block ? (
        <p id={reasonId} className="muted text-xs leading-relaxed" data-testid="label-photo-reason">
          {block.reason}{" "}
          <Link href={LABEL_PHOTO_SETTINGS_HREF} className="link inline-flex min-h-11 items-center lg:min-h-0">
            Settings
          </Link>
        </p>
      ) : null}
      {/* No name: these never submit with a form the button sits in. */}
      <input
        ref={cameraRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={handleFile}
        data-testid="label-photo-input"
      />
      <input
        ref={libraryRef}
        type="file"
        accept="image/*"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={handleFile}
        data-testid="label-photo-library-input"
      />
      <LabelReviewSheet
        phase={phase}
        onClose={close}
        onFile={(file) => void read(file)}
        onRetry={retry}
        onConfirm={confirm}
        materialize={materialize}
        scannedCode={scannedCode}
        description={reviewDescription}
      />
    </div>
  );
}
