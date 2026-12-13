import { cookies, headers } from "next/headers";
import type { NextRequest } from "next/server";
import { getDb } from "@/db/client";
import { getClientIp } from "@/lib/auth/client-ip";
import { challengeCookieName, challengeCookieOptions } from "@/lib/auth/cookies";
import { json, rejectForeignOrigin, relyingPartyFor, requireApiSession } from "@/lib/auth/http";
import { createRegistrationOptions } from "@/lib/auth/webauthn";

/** POST /api/auth/passkey/register/options — signed in; starts adding a passkey for the caller. */
export async function POST(request: NextRequest) {
  const rejected = rejectForeignOrigin(request);
  if (rejected) return rejected;
  const session = await requireApiSession();
  if (session instanceof Response) return session;
  const rp = relyingPartyFor(request);
  if (rp instanceof Response) return rp;

  const ip = getClientIp(await headers());
  const cookieStore = await cookies();
  const { options, challengeId } = await createRegistrationOptions(getDb(), rp, { ip, actor: session.actor });
  cookieStore.set(challengeCookieName(), challengeId, challengeCookieOptions());
  return json(options);
}
