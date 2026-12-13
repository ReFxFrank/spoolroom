import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

type EmptyStateProps = {
  icon: LucideIcon;
  title: string;
  description?: ReactNode;
  /** One primary action, optionally followed by a quiet secondary link. */
  actions?: ReactNode;
  /** id for the title, so a containing section can be labelled by it. */
  titleId?: string;
  className?: string;
};

export function EmptyState({ icon: Icon, title, description, actions, titleId, className }: EmptyStateProps) {
  return (
    <div className={cn("flex flex-col items-center px-4 py-10 text-center", className)}>
      <div className="mb-4 grid size-12 place-items-center rounded-full bg-sunken text-fg-muted">
        <Icon className="size-[1.375rem]" aria-hidden="true" strokeWidth={1.75} />
      </div>
      <h2 id={titleId} className="text-base font-semibold tracking-[-0.01em] text-fg text-balance">
        {title}
      </h2>
      {description ? <p className="muted mt-1.5 max-w-sm text-sm leading-relaxed text-pretty">{description}</p> : null}
      {actions ? <div className="mt-5 flex flex-col items-center gap-3 sm:flex-row sm:gap-4">{actions}</div> : null}
    </div>
  );
}
