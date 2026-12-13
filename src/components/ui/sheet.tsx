"use client";

import { X } from "lucide-react";
import { useEffect, useId, useRef, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";

type SheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  /** Sticky action row (e.g. Cancel + primary). Safe-area padded on phones. */
  footer?: ReactNode;
  className?: string;
};

/**
 * Bottom sheet on phones, centered dialog on md+. Built on a native modal
 * <dialog> (showModal), so focus is trapped and the page behind is inert.
 * Esc, the close button and a tap on the backdrop all close it; focus goes
 * back to whatever opened it.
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
  const id = useId();
  const titleId = `${id}-title`;
  const descId = `${id}-desc`;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      dialog.showModal();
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

  return (
    <dialog
      ref={ref}
      className={cn("sheet", className)}
      aria-labelledby={titleId}
      aria-describedby={description ? descId : undefined}
      onClose={handleClose}
      onPointerDown={handlePointerDown}
      onClick={handleClick}
    >
      <div className="sheet-panel">
        <div className="sheet-handle" aria-hidden="true" />
        <header className="flex items-start justify-between gap-3 px-5 pt-3 pb-3 md:pt-5">
          <div className="min-w-0 pt-2">
            <h2 id={titleId} className="text-lg leading-6 font-semibold tracking-[-0.012em] text-fg">
              {title}
            </h2>
            {description ? (
              <p id={descId} className="muted mt-1 text-sm">
                {description}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            className="btn btn-ghost -mr-2.5 w-11 shrink-0 px-0 lg:w-9"
            aria-label="Close"
            onClick={() => onOpenChange(false)}
          >
            <X className="size-5" aria-hidden="true" />
          </button>
        </header>
        <div className="sheet-body">{children}</div>
        {footer ? <footer className="sheet-footer">{footer}</footer> : null}
      </div>
    </dialog>
  );
}
