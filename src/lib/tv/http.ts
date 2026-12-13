/**
 * Response helpers for the /api/tv/* route handlers (server-only). Contract: docs/tv-api.md.
 *
 * These routes are public paths for the proxy and never read cookies: the TV authenticates with its
 * own bearer token (or the poll token in the body), and a session cookie neither helps nor hurts.
 * They are also exempt from the Origin check (Roku's HTTP client sends no Origin; with no cookie
 * auth there is nothing for a cross-site request to borrow). The POST routes accept only
 * `Content-Type: application/json` (415 otherwise), so a web page can't make a visitor's browser
 * call them without a preflight they never pass. Every answer is JSON with Cache-Control: no-store.
 * Tokens are never logged.
 */
import "server-only";

const BASE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
} as const;

const JSON_HEADERS = { ...BASE_HEADERS, "Content-Type": "application/json; charset=utf-8" } as const;

/**
 * The TV API's version in `GET /api/tv/hello`. Raise it only for a change an older channel can't
 * read (a removed or renamed field); new optional fields keep it.
 */
export const TV_API_VERSION = 1;

/** The body of `GET /api/tv/hello`: "this is SPOOLROOM", and nothing more. */
export function tvHello(): { app: "spoolroom"; tvApi: number } {
  return { app: "spoolroom", tvApi: TV_API_VERSION };
}

export function tvJson(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...JSON_HEADERS, ...extra } });
}

/** `{ "error": "<short user-facing English>" }`: the TV shows the text for 4xx answers. */
export function tvError(status: number, error: string, extra: Record<string, string> = {}): Response {
  return tvJson({ error }, status, extra);
}

/** 401 for a missing, unknown or revoked TV token: the TV deletes its token and pairs again. */
export function tvUnauthorized(): Response {
  return tvError(401, "This TV isn't paired with SPOOLROOM anymore. Pair it again.", { "WWW-Authenticate": 'Bearer realm="SPOOLROOM TV"' });
}

export function tvTooMany(retryAfterSec: number): Response {
  const seconds = Math.max(1, Math.ceil(retryAfterSec));
  return tvError(429, "Too many requests. The TV tries again by itself.", { "Retry-After": String(seconds) });
}

export function tvNoContent(): Response {
  return new Response(null, { status: 204, headers: BASE_HEADERS });
}

/** The token from `Authorization: Bearer <token>`, or null. */
export function bearerToken(headers: Headers): string | null {
  const value = headers.get("authorization");
  if (!value || value.length > 300) return null;
  const m = /^Bearer[ \t]+([^\s]+)[ \t]*$/i.exec(value);
  return m ? m[1] : null;
}

/**
 * Whether the request declares a JSON body (`application/json`, any parameters). The TV always
 * sends it. A browser can only send a cross-site request without a CORS preflight with a "simple"
 * type (text/plain, form-urlencoded, multipart), and these routes answer no preflight, so refusing
 * every other type keeps other web pages (a page the owner opens at home) from calling them.
 */
export function isJsonRequest(request: Request): boolean {
  const type = request.headers.get("content-type");
  if (!type) return false;
  return type.split(";")[0].trim().toLowerCase() === "application/json";
}

/** 415 for a body that isn't declared as JSON (checked before any counter or the body is touched). */
export function tvUnsupportedType(): Response {
  return tvError(415, "Send JSON (Content-Type: application/json).");
}

/** Bodies are tiny (a few short strings); anything bigger is refused unread. */
const MAX_BODY_BYTES = 4096;

/** The request's JSON body: undefined when missing, too big or not JSON. */
export async function readTvJson(request: Request): Promise<unknown> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return undefined;
  let text: string;
  try {
    text = await request.text();
  } catch {
    return undefined;
  }
  if (!text.trim() || text.length > MAX_BODY_BYTES) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** Logs an unexpected failure without the request (which may carry a token). */
export function logTvError(where: string, e: unknown): void {
  console.error(`[tv] ${where} failed: ${e instanceof Error ? `${e.name}: ${e.message.slice(0, 200)}` : "unknown error"}`);
}
