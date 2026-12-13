import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/** Pulsing placeholder. Use instead of spinners. */
export function Skeleton({ className, ...props }: ComponentProps<"div">) {
  return <div aria-hidden="true" className={cn("skeleton h-4", className)} {...props} />;
}
