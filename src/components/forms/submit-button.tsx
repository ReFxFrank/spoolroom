"use client";

import type { ComponentProps, ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type SubmitButtonProps = Omit<ComponentProps<"button">, "type"> & {
  children: ReactNode;
  /** Label while the form is submitting. Default "Saving…". */
  pendingLabel?: ReactNode;
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "default" | "sm" | "block";
};

/**
 * Submit button for a <form action={…}>. Disabled with a text label (no
 * spinner) while the form is pending, so double taps can't submit twice.
 *
 *   <SubmitButton pendingLabel="Adding…">Add 3 spools</SubmitButton>
 */
export function SubmitButton({
  children,
  pendingLabel = "Saving…",
  variant = "primary",
  size,
  className,
  disabled,
  ...props
}: SubmitButtonProps) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      {...props}
      disabled={disabled || pending}
      aria-disabled={disabled || pending || undefined}
      className={cn(buttonVariants({ variant, size }), className)}
    >
      {pending ? pendingLabel : children}
    </button>
  );
}
