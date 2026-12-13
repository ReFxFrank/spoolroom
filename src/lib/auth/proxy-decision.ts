// The proxy's decision logic as a pure function, so it can be tested without Next or a database.
// No Node-only imports: src/proxy.ts uses this.
import { isPublicPath } from "./public-paths";

export type SessionValidator = (token: string) => boolean;

export type ProxyDecision =
  /** Let the request through untouched. */
  | { kind: "pass" }
  /** Valid session on a page GET: let it through and refresh the cookie's Max-Age. */
  | { kind: "pass-refresh"; token: string }
  /** Page request without a valid session. `clearCookie` when a (junk/expired) cookie was sent. */
  | { kind: "redirect"; location: string; clearCookie: boolean }
  /** /api/* request without a valid session. */
  | { kind: "unauthorized"; clearCookie: boolean }
  /** The session store could not be read. Fail closed, but keep the cookie (it may be fine). */
  | { kind: "unavailable" };

export function loginRedirectLocation(pathname: string, search: string): string {
  const next = pathname + search;
  return next === "/" ? "/login" : `/login?${new URLSearchParams({ next }).toString()}`;
}

/**
 * Public paths pass. Everything else needs a session token that `validate` accepts (a read-only
 * hash + expiry lookup in production). Invalid or expired tokens are treated exactly like a missing
 * cookie, plus the cookie is cleared; a cookie is never refreshed unless the token validated.
 */
export function decideProxy(input: {
  pathname: string;
  search: string;
  method: string;
  token: string | undefined;
  validate: SessionValidator;
}): ProxyDecision {
  const { pathname, search, method, token } = input;
  if (isPublicPath(pathname)) return { kind: "pass" };

  const isApi = pathname.startsWith("/api/");
  let valid = false;
  if (token) {
    try {
      valid = input.validate(token);
    } catch {
      return { kind: "unavailable" };
    }
  }

  if (!valid) {
    const clearCookie = token !== undefined;
    return isApi ? { kind: "unauthorized", clearCookie } : { kind: "redirect", location: loginRedirectLocation(pathname, search), clearCookie };
  }

  // Keep the cookie's Max-Age sliding with the server-side 30-day expiry. Only on page GETs, so it
  // never races a Server Action or route handler that is setting or clearing the cookie itself.
  if (method === "GET" && !isApi && token) return { kind: "pass-refresh", token };
  return { kind: "pass" };
}
