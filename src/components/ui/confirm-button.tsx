"use client";

import { useEffect, useState, type ComponentProps, type MouseEvent, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type ConfirmButtonProps = Omit<ComponentProps<"button">, "onClick" | "formAction" | "type"> & {
  children: ReactNode;
  /** Label after the first tap. Default "Tap again to confirm". */
  confirmLabel?: ReactNode;
  /** Run on the confirming tap (client-side). */
  onConfirm?: () => void;
  /** Server Action (or URL) submitted by the confirming tap. Must sit inside a <form>. */
  formAction?: ComponentProps<"button">["formAction"];
  /** Submit the surrounding form on confirm (when the form's own action should run). */
  submit?: boolean;
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "default" | "sm" | "block";
  /** How long the armed state lasts. Default 4000 ms. */
  timeoutMs?: number;
  pendingLabel?: ReactNode;
};

/**
 * Two-step inline confirm for destructive or irreversible actions (delete,
 * archive, restore). First tap arms it and swaps the label; a second tap
 * within 4 s confirms. Losing focus or waiting disarms it. No window.confirm.
 *
 *   <form action={deleteBrand}>
 *     <input type="hidden" name="id" value={brand.id} />
 *     <ConfirmButton submit confirmLabel="Tap again to delete">Delete brand</ConfirmButton>
 *   </form>
 *   <ConfirmButton onConfirm={() => remove(id)}>Remove</ConfirmButton>
 */
export function ConfirmButton({
  children,
  confirmLabel = "Tap again to confirm",
  onConfirm,
  formAction,
  submit,
  variant = "danger",
  size,
  timeoutMs = 4000,
  pendingLabel = "Working…",
  className,
  disabled,
  onBlur,
  ...props
}: ConfirmButtonProps) {
  const [armed, setArmed] = useState(false);
  const { pending } = useFormStatus();
  const submits = submit || formAction !== undefined;

  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), timeoutMs);
    return () => clearTimeout(timer);
  }, [armed, timeoutMs]);

  function handleClick(event: MouseEvent<HTMLButtonElement>) {
    if (!armed) {
      event.preventDefault();
      setArmed(true);
      return;
    }
    setArmed(false);
    onConfirm?.();
    // When submitting, the default action (form submit) proceeds.
  }

  return (
    <button
      type={submits ? "submit" : "button"}
      formAction={formAction}
      {...props}
      disabled={disabled || pending}
      data-armed={armed || undefined}
      onClick={handleClick}
      onBlur={(e) => {
        setArmed(false);
        onBlur?.(e);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && armed) {
          e.preventDefault();
          setArmed(false);
        }
      }}
      className={cn(buttonVariants({ variant, size }), armed && "confirm-armed", className)}
    >
      <span aria-live="polite" className="inline-flex items-center justify-center gap-2">
        {pending ? pendingLabel : armed ? confirmLabel : children}
      </span>
    </button>
  );
}
