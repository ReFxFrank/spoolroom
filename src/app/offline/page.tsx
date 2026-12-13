import { WifiOff } from "lucide-react";
import type { Metadata } from "next";
import { Wordmark } from "@/components/brand-mark";
import { buttonVariants } from "@/components/ui/button";

export const metadata: Metadata = { title: "Offline" };

/**
 * Precached by the service worker and served when a page navigation fails
 * with no cached copy. Fully static, no auth, no data.
 */
export default function OfflinePage() {
  return (
    <main className="px-gutter grid min-h-dvh place-items-center pt-[max(2.5rem,var(--safe-top))] pb-[max(2.5rem,var(--safe-bottom))]">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex justify-center">
          <Wordmark />
        </div>
        <div className="surface p-6 text-center sm:p-8">
          <div className="mx-auto mb-4 grid size-12 place-items-center rounded-full bg-sunken text-fg-muted">
            <WifiOff className="size-[1.375rem]" aria-hidden="true" strokeWidth={1.75} />
          </div>
          <h1 className="text-xl font-semibold tracking-[-0.015em] text-fg">You&rsquo;re offline</h1>
          <p className="muted mt-2 text-sm leading-relaxed">
            Spoolroom needs a connection to show your spools. Reconnect and try again.
          </p>
          {/* Deliberately a full document navigation, not <Link>: it goes back
              through the service worker and retries the network (works without JS). */}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a href="/" className={`${buttonVariants({ variant: "primary", size: "block" })} mt-6`}>
            Try again
          </a>
        </div>
      </div>
    </main>
  );
}
