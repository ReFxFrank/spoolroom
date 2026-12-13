import { connection } from "next/server";
import { getDb } from "@/db/client";
import { getClientIp } from "@/lib/auth/client-ip";
import { isJsonRequest, logTvError, readTvJson, tvError, tvJson, tvTooMany, tvUnsupportedType } from "@/lib/tv/http";
import { startPairing } from "@/lib/tv/pairing";
import { hitTvIpRateLimit, TV_RATE_LIMITS } from "@/lib/tv/rate-limit";

/**
 * POST /api/tv/pair/start — public (docs/tv-api.md): a pairing code for the TV to show, plus its
 * secret poll token. Body: { deviceName, deviceModel?, deviceId? } as application/json (anything
 * else is a 415 before any counter moves, so a web page can't spend a home's limits through a
 * visitor's browser). Rate limited per IP, with pending-code caps per IP, per network and overall
 * (src/lib/tv/pairing.ts). No cookies, no Origin check (Roku sends none; nothing here is
 * cookie-authenticated).
 */
export async function POST(request: Request): Promise<Response> {
  await connection();
  if (!isJsonRequest(request)) return tvUnsupportedType();
  const ip = getClientIp(request.headers);
  const limit = hitTvIpRateLimit("pair-start", ip, TV_RATE_LIMITS.pairStart);
  if (!limit.allowed) return tvTooMany(limit.retryAfterSec);

  const body = await readTvJson(request);
  if (body === undefined || body === null || typeof body !== "object" || Array.isArray(body)) {
    return tvError(400, "Send the TV's name as JSON (deviceName).");
  }
  try {
    const result = startPairing(getDb(), body, { ip });
    if (!result.ok) {
      return result.reason === "invalid" ? tvError(400, result.message) : tvError(429, result.message, { "Retry-After": String(result.retryAfterSec) });
    }
    const { pairCode, pollToken, expiresAt, expiresInSec, intervalMs } = result;
    return tvJson({ pairCode, pollToken, expiresAt, expiresInSec, intervalMs });
  } catch (e) {
    logTvError("pair/start", e);
    return tvError(500, "SPOOLROOM couldn't make a pairing code. Try again shortly.");
  }
}
