"use client";

import { useEffect, useSyncExternalStore } from "react";
import { cn } from "@/lib/utils";
import { getBadgeSnapshot, getServerBadgeSnapshot, requestBadgeRefresh, subscribeBadge, type BadgeState } from "./alert-badge-store";

/*
 * The in-app alert badge (Phase 6) on the Shopping tab and sidebar link: the number of open alerts
 * nobody has seen yet. The shell is static, so the count is fetched in the browser (./alert-badge-store.ts).
 */

export function useAlertBadge(): BadgeState {
  return useSyncExternalStore(subscribeBadge, getBadgeSnapshot, getServerBadgeSnapshot);
}

/** Refetches the badge whenever `pathname` changes (rendered by the nav, which knows the path). */
export function BadgeRefresher({ pathname }: { pathname: string | null }) {
  useEffect(() => {
    requestBadgeRefresh();
  }, [pathname]);
  return null;
}

/** The count bubble; renders nothing at 0. `placement` "icon" sits on the tab icon's corner. */
export function NavBadge({ placement = "inline", className }: { placement?: "icon" | "inline"; className?: string }) {
  const { alerts } = useAlertBadge();
  if (alerts <= 0) return null;
  const text = alerts > 99 ? "99+" : String(alerts);
  return (
    <span
      data-testid="nav-badge"
      className={cn(
        "inline-flex min-w-[1.125rem] items-center justify-center rounded-full bg-hotend px-1 text-[0.6875rem] leading-[1.125rem] font-semibold text-on-hotend tabular",
        placement === "icon" ? "absolute -top-1.5 -right-3" : "ml-auto",
        className,
      )}
    >
      {text}
      <span className="sr-only"> new alert{alerts === 1 ? "" : "s"}</span>
    </span>
  );
}
