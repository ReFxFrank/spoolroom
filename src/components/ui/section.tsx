import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { useId, type ComponentProps, type ReactNode } from "react";
import { cn } from "@/lib/utils";

type SectionProps = {
  title: ReactNode;
  /** How many there are, quietly after the title. */
  count?: number;
  /** On the right: a <MoreLink>, a small button, a total. */
  action?: ReactNode;
  /** A line under the title, when it needs one. */
  description?: ReactNode;
} & Omit<ComponentProps<"section">, "title">;

/**
 * A part of a page: a heading and what belongs to it, straight on the ground. No panel: a panel
 * (`Card`) is for a form or something that has to stand apart. Sections are set apart by space
 * alone (`gap-9` between them).
 */
export function Section({ title, count, action, description, className, children, ...props }: SectionProps) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={cn("min-w-0", className)} {...props}>
      <div className="section-head">
        <div className="flex min-w-0 items-baseline gap-2">
          <h2 id={id} className="section-title">
            {title}
          </h2>
          {count !== undefined ? <span className="section-count">{count}</span> : null}
        </div>
        {action}
      </div>
      {description ? <p className="caption -mt-1 mb-3">{description}</p> : null}
      {children}
    </section>
  );
}

/** "All spools ›" at the end of a section's heading. */
export function MoreLink({ className, children, ...props }: ComponentProps<typeof Link>) {
  return (
    <Link className={cn("more-link", className)} {...props}>
      {children}
      <ChevronRight className="row-chevron" aria-hidden="true" />
    </Link>
  );
}
