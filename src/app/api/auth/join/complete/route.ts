import { cookies, headers } from "next/headers";
import type { NextRequest } from "next/server";
import { getDb } from "@/db/client";
import { getClientIp } from "@/lib/auth/client-ip";
import { expired, joinChallengeCookieName, joinChallengeCookieOptions } from "@/lib/auth/cookies";
import { findUsableInvite, joinHousehold, loginNameSchema, type VerifiedPasskey } from "@/lib/auth/household";
import { json, jsonError, readJson, rejectForeignOrigin, relyingPartyFor } from "@/lib/auth/http";
import { INVALID_INVITE_MESSAGE, JOIN_RATE_LIMIT, joinCompleteBodySchema, type JoinErrorBody } from "@/lib/auth/join";
import { hashPassword, passwordSchema } from "@/lib/auth/password";
import { beginAttempt, formatRetryAfter, markAttemptSucceeded } from "@/lib/auth/rate-limit";
import { startSession } from "@/lib/auth/session";
import { checkRegistrationResponse } from "@/lib/auth/webauthn";

function fieldError(status: number, field: NonNullable<JoinErrorBody["field"]>, error: string) {
  return json<JoinErrorBody>({ error, field }, status);
}

/**
 * POST /api/auth/join/complete — public, invite token required; turns the invite into a household
 * member and signs them in. Body: { token, loginName, password?, confirm?, passkey?: { response,
 * nickname? } }; a passkey (from /api/auth/join/options), a password, or both. Same per-IP rate
 * limit and generic invalid-invite answer as the options route. The invite is re-checked and used
 * up inside the transaction that creates the member, so it works exactly once.
 */
export async function POST(request: NextRequest) {
  const rejected = rejectForeignOrigin(request);
  if (rejected) return rejected;

  const db = getDb();
  const requestHeaders = await headers();
  const ip = getClientIp(requestHeaders);
  const cookieStore = await cookies();
  const body = joinCompleteBodySchema.safeParse(await readJson(request));

  const gate = beginAttempt(db, { ip, kind: "join" }, JOIN_RATE_LIMIT);
  if (!gate.allowed) {
    return jsonError(429, `Too many attempts. Try again in ${formatRetryAfter(gate.retryAfterMs)}.`, {
      "Retry-After": String(Math.ceil(gate.retryAfterMs / 1000)),
    });
  }
  const challengeId = cookieStore.get(joinChallengeCookieName())?.value;
  if (body.success && body.data.passkey) cookieStore.set(joinChallengeCookieName(), "", expired(joinChallengeCookieOptions()));
  if (!body.success || !findUsableInvite(db, body.data.token)) return jsonError(404, INVALID_INVITE_MESSAGE);
  markAttemptSucceeded(db, gate.attemptId);
  const input = body.data;

  const login = loginNameSchema.safeParse(input.loginName);
  if (!login.success) return fieldError(400, "loginName", login.error.issues[0]?.message ?? "Pick a sign-in name.");

  const password = input.password ?? "";
  if (password !== "") {
    const parsed = passwordSchema.safeParse(password);
    if (!parsed.success) return fieldError(400, "password", parsed.error.issues[0]?.message ?? "Check the password.");
    if (password !== (input.confirm ?? "")) return fieldError(400, "confirm", "Passwords don't match.");
  }
  if (password === "" && !input.passkey) return fieldError(400, "password", "Create a passkey or a password (or both).");

  let passkey: VerifiedPasskey | null = null;
  if (input.passkey) {
    const rp = relyingPartyFor(request);
    if (rp instanceof Response) return rp;
    const checked = await checkRegistrationResponse(db, {
      rp,
      challengeId,
      response: input.passkey.response,
      nickname: input.passkey.nickname,
      userAgent: requestHeaders.get("user-agent"),
    });
    if (!checked.ok) return fieldError(400, "passkey", checked.error);
    passkey = checked.passkey;
  }

  const passwordHash = password !== "" ? await hashPassword(password) : null;
  const result = joinHousehold(db, { token: input.token, loginName: login.data, passwordHash, passkey });
  if (!result.ok) {
    if (result.reason === "invalid_invite") return jsonError(404, INVALID_INVITE_MESSAGE);
    return fieldError(result.field === "loginName" ? 409 : 400, result.field, result.message);
  }

  const { member } = result;
  await startSession(requestHeaders.get("user-agent"), { kind: "member", memberId: member.id, displayName: member.displayName });
  console.info(`[auth] household member ${member.id} joined`);
  return json({ ok: true as const, redirectTo: "/" });
}
