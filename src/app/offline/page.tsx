import type { Metadata } from "next";
import { Wordmark } from "@/components/brand-mark";
import { Sketch } from "@/components/studio/sketch";
import { buttonVariants } from "@/components/ui/button";

export const metadata: Metadata = { title: "Offline" };

/** A spool without a color of anyone's. */
const GREY_HEX = "#8A8D8F";

/**
 * Precached by the service worker and served when a page navigation fails
 * with no cached copy. Fully static, no auth, no data.
 */
export default function OfflinePage() {
  return (
    <main className="orders-door px-gutter">
      <Wordmark />
      <div className="orders-door-art" aria-hidden="true">
        <div className="orders-door-spool">
          <Sketch scene={{ kind: "spool", hexes: [GREY_HEX], fill: 0.82, yaw: 0.85, zoom: 2.9 }} />
        </div>
      </div>
      <div className="orders-door-main">
        <h1 className="page-title">No connection</h1>
        <p className="mt-2 text-fg-2">
          SPOOLROOM needs a connection for this screen. Screens opened before on this device, such as Home, Inventory and
          Shopping, may still open, and weigh-ins and moves made there sync later.
        </p>
        {/* Deliberately a full document navigation, not <Link>: it goes back
            through the service worker and retries the network (works without JS). */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/" className={`${buttonVariants({ variant: "primary", size: "block" })} mt-6`}>
          Try again
        </a>
      </div>
    </main>
  );
}
