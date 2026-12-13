import { connection } from "next/server";
import { getDb } from "@/db/client";
import { getClientIp } from "@/lib/auth/client-ip";
import { buildDashboard } from "@/lib/tv/dashboard";
import { bearerToken, logTvError, tvError, tvJson, tvTooMany, tvUnauthorized } from "@/lib/tv/http";
import { authenticateTvToken, tvTokenKey } from "@/lib/tv/pairing";
import { hitTvIpRateLimit, hitTvRateLimit, TV_RATE_LIMITS } from "@/lib/tv/rate-limit";

/**
 * GET /api/tv/dashboard — `Authorization: Bearer sptv_…` (docs/tv-api.md). 200 with the dashboard
 * snapshot; 401 + WWW-Authenticate for a missing, unknown or revoked token (only a 401 sends the TV
 * back to pairing). Rate limited per IP first (every request, before the token is looked at), then
 * per TV once its token authenticated, so made-up tokens never create counters of their own.
 * Session cookies are ignored entirely: a TV token opens only this route and /api/tv/unpair.
 */
export async function GET(request: Request): Promise<Response> {
  await connection();
  const ip = getClientIp(request.headers);
  const perIp = hitTvIpRateLimit("dashboard-ip", ip, TV_RATE_LIMITS.dashboardIp);
  if (!perIp.allowed) return tvTooMany(perIp.retryAfterSec);
  const token = bearerToken(request.headers);
  const key = tvTokenKey(token);
  if (!key) return tvUnauthorized();

  try {
    const db = getDb();
    const tv = authenticateTvToken(db, token, { ip });
    if (!tv) return tvUnauthorized();
    const perTv = hitTvRateLimit(`dashboard:${key}`, TV_RATE_LIMITS.dashboard, Date.now(), "token");
    if (!perTv.allowed) return tvTooMany(perTv.retryAfterSec);
    return tvJson(buildDashboard(db, Date.now()));
  } catch (e) {
    logTvError("dashboard", e);
    return tvError(503, "SPOOLROOM couldn't load the dashboard. Showing the last data.", { "Retry-After": "10" });
  }
}
