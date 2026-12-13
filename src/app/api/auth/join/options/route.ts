import { cookies, headers } from "next/headers";
import type { NextRequest } from "next/server";
import { getDb } from "@/db/client";
import { getClientIp } from "@/lib/auth/client-ip";
import { joinChallengeCookieName, joinChallengeCookieOptions } from "@/lib/auth/cookies";
import { findActiveMemberByLoginName, findUsableInvite, inviteNameConflict, loginNameSchema } from "@/lib/auth/household";
import { json, jsonError, readJson, rejectForeignOrigin, relyingPartyFor } from "@/lib/auth/http";
import { INVALID_INVITE_MESSAGE, JOIN_RATE_LIMIT, joinOptionsBodySchema, type JoinErrorBody } from "@/lib/auth/join";
import { beginAttempt, formatRetryAfter, markAttemptSucceeded } from "@/lib/auth/rate-limit";
import { createJoinRegistrationOptions } from "@/lib/auth/webauthn";

/**
 * POST /api/auth/join/options — public, invite token required; starts creating the new member's
 * passkey. Body: { token, loginName }. Rate limited per IP (JOIN_RATE_LIMIT); an unknown, used,
 * revoked or expired token gets one generic 404.
 */
export async function POST(request: NextRequest) {
  const rejected = rejectForeignOrigin(request);
  if (rejected) return rejected;
  const rp = relyingPartyFor(request);
  if (rp instanceof Response) return rp;

  // Every await except the WebAuthn options happens first, so the gate below is one synchronous step.
  const db = getDb();
  const ip = getClientIp(await headers());
  const cookieStore = await cookies();
  const body = joinOptionsBodySchema.safeParse(await readJson(request));

  const gate = beginAttempt(db, { ip, kind: "join" }, JOIN_RATE_LIMIT);
  if (!gate.allowed) {
    return jsonError(429, `Too many attempts. Try again in ${formatRetryAfter(gate.retryAfterMs)}.`, {
      "Retry-After": String(Math.ceil(gate.retryAfterMs / 1000)),
    });
  }
  const invite = body.success ? findUsableInvite(db, body.data.token) : null;
  if (!body.success || !invite) return jsonError(404, INVALID_INVITE_MESSAGE);
  markAttemptSucceeded(db, gate.attemptId);

  const login = loginNameSchema.safeParse(body.data.loginName);
  if (!login.success) {
    return json<JoinErrorBody>({ error: login.error.issues[0]?.message ?? "Pick a sign-in name.", field: "loginName" }, 400);
  }
  if (findActiveMemberByLoginName(db, login.data)) {
    return json<JoinErrorBody>({ error: "That sign-in name is taken. Pick another.", field: "loginName" }, 409);
  }
  // Refuse before the browser creates a passkey, so the person isn't left with an orphaned one.
  const conflict = inviteNameConflict(db, invite);
  if (conflict) return json<JoinErrorBody>({ error: conflict, field: "displayName" }, 409);

  const created = await createJoinRegistrationOptions(db, rp, {
    ip,
    webauthnUserId: invite.webauthnUserId,
    loginName: login.data,
    displayName: invite.displayName,
  });
  if (!created) return jsonError(429, "Too many passkey requests. Try again in a few minutes.", { "Retry-After": "60" });
  cookieStore.set(joinChallengeCookieName(), created.challengeId, joinChallengeCookieOptions());
  return json(created.options);
}
