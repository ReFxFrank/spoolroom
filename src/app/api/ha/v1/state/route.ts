import { connection } from "next/server";
import { getDb } from "@/db/client";
import { getClientIp } from "@/lib/auth/client-ip";
import { haJson, haTooMany, haUnauthorized, haUnavailable, hitHaIpRateLimit, hitHaTokenRateLimit, logHaError } from "@/lib/ha/http";
import { buildHaState } from "@/lib/ha/state";
import { authenticateHaToken, haTokenKey } from "@/lib/ha/tokens";
import { bearerToken } from "@/lib/tv/http";

/**
 * GET /api/ha/v1/state — `Authorization: Bearer spha_…` (docs/home-assistant.md). 200 with the
 * household's state for Home Assistant; 401 + WWW-Authenticate for a missing, unknown or revoked
 * token. Rate limited per IP first (every request, before the token is looked at), then per token
 * once it authenticated. Session cookies are ignored entirely: a token opens only this route, and a
 * session never opens it. Read-only: the only write is the token's last-used time (once a minute).
 */
export async function GET(request: Request): Promise<Response> {
  await connection();
  const ip = getClientIp(request.headers);
  const perIp = hitHaIpRateLimit(ip);
  if (!perIp.allowed) return haTooMany(perIp.retryAfterSec);
  const token = bearerToken(request.headers);
  const key = haTokenKey(token);
  if (!key) return haUnauthorized();

  try {
    const db = getDb();
    if (!authenticateHaToken(db, token, { ip })) return haUnauthorized();
    const perToken = hitHaTokenRateLimit(key);
    if (!perToken.allowed) return haTooMany(perToken.retryAfterSec);
    return haJson(buildHaState(db, Date.now()));
  } catch (e) {
    logHaError("state", e);
    return haUnavailable();
  }
}
