"use client";

import { ChevronLeft } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Wordmark } from "@/components/brand-mark";
import { cn } from "@/lib/utils";
import { backFor } from "./nav-items";

/*
 * Leading side of the phone top bar (iOS navigation bar pattern):
 * - top-level screens show the wordmark; sub-screens show a back link
 *   ("‹ More", "‹ Inventory") that stays visible while scrolling;
 * - once the page's large title scrolls under the bar, a small centered
 *   title fades in so you always know where you are.
 * `usePathname` can suspend, so the shell renders `TopBarLeadingView` with
 * pathname = null (wordmark only) as the Suspense fallback.
 */

/**
 * The page's visible h1. The router keeps recently visited routes mounted but hidden
 * (display: none), so `#main h1` can match a heading of another page; those have no layout box.
 */
function visiblePageHeading(): HTMLElement | null {
  for (const h1 of document.querySelectorAll<HTMLElement>("#main h1")) {
    if (h1.getClientRects().length > 0) return h1;
  }
  return null;
}

/** Text of the page's h1 while it is hidden under the top bar, else null. */
function useCollapsedTitle(pathname: string | null): string | null {
  const [title, setTitle] = useState<string | null>(null);

  useEffect(() => {
    if (pathname === null) return;
    let frame = 0;
    const check = () => {
      frame = 0;
      const bar = document.querySelector<HTMLElement>("[data-topbar]");
      const h1 = visiblePageHeading();
      if (!bar || !h1 || bar.offsetParent === null) {
        setTitle(null);
        return;
      }
      const hidden = h1.getBoundingClientRect().bottom <= bar.getBoundingClientRect().bottom;
      setTitle(hidden ? (h1.textContent?.trim() ?? null) : null);
    };
    const schedule = () => {
      if (frame === 0) frame = requestAnimationFrame(check);
    };
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    // The new page often streams in (Suspense) after the pathname changes: re-check when the
    // content of #main changes, not only on navigation and scroll.
    const observer = new MutationObserver(schedule);
    const main = document.getElementById("main");
    if (main) observer.observe(main, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "hidden"] });
    schedule();
    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [pathname]);

  return title;
}

export function TopBarLeadingView({ pathname }: { pathname: string | null }) {
  const back = backFor(pathname);
  const title = useCollapsedTitle(pathname);
  const showTitle = title !== null;

  return (
    <>
      {back ? (
        <Link
          href={back.href}
          className="-ml-2 flex min-h-11 items-center gap-0.5 rounded-md pr-2 text-[1.0625rem] font-medium text-hotend-text"
        >
          <ChevronLeft className="size-6" aria-hidden="true" strokeWidth={2.2} />
          <span className="sr-only">Back to </span>
          {back.label}
        </Link>
      ) : (
        <Link
          href="/"
          aria-label="Spoolroom home"
          tabIndex={showTitle ? -1 : undefined}
          className={cn(
            "-ml-1 flex min-h-11 items-center rounded-md px-1 transition-opacity duration-150 ease-out",
            showTitle && "pointer-events-none opacity-0",
          )}
        >
          <Wordmark />
        </Link>
      )}
      {/* Visual duplicate of the page h1: hidden from assistive tech. */}
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute left-1/2 max-w-[calc(100%-12rem)] -translate-x-1/2 truncate text-[1.0625rem] font-semibold tracking-[-0.01em] text-fg transition-opacity duration-150 ease-out",
          showTitle ? "opacity-100" : "opacity-0",
        )}
      >
        {title}
      </span>
    </>
  );
}

export function TopBarLeading() {
  return <TopBarLeadingView pathname={usePathname()} />;
}
