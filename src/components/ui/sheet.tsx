"use client";

import { X } from "lucide-react";
import { useEffect, useId, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { movePull, pullCloses, pullOffset, startPull, type Pull } from "./sheet-logic";

type SheetContent = {
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  /** Sticky action row (e.g. Cancel + primary). Safe-area padded on phones. */
  footer?: ReactNode;
};

type SheetProps = SheetContent & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  className?: string;
};

/** A closing sheet is off the screen after --dur (240 ms); its content goes a little later. */
const LEAVE_MS = 320;

/**
 * Bottom sheet on phones, centered dialog on md+. Built on a native modal
 * <dialog> (showModal), so focus is trapped and the page behind is inert.
 * Esc, the close button, a tap on the backdrop and pulling it down by its top all
 * close it; focus goes back to whatever opened it.
 *
 *   const [open, setOpen] = useState(false);
 *   <Button onClick={() => setOpen(true)}>Weigh</Button>
 *   <Sheet open={open} onOpenChange={setOpen} title="Weigh spool" footer={<SubmitButton form="weigh">Save</SubmitButton>}>
 *     <form id="weigh" action={…}>…</form>
 *   </Sheet>
 */
export function Sheet({ open, onOpenChange, title, description, children, footer, className }: SheetProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const pressStartedOnBackdrop = useRef(false);
  const pull = useRef<{ pointer: number; at: Pull } | null>(null);
  const id = useId();
  const titleId = `${id}-title`;
  const descId = `${id}-desc`;

  // Many callers drop the content in the same moment they close the sheet. It keeps what it showed
  // last until it has slid away, so it never leaves as an empty box.
  const [last, setLast] = useState<SheetContent>({ title, description, children, footer });
  const [wasOpen, setWasOpen] = useState(open);
  const [leaving, setLeaving] = useState(false);
  if (wasOpen !== open) {
    setWasOpen(open);
    setLeaving(!open);
  }
  if (open && (last.title !== title || last.description !== description || last.children !== children || last.footer !== footer)) {
    setLast({ title, description, children, footer });
  }
  const shown: SheetContent = leaving && !open ? last : { title, description, children, footer };

  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => setLeaving(false), LEAVE_MS);
    return () => clearTimeout(timer);
  }, [leaving]);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      dialog.style.removeProperty("--pull");
      dialog.showModal();
      const body = dialog.querySelector(".sheet-body");
      if (body) body.scrollTop = 0; // not where it was left last time
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Close if unmounted while open, so the page doesn't stay inert.
  useEffect(() => {
    const dialog = ref.current;
    return () => {
      if (dialog?.open) dialog.close();
    };
  }, []);

  function handleClose() {
    // The close event comes a moment later. If the sheet is open again by then (closed and opened
    // in one go, or React's double mount in development), it belongs to the time before.
    if (ref.current?.open) return;
    const target = returnFocusRef.current;
    returnFocusRef.current = null;
    if (target?.isConnected) target.focus({ preventScroll: true });
    if (open) onOpenChange(false);
  }

  // Backdrop clicks land on the <dialog> element itself (the panel fills it).
  // Require the press to start there too, so a text selection dragged out of
  // the panel doesn't close it.
  function handlePointerDown(event: PointerEvent<HTMLDialogElement>) {
    pressStartedOnBackdrop.current = event.target === event.currentTarget;
  }

  function handleClick(event: MouseEvent<HTMLDialogElement>) {
    if (event.target === event.currentTarget && pressStartedOnBackdrop.current) onOpenChange(false);
    pressStartedOnBackdrop.current = false;
  }

  // The top of a bottom sheet (handle and title) follows the finger down. The offset goes straight
  // to a CSS variable: no render per move.
  function handlePullStart(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0 || (event.target as Element).closest("button, a, input")) return;
    if (window.matchMedia("(min-width: 48rem)").matches) return; // a dialog in the middle there
    pull.current = { pointer: event.pointerId, at: startPull(event.clientY, event.timeStamp) };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function handlePullMove(event: PointerEvent<HTMLDivElement>) {
    const dialog = ref.current;
    if (!dialog || pull.current?.pointer !== event.pointerId) return;
    pull.current.at = movePull(pull.current.at, event.clientY, event.timeStamp);
    dialog.dataset.pulling = "";
    dialog.style.setProperty("--pull", `${pullOffset(pull.current.at)}px`);
  }

  function handlePullEnd(event: PointerEvent<HTMLDivElement>) {
    const dialog = ref.current;
    if (!dialog || pull.current?.pointer !== event.pointerId) return;
    const closes = event.type === "pointerup" && pullCloses(pull.current.at, dialog.offsetHeight, event.timeStamp);
    pull.current = null;
    // From here CSS takes over: down and out if it closes, else back up.
    delete dialog.dataset.pulling;
    dialog.style.setProperty("--pull", "0px");
    if (closes) onOpenChange(false);
  }

  return (
    <dialog
      ref={ref}
      className={cn("sheet", className)}
      aria-labelledby={titleId}
      aria-describedby={shown.description ? descId : undefined}
      onClose={handleClose}
      onPointerDown={handlePointerDown}
      onClick={handleClick}
    >
      <div className="sheet-panel">
        <div
          className="sheet-grip"
          onPointerDown={handlePullStart}
          onPointerMove={handlePullMove}
          onPointerUp={handlePullEnd}
          onPointerCancel={handlePullEnd}
        >
          <div className="sheet-handle" aria-hidden="true" />
          <header className="flex items-start justify-between gap-3 px-5 pt-2 pb-3 md:pt-4">
            <div className="min-w-0 pt-2">
              <h2 id={titleId} className="headline text-balance">
                {shown.title}
              </h2>
              {shown.description ? (
                <p id={descId} className="caption mt-1 text-pretty">
                  {shown.description}
                </p>
              ) : null}
            </div>
            <button
              type="button"
              className="btn btn-ghost -mr-3 w-11 shrink-0 px-0 lg:-mr-2 lg:w-10"
              aria-label="Close"
              onClick={() => onOpenChange(false)}
            >
              <X className="size-[1.375rem]" strokeWidth={1.75} aria-hidden="true" />
            </button>
          </header>
        </div>
        <div className="sheet-body">{shown.children}</div>
        {shown.footer ? <footer className="sheet-footer">{shown.footer}</footer> : null}
      </div>
    </dialog>
  );
}
