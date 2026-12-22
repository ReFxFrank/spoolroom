import { ChevronRight } from "lucide-react";
import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { GlideList } from "@/components/motion/glide-list";
import { cn } from "@/lib/utils";

/**
 * A list straight on the page: rows divided by hairlines, no boxes. The first line is there too,
 * so a list under a heading reads as one block; `closed` adds one under the last row. `glide` is
 * for a list that changes while it is looked at: the rows glide to their new places.
 *
 *   <Rows aria-label="Needs you">
 *     <Row title="S-0066 may run out around 70 %" sub="Basement P2S, slot 2" hot href="/printers"
 *       action={<Link className={buttonVariants()} href="…">Swap</Link>} />
 *   </Rows>
 */
export function Rows({ closed = false, glide = false, className, ...props }: ComponentProps<"ul"> & { closed?: boolean; glide?: boolean }) {
  const List = glide ? GlideList : "ul";
  return <List className={cn("rows", closed && "rows-closed", className)} {...props} />;
}

type RowProps = {
  /** Picture, swatch or icon. Decorative: the title says what it is. */
  leading?: ReactNode;
  title: ReactNode;
  /** The line under it. */
  sub?: ReactNode;
  /** The sub line is about trouble: orange-red. */
  hot?: boolean;
  /** On the right: a number or a state, with an optional line under it. */
  value?: ReactNode;
  valueSub?: ReactNode;
  /** The row leads somewhere: a link with a chevron. */
  href?: string;
  prefetch?: ComponentProps<typeof Link>["prefetch"];
  /** One button or link of its own, beside the row's link, never inside it. */
  action?: ReactNode;
  /** Something of the row's own under it, full width (a bar, a form). */
  children?: ReactNode;
} & Omit<ComponentProps<"li">, "title" | "value">;

export function Row({ leading, title, sub, hot, value, valueSub, href, prefetch, action, children, className, ...props }: RowProps) {
  const inside = (
    <>
      {leading}
      <span className="row-text">
        <span className="row-title">{title}</span>
        {sub ? (
          <span className="row-sub" data-hot={hot || undefined}>
            {sub}
          </span>
        ) : null}
      </span>
      {value !== undefined && value !== null ? (
        <span className="row-value">
          {value}
          {valueSub ? <span className="row-sub">{valueSub}</span> : null}
        </span>
      ) : null}
      {href && !action ? <ChevronRight className="row-chevron" aria-hidden="true" /> : null}
    </>
  );
  return (
    <li className={className} {...props}>
      <div className="row">
        {href ? (
          <Link href={href} prefetch={prefetch} className="row-main">
            {inside}
          </Link>
        ) : (
          <div className="row-main">{inside}</div>
        )}
        {action ? <div className="row-action">{action}</div> : null}
      </div>
      {children}
    </li>
  );
}
