// Paths reachable without a session cookie. Shared contract with the other Phase 0 agents.
// No Node-only imports: src/proxy.ts uses this.

/**
 * Matched exactly or as a path prefix followed by "/". "/wasm" serves the self-hosted zxing decoder
 * (public/wasm/zxing_reader-<version>.wasm): the service worker precaches it while installing,
 * which also happens signed out (on /login), so it must never redirect to /login.
 * "/join" is the household invite page (/join/<token>): it checks the token itself, with the
 * "join" rate limit, and its API lives under /api/auth/join.
 * "/recover" is the owner recovery page (/recover/<token>, a link made on the server by
 * ops/docker/recover-owner.mjs): it checks the token itself, with the "recover" rate limit, in its
 * Origin-checked Server Action.
 * "/api/tv" is the Roku TV API (docs/tv-api.md): the TV has no session cookie, so those handlers
 * authenticate the TV's own bearer token (or poll token) themselves and never read cookies
 * (`/api/tv/hello` needs neither: it only answers "this is SPOOLROOM" for a typed-in address).
 * "/api/ha" is the Home Assistant feed (docs/home-assistant.md): the same rules, with its own
 * read-only bearer token made in Settings › Home Assistant.
 */
const PUBLIC_PREFIXES = ["/login", "/setup", "/join", "/recover", "/api/auth", "/api/tv", "/api/ha", "/serwist", "/icons", "/wasm", "/_next", "/offline"] as const;

const PUBLIC_EXACT = new Set([
  "/api/health",
  "/manifest.webmanifest",
  "/sw.js",
  "/sw.js.map",
  "/favicon.ico",
  "/apple-touch-icon.png",
  "/robots.txt",
]);

/** Next metadata image routes (app/icon.*, app/apple-icon.*) used by the PWA install flow. */
const METADATA_ICON = /^\/(icon|apple-icon)(\d*)(\.[a-z0-9]+)?$/i;

export function isPublicPath(pathname: string): boolean {
  if (PUBLIC_EXACT.has(pathname)) return true;
  if (METADATA_ICON.test(pathname)) return true;
  return PUBLIC_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}
