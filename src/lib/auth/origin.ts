import { getAllowedOrigins, type AuthEnv } from "./config";

/** Shown when a state-changing request arrives from an origin other than APP_URL. Honest on purpose:
 *  "That password didn't work" here would send the owner chasing a password that is fine. */
export const FOREIGN_ORIGIN_MESSAGE = "This page was opened from an address SPOOLROOM isn't configured for.";

/**
 * CSRF check for state-changing requests: the Origin header must exactly match an allowed origin.
 * A missing Origin or the opaque "null" origin is rejected; every browser we support sends Origin
 * on POST/PATCH/DELETE, including plain HTML form posts.
 *
 * Exempt: the Roku TV API under /api/tv/* (docs/tv-api.md). Roku's HTTP client sends no Origin, and
 * those routes are not cookie-authenticated (a bearer TV token or a poll token in the body, never a
 * session), so a cross-site request has nothing to borrow. They simply don't call this check;
 * src/lib/tv/__tests__/routes.test.ts pins that they never read cookies. The Home Assistant feed
 * (GET /api/ha/v1/state, a bearer token made in Settings, docs/home-assistant.md) is exempt for the
 * same reason; src/lib/ha/__tests__/route.test.ts pins it.
 */
export function isAllowedOrigin(origin: string | null | undefined, allowed: readonly string[]): boolean {
  if (!origin || origin === "null") return false;
  return allowed.includes(origin);
}

export function isRequestOriginAllowed(headers: Headers, env: AuthEnv = process.env): boolean {
  return isAllowedOrigin(headers.get("origin"), getAllowedOrigins(env));
}

type Logger = (message: string) => void;

/**
 * Origin gate that also explains itself: on a mismatch it logs the received origin server-side (so a
 * wrong APP_URL is easy to spot in the logs) and returns FOREIGN_ORIGIN_MESSAGE for the user.
 * Returns null when the origin is allowed.
 */
export function checkRequestOrigin(
  headers: Headers,
  opts: { where: string; env?: AuthEnv; log?: Logger } = { where: "auth" },
): string | null {
  const env = opts.env ?? process.env;
  if (isRequestOriginAllowed(headers, env)) return null;
  const received = headers.get("origin");
  const log = opts.log ?? ((m: string) => console.warn(m));
  // JSON.stringify quotes and escapes the value, so a crafted header can't forge log lines.
  log(
    `[auth] ${opts.where}: rejected request from origin ${JSON.stringify(received === null ? null : received.slice(0, 200))}; ` +
      `allowed: ${JSON.stringify(getAllowedOrigins(env))}. Check APP_URL if this was you.`,
  );
  return FOREIGN_ORIGIN_MESSAGE;
}
