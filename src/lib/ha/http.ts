/**
 * Rate limits and responses for GET /api/ha/v1/state (server-only). Contract: docs/home-assistant.md.
 *
 * The route is a public path for the proxy and never reads cookies: Home Assistant authenticates with
 * its own bearer token, and a session cookie neither helps nor hurts. It skips the Origin check (no
 * cookie auth, nothing for a cross-site request to borrow; a browser can't send the Authorization
 * header cross-site without a CORS preflight, which this route never answers). Every answer is JSON
 * with Cache-Control: no-store. Tokens are never logged.
 *
 * Rate limits reuse the TV API's in-memory sliding windows (src/lib/tv/rate-limit.ts) under their
 * own keys: per IP and per network block first (every request, before the token is looked at), then
 * per token once it authenticated, so made-up tokens never create counters of their own.
 */
import "server-only";
import { hitTvIpRateLimit, hitTvRateLimit, type TvRateLimitDecision, type TvRateLimitPolicy } from "@/lib/tv/rate-limit";
import { tvJson } from "@/lib/tv/http";

/**
 * Home Assistant's REST integration polls every 30 s by default; 60 a minute per token allows a 1 s
 * scan_interval plus a manual update. 240 per IP (and 2x that per network block) leaves room for a
 * few tokens behind one address, counted for every request, valid token or not.
 */
export const HA_RATE_LIMITS = {
  state: { max: 60, windowMs: 60_000 },
  stateIp: { max: 240, windowMs: 60_000 },
} as const satisfies Record<string, TvRateLimitPolicy>;

export function hitHaIpRateLimit(ip: string, now: number = Date.now()): TvRateLimitDecision {
  return hitTvIpRateLimit("ha-state-ip", ip, HA_RATE_LIMITS.stateIp, now);
}

/** `tokenKey` is the SHA-256 of a token that already authenticated (never the token). */
export function hitHaTokenRateLimit(tokenKey: string, now: number = Date.now()): TvRateLimitDecision {
  return hitTvRateLimit(`ha-state:${tokenKey}`, HA_RATE_LIMITS.state, now, "token");
}

export const haJson = tvJson;

function haError(status: number, error: string, extra: Record<string, string> = {}): Response {
  return tvJson({ error }, status, extra);
}

/** 401 for a missing, malformed, unknown or revoked token. */
export function haUnauthorized(): Response {
  return haError(401, "This SPOOLROOM token isn't valid. Make a new one in SPOOLROOM Settings › Home Assistant.", {
    "WWW-Authenticate": 'Bearer realm="SPOOLROOM Home Assistant"',
  });
}

export function haTooMany(retryAfterSec: number): Response {
  const seconds = Math.max(1, Math.ceil(retryAfterSec));
  return haError(429, "Too many requests. Poll less often (every 30 s or more is plenty).", { "Retry-After": String(seconds) });
}

export function haUnavailable(): Response {
  return haError(503, "SPOOLROOM couldn't build the state right now. Try again shortly.", { "Retry-After": "10" });
}

/** Logs an unexpected failure without the request (which carries a token). */
export function logHaError(where: string, e: unknown): void {
  console.error(`[ha] ${where} failed: ${e instanceof Error ? `${e.name}: ${e.message.slice(0, 200)}` : "unknown error"}`);
}
