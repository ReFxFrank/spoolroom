import { connection } from "next/server";
import { getDb } from "@/db/client";
import { getClientIp } from "@/lib/auth/client-ip";
import { bearerToken, isJsonRequest, logTvError, tvError, tvNoContent, tvTooMany, tvUnauthorized, tvUnsupportedType } from "@/lib/tv/http";
import { tvTokenKey, unpairTv } from "@/lib/tv/pairing";
import { hitTvIpRateLimit, TV_RATE_LIMITS } from "@/lib/tv/rate-limit";

/**
 * POST /api/tv/unpair — `Authorization: Bearer sptv_…`, JSON body `{}` (docs/tv-api.md; any other
 * Content-Type is a 415): the TV forgets itself ("Unpair this TV"). Revokes that token and answers
 * 204, also when it was already revoked or unknown (idempotent); 401 only without a well-formed
 * bearer token. Per-IP limit first. Best effort: the TV clears its token whatever the answer.
 */
export async function POST(request: Request): Promise<Response> {
  await connection();
  if (!isJsonRequest(request)) return tvUnsupportedType();
  const limit = hitTvIpRateLimit("unpair", getClientIp(request.headers), TV_RATE_LIMITS.unpair);
  if (!limit.allowed) return tvTooMany(limit.retryAfterSec);
  const token = bearerToken(request.headers);
  if (!tvTokenKey(token)) return tvUnauthorized();
  try {
    const revoked = unpairTv(getDb(), token);
    if (revoked) console.info("[tv] a TV unpaired itself");
    return tvNoContent();
  } catch (e) {
    logTvError("unpair", e);
    return tvError(500, "SPOOLROOM couldn't unpair this TV right now.");
  }
}
