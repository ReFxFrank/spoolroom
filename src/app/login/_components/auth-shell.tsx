import type { ReactNode } from "react";
import { Wordmark } from "@/components/brand-mark";
import { Sketch } from "@/components/studio/sketch";
import { Skeleton } from "@/components/ui/skeleton";

const ORNAMENT_HEX = "#E0672F";

/**
 * The signed-out pages: a drawn spool and the form on the ground. Server component, no runtime
 * data; the spool is an ornament, so its color claims no name.
 */
export function AuthShell({
  title,
  subtitle,
  children,
  footer,
}: {
  title: string;
  subtitle?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <main className="orders-door px-gutter">
      <Wordmark />
      <div className="orders-door-art" aria-hidden="true">
        <div className="orders-door-spool">
          <Sketch scene={{ kind: "spool", hexes: [ORNAMENT_HEX], fill: 0.82, yaw: 0.85, zoom: 2.9 }} />
        </div>
      </div>
      <div className="orders-door-main">
        <section aria-labelledby="auth-title">
          <h1 id="auth-title" className="page-title">
            {title}
          </h1>
          {subtitle ? <p className="muted mt-2 text-[0.9375rem] leading-relaxed">{subtitle}</p> : null}
          <div className="mt-6">{children}</div>
        </section>
        {footer ? <div className="muted mt-4 text-xs">{footer}</div> : null}
      </div>
    </main>
  );
}

/** Placeholder while the request-time part of an auth page streams in. */
export function AuthFormSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading">
      <Skeleton className="h-11 rounded-[0.625rem]" />
      <Skeleton className="h-4 w-24" />
      <Skeleton className="h-11 rounded-[0.625rem]" />
      <Skeleton className="h-11 rounded-[0.625rem]" />
    </div>
  );
}
