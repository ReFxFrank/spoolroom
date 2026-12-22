import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/** A quiet panel: one tone above the page, no border, no shadow. Lists use `.rows` instead. */
export function Card({ className, ...props }: ComponentProps<"section">) {
  return <section className={cn("surface p-5", className)} {...props} />;
}

export function CardHeader({ className, ...props }: ComponentProps<"header">) {
  return <header className={cn("mb-3 flex items-center justify-between gap-3", className)} {...props} />;
}

export function CardTitle({ className, ...props }: ComponentProps<"h2">) {
  return <h2 className={cn("section-title", className)} {...props} />;
}

/** Inset module inside a Card. */
export function CardInset({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("surface-raised p-3", className)} {...props} />;
}
