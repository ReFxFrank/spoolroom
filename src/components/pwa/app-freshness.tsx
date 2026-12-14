"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import {
  fullLoadTarget,
  shouldCheckForUpdate,
  shouldRefreshData,
  shouldReloadForUpdate,
  type PageCalm,
} from "@/lib/pwa/freshness";

/*
 * Keeps open screens current without a manual refresh (rules: src/lib/pwa/freshness.ts).
 * <AppUpdater> (root layout) reloads into a new deploy at a safe moment; <FreshScreen> (signed-in
 * shell) re-renders the screen's data on return and while idle. Both render nothing.
 */

const TICK_MS = 15_000;

/** Page activity shared by both components (one listener set per tab). */
const activity = {
  started: false,
  lastInputAt: Date.now(),
  /** The path something was typed on; "edited" holds only while that page is still open. */
  editedPath: null as string | null,
  hiddenAt: null as number | null,
};

function startActivityTracking() {
  if (activity.started || typeof document === "undefined") return;
  activity.started = true;
  const touch = () => {
    activity.lastInputAt = Date.now();
  };
  for (const type of ["pointerdown", "keydown", "wheel", "touchstart", "scroll"]) {
    window.addEventListener(type, touch, { capture: true, passive: true });
  }
  const edited = (event: Event) => {
    // Typing or ticking inside a form or field counts; it ends with a full load or another page.
    if (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable]")) {
      activity.editedPath = location.pathname;
    }
  };
  document.addEventListener("input", edited, { capture: true });
  document.addEventListener("change", edited, { capture: true });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") activity.hiddenAt = Date.now();
  });
}

function pageCalm(): PageCalm {
  const active = document.activeElement;
  const fieldFocused =
    active instanceof HTMLElement &&
    (active.isContentEditable ||
      active instanceof HTMLTextAreaElement ||
      active instanceof HTMLSelectElement ||
      (active instanceof HTMLInputElement && !["button", "submit", "reset", "checkbox", "radio"].includes(active.type)));
  const overlayOpen = document.querySelector('dialog[open], [role="dialog"], [aria-modal="true"]') !== null;
  return { fieldFocused, overlayOpen, edited: activity.editedPath === location.pathname };
}

const online = () => navigator.onLine !== false;
const visible = () => document.visibilityState === "visible";

/**
 * Notices a new deploy (a new service worker took over this page) and reloads into it when nothing
 * can be lost: the next in-app link tap loads in full, coming back to the app reloads, and an idle
 * screen reloads after a minute. Also asks the browser to look for a new worker on return and every
 * few minutes, since an installed app may stay open for days.
 */
export function AppUpdater() {
  useEffect(() => {
    const sw = typeof navigator !== "undefined" ? navigator.serviceWorker : undefined;
    if (!sw) return;
    startActivityTracking();

    // A worker that takes over a page that had none is the first install, not an update; every
    // later takeover in this page's life is.
    let hadController = sw.controller !== null;
    let updateReady = false;
    let lastCheckAt = Date.now();
    let reloading = false;
    /** When the app last came back to the front (an update found by that return's check counts as "return"). */
    let returnedAt = 0;

    const reload = () => {
      if (reloading) return;
      reloading = true;
      location.reload();
    };
    const check = (force: boolean) => {
      const now = Date.now();
      if (!online() || (!force && !shouldCheckForUpdate(now, lastCheckAt))) return;
      lastCheckAt = now;
      void sw.getRegistration().then((reg) => reg?.update()).catch(() => undefined);
    };
    const tryReload = (trigger: "return" | "idle") => {
      if (shouldReloadForUpdate({ updateReady, trigger, calm: pageCalm(), online: online(), now: Date.now(), lastInputAt: activity.lastInputAt })) {
        reload();
      }
    };

    const onControllerChange = () => {
      if (!hadController) {
        hadController = true;
        return;
      }
      updateReady = true;
      document.documentElement.dataset.appUpdate = "ready";
      if (!visible()) return; // reloads on return
      const justReturned = Date.now() - returnedAt < 10_000 && activity.lastInputAt <= returnedAt;
      tryReload(justReturned ? "return" : "idle");
    };
    const onVisibility = () => {
      if (!visible()) return;
      returnedAt = Date.now();
      tryReload("return");
      check(false);
    };
    const onClick = (event: MouseEvent) => {
      if (!updateReady) return;
      const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
      const href = fullLoadTarget(
        {
          button: event.button,
          modifier: event.metaKey || event.ctrlKey || event.shiftKey || event.altKey,
          defaultPrevented: event.defaultPrevented,
          href: anchor instanceof HTMLAnchorElement ? anchor.href : null,
          target: anchor?.getAttribute("target") ?? null,
          download: anchor?.hasAttribute("download") ?? false,
          origin: location.origin,
        },
        location.href,
      );
      if (!href) return;
      event.preventDefault();
      event.stopPropagation();
      reloading = true;
      location.assign(href);
    };

    sw.addEventListener("controllerchange", onControllerChange);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onVisibility);
    // Capture: runs before Next's <Link> handler, so the tap becomes a full page load.
    document.addEventListener("click", onClick, { capture: true });
    const timer = window.setInterval(() => {
      if (!visible()) return;
      check(false);
      tryReload("idle");
    }, TICK_MS);
    return () => {
      sw.removeEventListener("controllerchange", onControllerChange);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onVisibility);
      document.removeEventListener("click", onClick, { capture: true });
      window.clearInterval(timer);
    };
  }, []);

  return null;
}

/**
 * Re-renders the open screen with fresh data (router.refresh keeps typed text and open state):
 * after coming back to the app from 15 s or more away, and every minute while it sits idle on
 * screen. Skipped while a field has focus or a sheet is open, and offline.
 */
export function FreshScreen() {
  const router = useRouter();

  useEffect(() => {
    startActivityTracking();
    let lastRefreshAt = Date.now();
    // Automated browsers (e2e) get no idle refreshes: a re-render mid-step would make tests flaky.
    const idleRefresh = !navigator.webdriver;

    const refresh = () => {
      if (document.documentElement.dataset.appUpdate === "ready") return; // the reload brings fresh data
      lastRefreshAt = Date.now();
      router.refresh();
    };
    const onVisibility = () => {
      if (!visible()) return;
      const now = Date.now();
      const due = shouldRefreshData({
        trigger: "return",
        calm: pageCalm(),
        online: online(),
        now,
        lastInputAt: activity.lastInputAt,
        lastRefreshAt,
        hiddenAt: activity.hiddenAt,
      });
      activity.hiddenAt = null;
      if (due) refresh();
    };
    document.addEventListener("visibilitychange", onVisibility);
    const timer = window.setInterval(() => {
      if (!idleRefresh || !visible()) return;
      const due = shouldRefreshData({
        trigger: "idle",
        calm: pageCalm(),
        online: online(),
        now: Date.now(),
        lastInputAt: activity.lastInputAt,
        lastRefreshAt,
        hiddenAt: null,
      });
      if (due) refresh();
    }, TICK_MS);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.clearInterval(timer);
    };
  }, [router]);

  return null;
}
