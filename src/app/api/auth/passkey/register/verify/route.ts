import { cookies } from "next/headers";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/db/client";
import { challengeCookieName, challengeCookieOptions, expired } from "@/lib/auth/cookies";
import { json, jsonError, readJson, rejectForeignOrigin, relyingPartyFor, requireApiSession } from "@/lib/auth/http";
import { passkeyNicknameSchema } from "@/lib/auth/passkeys";
import { registrationResponseSchema, verifyRegistration } from "@/lib/auth/webauthn";

const bodySchema = z.object({ response: registrationResponseSchema, nickname: passkeyNicknameSchema.optional() });

/** POST /api/auth/passkey/register/verify — signed in; stores the new passkey as the caller's. */
export async function POST(request: NextRequest) {
  const rejected = rejectForeignOrigin(request);
  if (rejected) return rejected;
  const session = await requireApiSession();
  if (session instanceof Response) return session;
  const rp = relyingPartyFor(request);
  if (rp instanceof Response) return rp;

  const cookieStore = await cookies();
  const challengeId = cookieStore.get(challengeCookieName())?.value;
  cookieStore.set(challengeCookieName(), "", expired(challengeCookieOptions()));

  const parsed = bodySchema.safeParse(await readJson(request));
  if (!parsed.success) return jsonError(400, "Invalid passkey response.");

  const result = await verifyRegistration(getDb(), {
    rp,
    challengeId,
    response: parsed.data.response,
    nickname: parsed.data.nickname,
    userAgent: request.headers.get("user-agent"),
    actor: session.actor,
  });
  if (!result.ok) return jsonError(400, result.error);
  return json({ passkey: result.passkey }, 201);
}
