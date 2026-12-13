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
      /** Hot-end orange. One per view: the main thing to do here. */
      primary: "btn-primary",
      /** Bordered neutral button for everything else. */
      secondary: "btn-secondary",
      ghost: "btn-ghost",
      danger: "btn-danger",
    },
    size: {
      default: "",
      /** Compact on desktop only: phones keep the 44px touch target. */
      sm: "min-h-11 px-3 text-[0.8125rem] lg:min-h-8",
      icon: "w-11 px-0 lg:w-9",
      block: "w-full",
    },
  },
  defaultVariants: { variant: "secondary", size: "default" },
});

export type ButtonProps = ComponentProps<"button"> & VariantProps<typeof buttonVariants>;

export function Button({ className, variant, size, type = "button", ...props }: ButtonProps) {
  return <button type={type} className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}
