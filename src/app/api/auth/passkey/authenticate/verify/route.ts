import { cookies, headers } from "next/headers";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/db/client";
import { getClientIp } from "@/lib/auth/client-ip";
import { challengeCookieName, challengeCookieOptions, expired } from "@/lib/auth/cookies";
import { json, jsonError, readJson, rejectForeignOrigin, relyingPartyFor } from "@/lib/auth/http";
import { beginAttempt, formatRetryAfter, markAttemptSucceeded } from "@/lib/auth/rate-limit";
import { safeNextPath } from "@/lib/auth/redirect";
import { startSession } from "@/lib/auth/session";
import { authenticationResponseSchema, verifyAuthentication } from "@/lib/auth/webauthn";

const bodySchema = z.object({ response: authenticationResponseSchema, next: z.string().max(2048).optional() });

const GENERIC_FAILURE = "That passkey didn't work. Try again or use your password.";

/** POST /api/auth/passkey/authenticate/verify — public; finishes a passkey sign-in. */
export async function POST(request: NextRequest) {
  const rejected = rejectForeignOrigin(request);
  if (rejected) return rejected;
  const rp = relyingPartyFor(request);
  if (rp instanceof Response) return rp;

  // Every await that isn't the verification itself happens first, so the rate-limit check and the
  // pending-attempt record below run in one synchronous step.
  const db = getDb();
  const requestHeaders = await headers();
  const cookieStore = await cookies();
  const body = await readJson(request);
  const ip = getClientIp(requestHeaders);

  const gate = beginAttempt(db, { ip, kind: "passkey" });
  if (!gate.allowed) {
    return jsonError(429, `Too many attempts. Try again in ${formatRetryAfter(gate.retryAfterMs)}.`, {
      "Retry-After": String(Math.ceil(gate.retryAfterMs / 1000)),
    });
  }

  const challengeId = cookieStore.get(challengeCookieName())?.value;
  cookieStore.set(challengeCookieName(), "", expired(challengeCookieOptions()));

  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return jsonError(400, GENERIC_FAILURE);

  const result = await verifyAuthentication(db, { rp, challengeId, response: parsed.data.response });
  if (!result.ok) return jsonError(401, GENERIC_FAILURE);
  markAttemptSucceeded(db, gate.attemptId);

  // The credential row decided who this is: the owner or a current household member.
  await startSession(requestHeaders.get("user-agent"), result.actor);
  return json({ ok: true as const, redirectTo: safeNextPath(parsed.data.next) });
}
