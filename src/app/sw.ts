/// <reference lib="webworker" />
/*
 * SPOOLROOM service worker source.
 *
 * Not part of the Next.js bundle: `serwist build` (see serwist.config.mjs)
 * bundles this file with esbuild after `next build`, injects the precache
 * manifest at `self.__SW_MANIFEST`, and writes public/sw.js.
 *
 * Strategy
 * - Precache: hashed /_next/static assets, icons, the zxing wasm decoder and the /offline page.
 * - Offline reading (Phase 7): navigations to the everyday signed-in screens (Home, Inventory and
 *   each spool page, count mode, Shopping, Maintenance, Scan, Waiting to sync) are NetworkFirst with
 *   a 4 s timeout into one pages cache, so the last-seen pages open with no signal. This is a
 *   deliberate, client-side exception to "never cache user data" (that rule is about the server's
 *   Next cache): the cache is named after the build (a deploy starts it fresh, so old HTML never
 *   points at deleted chunks), holds at most 120 pages for 14 days, and the app deletes it on
 *   sign-out, on the sign-in page, and when a different person signs in (src/lib/offline/engine.ts).
 *   Every other navigation stays network-only. A navigation with neither network nor a cached copy
 *   gets /offline.
 * - RSC payloads: network-only (a failed client navigation falls back to a full page load, which
 *   the rule above serves).
 * - /api/*: network-only (this includes the Roku TV API, /api/tv/*, whose answers must never be
 *   stored, and the offline snapshot, which the app keeps in IndexedDB itself).
 * - Anything else not precached simply goes to the network (no route).
 * - On activate, every cache except the current precache and the current pages cache is deleted.
 * - Background Sync (Chrome/Android; not iOS Safari): the "spoolroom-offline-writes" tag asks open
 *   SPOOLROOM windows to replay the offline write queue. The queue itself lives in IndexedDB and
 *   the windows also replay on reconnect, focus and a timer, so nothing depends on this.
 */
import {
  ExpirationPlugin,
  NetworkFirst,
  NetworkOnly,
  Serwist,
  type PrecacheEntry,
  type RouteMatchCallbackOptions,
  type RuntimeCaching,
  type SerwistGlobalConfig,
  type SerwistPlugin,
} from "serwist";

declare global {
  interface WorkerGlobalScope extends SerwistGlobalConfig {
    __SW_MANIFEST: (PrecacheEntry | string)[] | undefined;
  }
}

declare const self: ServiceWorkerGlobalScope;

/** Bump to rename every cache (old ones are deleted on activate). */
const CACHE_ID = "spoolroom-v2";

/** Only plain, same-origin, 200 responses may enter the precache: never a redirect (e.g. to
 *  /login) or an opaque response. Runs before Serwist's own redirect-copying plugin. */
const onlyCleanResponses: SerwistPlugin = {
  cacheWillUpdate: async ({ response }) =>
    response.status === 200 && response.type === "basic" && !response.redirected ? response : null,
};

function isRscRequest({ request, url }: RouteMatchCallbackOptions): boolean {
  const h = request.headers;
  return (
    h.get("RSC") === "1" ||
    url.searchParams.has("_rsc") ||
    h.has("Next-Router-Prefetch") ||
    h.has("Next-Router-State-Tree") ||
    h.has("Next-Router-Segment-Prefetch")
  );
}

function isNavigation({ request }: RouteMatchCallbackOptions): boolean {
  return request.mode === "navigate" || request.destination === "document";
}

/** The injected precache manifest (referenced once: serwist build replaces this one identifier). */
const MANIFEST = self.__SW_MANIFEST;

/** The /offline entry's revision is the Next build ID (serwist.config.mjs): one pages cache per build. */
const BUILD_REVISION = (() => {
  for (const entry of MANIFEST ?? []) {
    if (typeof entry !== "string" && entry.url === "/offline" && entry.revision) return entry.revision.replace(/[^\w-]/g, "").slice(0, 40);
  }
  return "dev";
})();

/** Cached signed-in pages for offline reading. "-pages" in the name is what the app clears. */
const PAGES_CACHE = `${CACHE_ID}-pages-${BUILD_REVISION}`;

/** A spool page: /inventory/S-0042 (any query, e.g. ?from=label, shares one entry). */
const SPOOL_PAGE = /^\/inventory\/S-\d{1,9}$/;
const OFFLINE_PAGES = new Set(["/", "/inventory", "/inventory/count", "/shopping", "/maintenance", "/drying", "/scan", "/sync"]);

