import { Suspense, type ReactNode } from "react";
import { AppShell } from "@/components/shell/app-shell";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { requireSession } from "@/lib/auth/session";

/**
 * Authenticated area.
 *
 * Under cacheComponents a cookie read can't be part of the prerendered shell,
 * so the chrome (sidebar / tab bar) renders statically and only the session
 * check plus page content stream in behind <Suspense>. Nothing from a page
 * reaches the browser until requireSession() has passed; without a session it
 * redirects to /login. The proxy also blocks unauthenticated requests before
 * they get here.
 *
 * Layouts don't re-render on client navigation, so pages and Server Actions
 * that read or write data must call requireSession() themselves as well.
 */
export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <AppShell>
      <Suspense fallback={<PageSkeleton />}>
        <SessionGate>{children}</SessionGate>
      </Suspense>
    </AppShell>
  );
}

async function SessionGate({ children }: { children: ReactNode }) {
  await requireSession();
  return <>{children}</>;
}
