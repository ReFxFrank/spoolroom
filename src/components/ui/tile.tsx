import type { LucideIcon } from "lucide-react";
import Link from "next/link";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/** Two to four equal choices next to each other, each an icon over its word. */
export function Tiles({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("tiles", className)} {...props} />;
}

export function Tile({ icon: Icon, children, className, type = "button", ...props }: ComponentProps<"button"> & { icon: LucideIcon }) {
  return (
    <button type={type} className={cn("tile press", className)} {...props}>
      <Icon className="size-[1.375rem]" aria-hidden="true" strokeWidth={1.75} />
      {children}
    </button>
  );
}

export function TileLink({ icon: Icon, children, className, ...props }: ComponentProps<typeof Link> & { icon: LucideIcon }) {
  return (
    <Link className={cn("tile press", className)} {...props}>
      <Icon className="size-[1.375rem]" aria-hidden="true" strokeWidth={1.75} />
      {children}
    </Link>
  );
}
