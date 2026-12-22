import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/**
 * Button styles built on the global `.btn*` classes from globals.css so
 * plain HTML (auth pages, server forms) and React components look the same.
 * Use `buttonVariants()` to style a `<Link>` or `<a>` as a button.
 */
export const buttonVariants = cva("btn", {
  variants: {
    variant: {
      /** Ink. One per view: the main thing to do here. */
      primary: "btn-primary",
      /** White on the grey page, grey on a white sheet: everything else. */
      secondary: "btn-secondary",
      ghost: "btn-ghost",
      danger: "btn-danger",
    },
    size: {
      default: "",
      /** Compact on desktop only: phones keep the 44px touch target. */
      sm: "min-h-11 px-4 text-[0.875rem] lg:min-h-[2.125rem] lg:px-3.5 lg:text-[0.8125rem]",
      icon: "w-11 px-0 lg:w-10",
      block: "w-full",
    },
  },
  defaultVariants: { variant: "secondary", size: "default" },
});

export type ButtonProps = ComponentProps<"button"> & VariantProps<typeof buttonVariants>;

export function Button({ className, variant, size, type = "button", ...props }: ButtonProps) {
  return <button type={type} className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}
