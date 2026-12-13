import { cookies, headers } from "next/headers";
import type { NextRequest } from "next/server";
import { getDb } from "@/db/client";
import { getClientIp } from "@/lib/auth/client-ip";
import { challengeCookieName, challengeCookieOptions } from "@/lib/auth/cookies";
import { json, jsonError, rejectForeignOrigin, relyingPartyFor } from "@/lib/auth/http";
import { checkRateLimit, formatRetryAfter } from "@/lib/auth/rate-limit";
import { isKnownDeviceRequest } from "@/lib/auth/session";
import { createAuthenticationOptions } from "@/lib/auth/webauthn";

/** POST /api/auth/passkey/authenticate/options — public; starts a passkey sign-in. */
export async function POST(request: NextRequest) {
  const rejected = rejectForeignOrigin(request);
  if (rejected) return rejected;
  const rp = relyingPartyFor(request);
  if (rp instanceof Response) return rp;

  const db = getDb();
  const ip = getClientIp(await headers());
  const cookieStore = await cookies();
  const limit = checkRateLimit(db, { ip, kind: "passkey" });
  if (!limit.allowed) {
    return jsonError(429, `Too many attempts. Try again in ${formatRetryAfter(limit.retryAfterMs)}.`, {
      "Retry-After": String(Math.ceil(limit.retryAfterMs / 1000)),
    });
  }

  // Null when a stranger's IP or network block holds too many challenges, or the table is full.
  // A known device (a browser that signed in before) is never refused by those caps.
  const trusted = await isKnownDeviceRequest();
  const created = await createAuthenticationOptions(db, rp, { ip, trusted });
  if (!created) return jsonError(429, "Too many passkey requests. Try again in a few minutes.", { "Retry-After": "60" });
  cookieStore.set(challengeCookieName(), created.challengeId, challengeCookieOptions());
  return json(created.options);
}
