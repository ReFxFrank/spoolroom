/**
 * In-memory rate limits for the /api/tv/* routes (server-only). One SPOOLROOM process serves every
 * request (one container, one SQLite writer), so a per-process sliding window is exact enough and
 * keeps the TV's 15 s dashboard polls from writing to SQLite. A restart forgets the counters, which
 * only ever lets a client in sooner.
 *
 * Two separate tables, so one can never push the other out:
 * - "ip": every route checks this first, before reading a body or a token (hitTvIpRateLimit). Each
 *   request counts against the normalized client IP (src/lib/auth/client-ip.ts: IPv4, or the IPv6
 *   /64) AND its network block (ipGroupKey: IPv4 /24, IPv6 /48, as the pending-code caps in
 *   pairing.ts use), the block allowed TV_IP_GROUP_FACTOR times the per-IP budget. One /48 holds
 *   65,536 /64s and is free from IPv6 tunnel brokers, so without the block a single sender could
 *   rotate /64s past every per-IP limit and keep the SQLite writer busy. A refused request creates
 *   no new key, so a spray from one block can't fill the table either.
 * - "token": keyed by the SHA-256 of a TV token that already authenticated (never the token itself,
 *   never an unverified one), so the number of keys is bounded by the number of paired TVs. A spray
 *   of made-up tokens creates no keys here and can't evict the per-IP counters.
 */
import "server-only";
import { ipGroupKey } from "@/lib/auth/client-ip";

export interface TvRateLimitPolicy {
  /** Requests allowed per key inside the window. */
  max: number;
  windowMs: number;
}

/**
 * pair/start: 10 codes per IP per 10 minutes (the TV asks for one about every 10 minutes, more only
 * after an error or a restart). pair/poll: 60 per IP per minute (12 per minute per TV at the
 * suggested 5 s interval, so a few TVs pairing at once from one home still fit). dashboard: 60 per
 * TV per minute (the TV fetches every refreshMs, 15 s by default, plus Refresh presses) and 4x that
 * per IP (a few TVs in one home), counted for every request, valid token or not. picture: 120 per
 * TV and 480 per IP per minute (a TV downloads each slot picture once and keeps it). hello: 30 per IP
 * per minute (a TV calls it when someone types its SPOOLROOM address on it).
 */
export const TV_RATE_LIMITS = {
  pairStart: { max: 10, windowMs: 10 * 60_000 },
  pairPoll: { max: 60, windowMs: 60_000 },
  dashboard: { max: 60, windowMs: 60_000 },
  dashboardIp: { max: 240, windowMs: 60_000 },
  unpair: { max: 20, windowMs: 60_000 },
  /** Slot pictures: the TV caches each key, so it only fetches new ones (at most 8 per refresh). */
  picture: { max: 120, windowMs: 60_000 },
  pictureIp: { max: 480, windowMs: 60_000 },
  /** GET /api/tv/hello, the TV's "is this SPOOLROOM?" check (no token). */
  hello: { max: 30, windowMs: 60_000 },
} as const satisfies Record<string, TvRateLimitPolicy>;

/**
 * A network block (IPv4 /24, IPv6 /48) gets this many times the per-IP budget: a home whose TVs
 * land on two addresses or /64s still fits, a /48 rotating through its /64s gets 2x one address.
 */
export const TV_IP_GROUP_FACTOR = 2;

export type TvRateLimitDecision = { allowed: true } | { allowed: false; retryAfterSec: number };

export type TvRateLimitScope = "ip" | "token";

/** Live keys per table before pruning. */
export const MAX_TV_RATE_LIMIT_KEYS = 10_000;

const globalForTv = globalThis as unknown as { __spoolroomTvRateLimits?: Record<TvRateLimitScope, Map<string, number[]>> };

function buckets(scope: TvRateLimitScope): Map<string, number[]> {
  const tables = (globalForTv.__spoolroomTvRateLimits ??= { ip: new Map(), token: new Map() });
  return tables[scope];
}

interface Peek {
  key: string;
  /** The key's timestamps still inside the window. */
  times: number[];
  /** Seconds until a slot frees, or null when one is free now. */
  retryAfterSec: number | null;
}

/** Looks at one bucket without counting anything. */
function peek(map: Map<string, number[]>, key: string, policy: TvRateLimitPolicy, now: number): Peek {
  const since = now - policy.windowMs;
  const times = (map.get(key) ?? []).filter((t) => t > since);
  if (times.length < policy.max) return { key, times, retryAfterSec: null };
  const freesAt = times[times.length - policy.max] + policy.windowMs;
  return { key, times, retryAfterSec: Math.max(1, Math.ceil((freesAt - now) / 1000)) };
}

/**
 * Counts one request against every bucket when all of them have room; otherwise counts nothing,
 * keeps existing keys trimmed (never creates one) and answers the longest wait.
 */
function hitAll(map: Map<string, number[]>, checks: Peek[], now: number): TvRateLimitDecision {
  const refused = checks.filter((c) => c.retryAfterSec !== null);
  if (refused.length) {
    for (const c of checks) if (map.has(c.key)) map.set(c.key, c.times);
    return { allowed: false, retryAfterSec: Math.max(...refused.map((c) => c.retryAfterSec ?? 1)) };
  }
  for (const c of checks) {
    c.times.push(now);
    map.set(c.key, c.times);
  }
  if (map.size > MAX_TV_RATE_LIMIT_KEYS) prune(map, now);
  return { allowed: true };
}

/** Counts one request against `key` in `scope` and answers whether it is allowed. */
export function hitTvRateLimit(key: string, policy: TvRateLimitPolicy, now: number = Date.now(), scope: TvRateLimitScope = "ip"): TvRateLimitDecision {
  const map = buckets(scope);
  return hitAll(map, [peek(map, key, policy, now)], now);
}

/**
 * The per-IP check every /api/tv/* route runs first: `route` + the normalized client IP
 * (getClientIp) under `policy`, and `route` + its network block (ipGroupKey) under
 * TV_IP_GROUP_FACTOR x `policy`. Allowed only when both have room; a refusal counts nowhere.
 */
export function hitTvIpRateLimit(route: string, ip: string, policy: TvRateLimitPolicy, now: number = Date.now()): TvRateLimitDecision {
  const map = buckets("ip");
  const checks = [peek(map, `${route}:${ip}`, policy, now)];
  const group = ipGroupKey(ip);
  if (group !== ip) checks.push(peek(map, `${route}@${group}`, { max: policy.max * TV_IP_GROUP_FACTOR, windowMs: policy.windowMs }, now));
  return hitAll(map, checks, now);
}

/** Drops buckets with nothing inside the longest window (keeps memory bounded under a flood). */
function prune(map: Map<string, number[]>, now: number): void {
  const longest = Math.max(...Object.values(TV_RATE_LIMITS).map((p) => p.windowMs));
  for (const [key, times] of map) if (!times.some((t) => t > now - longest)) map.delete(key);
  // Still too many live keys (a spray of addresses): forget the oldest half rather than grow.
  if (map.size > MAX_TV_RATE_LIMIT_KEYS) for (const key of [...map.keys()].slice(0, Math.floor(map.size / 2))) map.delete(key);
}

/** Live keys in one table (tests). */
export function tvRateLimitKeyCount(scope: TvRateLimitScope): number {
  return buckets(scope).size;
}

/** Forgets every counter (tests). */
export function resetTvRateLimits(): void {
  globalForTv.__spoolroomTvRateLimits = undefined;
}
