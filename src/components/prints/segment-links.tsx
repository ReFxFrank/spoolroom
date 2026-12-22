import Link from "next/link";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/** A segmented control whose options are pages: links, so it works without JavaScript. */
export function SegmentLinks({ options, className, ...props }: { options: readonly { key: string; label: string; href: string; current: boolean }[] } & Omit<ComponentProps<"nav">, "children">) {
  return (
    <nav className={cn("prints-segments", className)} {...props}>
      {options.map((o) => (
        <Link key={o.key} href={o.href} aria-current={o.current ? "page" : undefined} className="prints-segment">
          {o.label}
        </Link>
      ))}
    </nav>
  );
}
