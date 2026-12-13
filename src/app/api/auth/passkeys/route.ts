import { getDb } from "@/db/client";
import { actorMemberId } from "@/lib/auth/actor";
import { json, requireApiSession } from "@/lib/auth/http";
import { listPasskeys } from "@/lib/auth/passkeys";

/** GET /api/auth/passkeys — signed in; lists the caller's own passkeys (no key material). */
export async function GET() {
  const session = await requireApiSession();
  if (session instanceof Response) return session;
  return json({ passkeys: listPasskeys(getDb(), actorMemberId(session.actor)) });
}
