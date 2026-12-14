/**
 * Keeping open screens current without a manual refresh (pure, client-safe decisions).
 *
 * Two jobs, used by src/components/pwa/app-freshness.tsx:
 * - A new deploy: the service worker (skipWaiting + clientsClaim, src/app/sw.ts) takes over the
 *   open page, but the page still runs the old build's code. Once that happens the page reloads
 *   itself, but only at a moment that can't lose anything: the next tap on an in-app link (that one
 *   navigation becomes a full page load), coming back to the app, or sitting idle on screen. Never
 *   while a field has focus, a sheet or dialog is open, or something was typed on this page.
 * - Data: the screen re-renders with fresh figures (router.refresh, which keeps what is typed) when
 *   the app comes back to the front after a while, and now and then while it is open and idle.
 */

/** Ask the server for a new service worker at most this often (on return and while visible). */
export const UPDATE_CHECK_MS = 5 * 60_000;
/** Coming back after at least this long away refreshes the screen's data. */
export const RETURN_REFRESH_AFTER_MS = 15_000;
/** While open and idle, refresh the screen's data this often. */
export const IDLE_REFRESH_MS = 60_000;
/** "Idle" = no tap, click, key or scroll for this long. */
export const IDLE_AFTER_MS = 30_000;
/** A pending update reloads an idle screen after this long without input. */
export const IDLE_RELOAD_AFTER_MS = 60_000;

/** What the page looks like right now, as far as a reload or refresh is concerned. */
export interface PageCalm {
  /** A text field, select or editable element has focus. */
  fieldFocused: boolean;
  /** A sheet, dialog or the scanner is open. */
  overlayOpen: boolean;
  /** Something was typed or changed on this page since it was opened. */
  edited: boolean;
}

/** Nothing on screen would be lost by reloading the page. */
export function safeToReload(calm: PageCalm): boolean {
  return !calm.fieldFocused && !calm.overlayOpen && !calm.edited;
}

/** A refresh keeps typed text, but it shouldn't shift things under a field or an open sheet. */
export function safeToRefresh(calm: PageCalm): boolean {
  return !calm.fieldFocused && !calm.overlayOpen;
}

export type ReloadTrigger = "return" | "idle";

/**
 * Whether a pending update should reload the page now. "return": the app just came back to the
 * front. "idle": a periodic look while the page is visible.
 */
export function shouldReloadForUpdate(input: {
  updateReady: boolean;
  trigger: ReloadTrigger;
  calm: PageCalm;
  online: boolean;
  now: number;
  lastInputAt: number;
}): boolean {
  if (!input.updateReady || !input.online || !safeToReload(input.calm)) return false;
  if (input.trigger === "return") return true;
  return input.now - input.lastInputAt >= IDLE_RELOAD_AFTER_MS;
}

/** Whether to refresh the screen's data now (never when an update reload is due instead). */
export function shouldRefreshData(input: {
  trigger: ReloadTrigger;
  calm: PageCalm;
  online: boolean;
  now: number;
  lastInputAt: number;
  lastRefreshAt: number;
  /** When the page was hidden (return only). */
  hiddenAt: number | null;
}): boolean {
  if (!input.online || !safeToRefresh(input.calm)) return false;
  if (input.trigger === "return") return input.hiddenAt !== null && input.now - input.hiddenAt >= RETURN_REFRESH_AFTER_MS;
  return input.now - input.lastInputAt >= IDLE_AFTER_MS && input.now - input.lastRefreshAt >= IDLE_REFRESH_MS;
}

/** Whether to ask the browser to look for a new service worker now. */
export function shouldCheckForUpdate(now: number, lastCheckAt: number): boolean {
  return now - lastCheckAt >= UPDATE_CHECK_MS;
}

/** The parts of a link click that matter for turning it into a full page load. */
export interface LinkClick {
  button: number;
  modifier: boolean;
  defaultPrevented: boolean;
  /** The anchor's resolved href, or null when the click wasn't on a link. */
  href: string | null;
  target: string | null;
  download: boolean;
  /** The page's own origin. */
  origin: string;
}

/**
 * The in-app URL a click should load in full (the update is waiting), or null to leave the click
 * alone: other sites, new tabs, downloads, modified clicks, API routes and same-page anchors.
 */
export function fullLoadTarget(click: LinkClick, currentHref: string): string | null {
  if (!click.href || click.defaultPrevented || click.button !== 0 || click.modifier || click.download) return null;
  if (click.target && click.target !== "_self") return null;
  let url: URL;
  try {
    url = new URL(click.href);
  } catch {
    return null;
  }
  if (url.origin !== click.origin || url.pathname.startsWith("/api/")) return null;
  const here = new URL(currentHref);
  if (url.pathname === here.pathname && url.search === here.search && url.hash) return null;
  return url.href;
}
