import { connection } from "next/server";
import { getClientIp } from "@/lib/auth/client-ip";
import { tvHello, tvJson, tvTooMany } from "@/lib/tv/http";
import { hitTvIpRateLimit, TV_RATE_LIMITS } from "@/lib/tv/rate-limit";

/**
 * GET /api/tv/hello — public, no token (docs/tv-api.md): `{ "app": "spoolroom", "tvApi": 1 }`, so
 * a TV that was given an address by hand ("Your SPOOLROOM address") can check it really is a
 * SPOOLROOM server before it asks for a pairing code. Says nothing else (no version, no name, no
 * data). Per-IP rate limit like every TV route; no cookies, no Origin check, no database.
 */
export async function GET(request: Request): Promise<Response> {
  await connection();
  const limit = hitTvIpRateLimit("hello", getClientIp(request.headers), TV_RATE_LIMITS.hello);
  if (!limit.allowed) return tvTooMany(limit.retryAfterSec);
  return tvJson(tvHello());
}
