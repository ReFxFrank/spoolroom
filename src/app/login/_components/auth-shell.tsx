import type { ReactNode } from "react";
import { Wordmark } from "@/components/brand-mark";
import { Skeleton } from "@/components/ui/skeleton";

/** Centered card used by /login and /setup. Server component, no runtime data. */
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
    <main className="px-gutter flex min-h-dvh w-full flex-1 flex-col items-center justify-center pt-[max(2.5rem,var(--safe-top))] pb-[max(2.5rem,var(--safe-bottom))]">
      <div className="w-full max-w-sm">
        <div className="flex justify-center">
          <Wordmark />
        </div>
        <section className="surface mt-6 p-6 sm:p-8" aria-labelledby="auth-title">
          <h1 id="auth-title" className="text-2xl font-bold tracking-[-0.02em] text-fg">
            {title}
          </h1>
          {subtitle ? <p className="muted mt-1.5 text-sm leading-relaxed">{subtitle}</p> : null}
          <div className="mt-6">{children}</div>
        </section>
        {footer ? <div className="muted mt-4 text-center text-xs">{footer}</div> : null}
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