/** Signed-in screens kept for offline reading (see Strategy). */
function isOfflineReadable({ sameOrigin, request, url }: RouteMatchCallbackOptions): boolean {
  return sameOrigin && request.method === "GET" && isNavigation({ request } as RouteMatchCallbackOptions) && (OFFLINE_PAGES.has(url.pathname) || SPOOL_PAGE.test(url.pathname));
}

/** One cache entry per spool page whatever its query; other pages keep theirs (filters). */
const pageCacheKey: SerwistPlugin = {
  cacheKeyWillBeUsed: async ({ request }) => {
    const url = new URL(request.url);
    if (!SPOOL_PAGE.test(url.pathname) || !url.search) return request;
    url.search = "";
    return url.href;
  },
};

const runtimeCaching: RuntimeCaching[] = [
  {
    matcher: ({ sameOrigin, url: { pathname } }) => sameOrigin && pathname.startsWith("/api/"),
    handler: new NetworkOnly(),
  },
  { matcher: (opts) => opts.sameOrigin && isRscRequest(opts), handler: new NetworkOnly() },
  {
    matcher: isOfflineReadable,
    handler: new NetworkFirst({
      cacheName: PAGES_CACHE,
      networkTimeoutSeconds: 4,
      plugins: [onlyCleanResponses, pageCacheKey, new ExpirationPlugin({ maxEntries: 120, maxAgeSeconds: 14 * 24 * 60 * 60 })],
    }),
  },
  // The /offline fallback below attaches to this handler (fallbacks need a handler to fail).
  { matcher: (opts) => isNavigation(opts), handler: new NetworkOnly() },
];

const serwist = new Serwist({
  precacheEntries: MANIFEST,
  precacheOptions: { plugins: [onlyCleanResponses], cleanupOutdatedCaches: true },
  cacheId: CACHE_ID,
  skipWaiting: true,
  clientsClaim: true,
  navigationPreload: true,
  runtimeCaching,
  fallbacks: {
    entries: [
      {
        url: "/offline",
        matcher: ({ request }) => request.destination === "document",
      },
    ],
  },
});

serwist.addEventListeners();

// Delete every cache that isn't the current precache or this build's pages cache: older builds'
// pages, the runtime "pages"/"pages-rsc"/"others" caches of pre-v2 workers, and old precaches.
self.addEventListener("activate", (event) => {
  const keep = new Set([serwist.precacheStrategy.cacheName, PAGES_CACHE]);
  event.waitUntil(
    caches.keys().then((names) => Promise.all(names.filter((name) => !keep.has(name)).map((name) => caches.delete(name)))),
  );
});

// ---------------------------------------------------------------------------
// Background Sync (Phase 7 offline write queue): wake the open windows to replay.
// ---------------------------------------------------------------------------

interface SyncEventLike extends ExtendableEvent {
  readonly tag: string;
}

self.addEventListener("sync" as "message", (raw: Event) => {
  const event = raw as SyncEventLike;
  if (event.tag !== "spoolroom-offline-writes") return;
  event.waitUntil(
    self.clients.matchAll({ type: "window" }).then((windows) => {
      for (const client of windows) client.postMessage({ type: "spoolroom:replay" });
    }),
  );
});

// ---------------------------------------------------------------------------
// Web push (Phase 6): alerts from the server (src/lib/alerts/push.ts). The payload is JSON
// { title, body, url, tag }; `url` is an in-app path. Tapping a notification focuses an open
// SPOOLROOM window (navigating it to the alert) or opens a new one. Nothing is cached here.
// ---------------------------------------------------------------------------

interface AlertPushPayload {
  title?: unknown;
  body?: unknown;
  url?: unknown;
  tag?: unknown;
}

/** Only same-origin in-app paths ("/shopping"), never another site. */
function inAppPath(value: unknown): string {
  return typeof value === "string" && value.startsWith("/") && !value.startsWith("//") ? value : "/shopping";
}

self.addEventListener("push", (event) => {
  let data: AlertPushPayload = {};
  try {
    data = (event.data?.json() ?? {}) as AlertPushPayload;
  } catch {
    data = { body: event.data?.text() };
  }
  const title = typeof data.title === "string" && data.title ? data.title : "SPOOLROOM";
  event.waitUntil(
    self.registration.showNotification(title, {
      body: typeof data.body === "string" ? data.body : "",
      tag: typeof data.tag === "string" ? data.tag : undefined,
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      data: { url: inAppPath(data.url) },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const path = inAppPath((event.notification.data as { url?: unknown } | null)?.url);
  const target = new URL(path, self.location.origin).href;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of windows) {
        if (new URL(client.url).origin !== self.location.origin) continue;
        const focused = await client.focus();
        await focused.navigate(target).catch(() => undefined);
        return;
      }
      await self.clients.openWindow(target);
    })(),
  );
});
