import { connection } from "next/server";
import { getDb } from "@/db/client";
import { getClientIp } from "@/lib/auth/client-ip";
import { isJsonRequest, logTvError, readTvJson, tvError, tvJson, tvTooMany, tvUnsupportedType } from "@/lib/tv/http";
import { pollPairing } from "@/lib/tv/pairing";
import { hitTvIpRateLimit, TV_RATE_LIMITS } from "@/lib/tv/rate-limit";

/**
 * POST /api/tv/pair/poll — public, poll token in the JSON body (docs/tv-api.md; any other
 * Content-Type is a 415). Answers { status: "pending" | "expired" }, or once, after the owner
 * approved the code, { status: "approved", token }. Polling faster than intervalMs / 2 gets a 429;
 * per-IP limit too.
 */
export async function POST(request: Request): Promise<Response> {
  await connection();
  if (!isJsonRequest(request)) return tvUnsupportedType();
  const ip = getClientIp(request.headers);
  const limit = hitTvIpRateLimit("pair-poll", ip, TV_RATE_LIMITS.pairPoll);
  if (!limit.allowed) return tvTooMany(limit.retryAfterSec);

  const body = await readTvJson(request);
  if (body === undefined || body === null || typeof body !== "object" || Array.isArray(body)) {
    return tvError(400, "Send the poll token as JSON (pollToken).");
  }
  const pollToken = (body as Record<string, unknown>).pollToken;
  if (typeof pollToken !== "string" || pollToken.length === 0 || pollToken.length > 200) {
    return tvError(400, "Send the poll token as JSON (pollToken).");
  }
  try {
    const result = pollPairing(getDb(), pollToken);
    if (result.status === "too_fast") return tvTooMany(result.retryAfterSec);
    if (result.status === "approved") return tvJson({ status: "approved", token: result.token });
    return tvJson({ status: result.status });
  } catch (e) {
    logTvError("pair/poll", e);
    return tvError(500, "SPOOLROOM couldn't check the pairing. The TV tries again by itself.");
  }
}
