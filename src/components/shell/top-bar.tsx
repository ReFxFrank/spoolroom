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
 * - the bar is part of the page until something scrolls under it, then a hairline appears;
 * - once the page's large title scrolls under the bar, a small centered
 *   title comes up so you always know where you are (Home keeps its wordmark).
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

type BarState = {
  /** Something has scrolled under the bar. */
  scrolled: boolean;
  /** The page's h1 is hidden under the bar. */
  collapsed: boolean;
  /** Its text. Kept while the title fades out, so it never leaves empty-handed. */
  title: string;
};

const AT_REST: BarState = { scrolled: false, collapsed: false, title: "" };

function useBarState(pathname: string | null): BarState {
  const [state, setState] = useState<BarState>(AT_REST);

  useEffect(() => {
    if (pathname === null) return;
    let frame = 0;
    const check = () => {
      frame = 0;
      const bar = document.querySelector<HTMLElement>("[data-topbar]");
      const h1 = visiblePageHeading();
      const shown = bar !== null && bar.offsetParent !== null;
      const scrolled = shown && window.scrollY > 4;
      const collapsed = shown && h1 !== null && h1.getBoundingClientRect().bottom <= bar.getBoundingClientRect().bottom;
      const text = collapsed ? (h1.textContent?.trim() ?? "") : null;
      setState((prev) => {
        const title = text ?? prev.title;
        return prev.scrolled === scrolled && prev.collapsed === collapsed && prev.title === title ? prev : { scrolled, collapsed, title };
      });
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

  return state;
}

export function TopBarLeadingView({ pathname }: { pathname: string | null }) {
  const back = backFor(pathname);
  const bar = useBarState(pathname);
  const showTitle = bar.collapsed && pathname !== "/";

  return (
    <>
      {back ? (
        <Link href={back.href} className="press -ml-2.5 flex min-h-11 items-center gap-0.5 rounded-full pr-3 text-base font-semibold text-fg">
          <ChevronLeft className="size-6" aria-hidden="true" strokeWidth={2} />
          <span className="sr-only">Back to </span>
          {back.label}
        </Link>
      ) : (
        <Link
          href="/"
          aria-label="Spoolroom home"
          tabIndex={showTitle ? -1 : undefined}
          className={cn(
            "-ml-1 flex min-h-11 items-center rounded-full px-1 transition-opacity duration-[var(--dur)] ease-studio",
            showTitle && "pointer-events-none opacity-0",
          )}
        >
          <Wordmark />
        </Link>
      )}
      {/* Visual duplicate of the page h1: hidden from assistive tech. With very large text there is no room for it, so it goes. */}
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute left-1/2 max-w-[min(100%-16.5rem,max(0px,(100%-16rem)*999))] -translate-x-1/2 truncate text-base font-[640] tracking-[-0.01em] text-fg transition-[opacity,translate] duration-[var(--dur)] ease-studio",
          showTitle ? "translate-y-0 opacity-100" : "translate-y-1.5 opacity-0",
        )}
      >
        {bar.title}
      </span>
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute inset-x-0 bottom-0 h-px bg-line transition-opacity duration-[var(--dur)] ease-studio",
          bar.scrolled ? "opacity-100" : "opacity-0",
        )}
      />
    </>
  );
}

export function TopBarLeading() {
  return <TopBarLeadingView pathname={usePathname()} />;
}
