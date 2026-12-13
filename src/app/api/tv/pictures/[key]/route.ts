import { connection } from "next/server";
import { getDb } from "@/db/client";
import { getClientIp } from "@/lib/auth/client-ip";
import { isFileKey } from "@/lib/pictures/files";
import { tvSlotPictureKeys } from "@/lib/tv/dashboard";
import { bearerToken, logTvError, tvError, tvTooMany, tvUnauthorized } from "@/lib/tv/http";
import { authenticateTvToken, tvTokenKey } from "@/lib/tv/pairing";
import { tvPictureJpeg } from "@/lib/tv/picture";
import { hitTvIpRateLimit, hitTvRateLimit, TV_RATE_LIMITS } from "@/lib/tv/rate-limit";

/**
 * GET /api/tv/pictures/<key> — `Authorization: Bearer sptv_…` (docs/tv-api.md). The JPEG thumb of a
 * picture that is on the dashboard right now (a spool in a printer slot), nothing else: any other
 * key is 404, so a TV token can't browse pictures. Same rules as the other TV routes: rate limited
 * per IP first, then per TV; 401 + WWW-Authenticate for a missing, unknown or revoked token;
 * session cookies ignored. `Cache-Control: private` (keys are content hashes, so it's immutable).
 */
export async function GET(request: Request, ctx: RouteContext<"/api/tv/pictures/[key]">): Promise<Response> {
  await connection();
  const ip = getClientIp(request.headers);
  const perIp = hitTvIpRateLimit("picture-ip", ip, TV_RATE_LIMITS.pictureIp);
  if (!perIp.allowed) return tvTooMany(perIp.retryAfterSec);
  const token = bearerToken(request.headers);
  const tokenKey = tvTokenKey(token);
  if (!tokenKey) return tvUnauthorized();

  try {
    const db = getDb();
    const tv = authenticateTvToken(db, token, { ip });
    if (!tv) return tvUnauthorized();
    const perTv = hitTvRateLimit(`picture:${tokenKey}`, TV_RATE_LIMITS.picture, Date.now(), "token");
    if (!perTv.allowed) return tvTooMany(perTv.retryAfterSec);
    const { key } = await ctx.params;
    if (!isFileKey(key) || !tvSlotPictureKeys(db).has(key)) return tvError(404, "That picture isn't on the dashboard.");
    const jpeg = await tvPictureJpeg(key);
    if (!jpeg) return tvError(404, "That picture isn't on this server.");
    return new Response(new Uint8Array(jpeg), {
      status: 200,
      headers: {
        "Content-Type": "image/jpeg",
        "Content-Length": String(jpeg.length),
        "Cache-Control": "private, max-age=604800, immutable",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Cross-Origin-Resource-Policy": "same-origin",
      },
    });
  } catch (e) {
    logTvError("picture", e);
    return tvError(503, "SPOOLROOM couldn't load the picture.", { "Retry-After": "30" });
  }
}
