"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { getClientIp } from "@/lib/auth/client-ip";
import { PASSWORD_MAX_LENGTH } from "@/lib/auth/constants";
import { checkRequestOrigin } from "@/lib/auth/origin";
import { OWNER_ACTOR, type Actor } from "@/lib/auth/actor";
import { findActiveMemberByLoginName, isOwnerLoginName } from "@/lib/auth/household";
import { getOwner } from "@/lib/auth/owner";
import { countPasskeys } from "@/lib/auth/passkeys";
import { verifyAgainstDummy, verifyPassword } from "@/lib/auth/password";
import {
  beginAttempt,
  formatRetryAfter,
  markAttemptSucceeded,
  memberAttemptTarget,
  ownerAttemptTarget,
  unknownNameAttemptTarget,
} from "@/lib/auth/rate-limit";
import { safeNextPath } from "@/lib/auth/redirect";
import { isKnownDeviceRequest, startSession } from "@/lib/auth/session";

/** `name` echoes the submitted Name field, so a failed attempt doesn't clear it (React resets the form). */
export type PasswordLoginState = { error: string | null; name?: string };

/** One message for every owner credential failure (wrong password, no owner, malformed input). */
const GENERIC_FAILURE = "That password didn't work.";
/** One message for every member credential failure (unknown name, no password, wrong password). */
const GENERIC_MEMBER_FAILURE = "That name and password didn't match.";

/**
 * Password sign-in. The optional "name" field picks the account: blank (or "spoolroom", which
 * password managers saved before members existed) is the owner, exactly as before; anything else
 * is a household member's sign-in name. Unknown names and passkey-only members burn the same
 * argon2 work as a real check and get the same message.
 *
 * Rate limiting is per account: the attempt is recorded against the owner, the member, or (for a
 * name nobody has) that name, and the known-device exemption from the global cap only applies when
 * this browser is a known device of that same account. See rate-limit.ts.
 */

export async function passwordLogin(_prev: PasswordLoginState, formData: FormData): Promise<PasswordLoginState> {
  const requestHeaders = await headers();
  const foreignOrigin = checkRequestOrigin(requestHeaders, { where: "password sign-in" });
  if (foreignOrigin) return { error: foreignOrigin };

  const db = getDb();
  const ip = getClientIp(requestHeaders);
  const password = formData.get("password");
  const rawName = formData.get("name");
  const name = typeof rawName === "string" ? rawName.slice(0, 64) : "";
  const asOwner = isOwnerLoginName(name);
  const failed = (error: string): PasswordLoginState => ({ error, name: name.trim() });

  // Which account this attempt is for, for the per-account rate limit.
  const targetMember = asOwner ? undefined : findActiveMemberByLoginName(db, name);
  const target = asOwner ? ownerAttemptTarget() : targetMember ? memberAttemptTarget(targetMember.id) : unknownNameAttemptTarget(name);
  // A browser that has signed in to THIS account before is exempt from the global cap (never the
  // per-IP limit). An unknown name has no account, so no device can be known for it.
  const knownDevice =
    asOwner || targetMember ? await isKnownDeviceRequest({ memberId: targetMember ? targetMember.id : null }) : false;

  // Check and record a pending failure in one synchronous step, before the argon2 await, so
  // concurrent guesses can't all slip past the check.
  const gate = beginAttempt(db, { ip, kind: "password", target, knownDevice });
  if (!gate.allowed) return failed(`Too many attempts. Try again in ${formatRetryAfter(gate.retryAfterMs)}.`);

  let actor: Actor | null = null;
  if (typeof password === "string" && password.length > 0 && password.length <= PASSWORD_MAX_LENGTH) {
    if (asOwner) {
      const owner = getOwner(db);
      const ok = owner ? await verifyPassword(owner.passwordHash, password) : await verifyAgainstDummy(password);
      if (ok) actor = OWNER_ACTOR;
    } else {
      const member = findActiveMemberByLoginName(db, name);
      const ok = member?.passwordHash ? await verifyPassword(member.passwordHash, password) : await verifyAgainstDummy(password);
      // Re-read after the await: a member removed meanwhile must not get a session.
      const current = ok && member ? findActiveMemberByLoginName(db, name) : undefined;
      if (current && current.id === member!.id) actor = { kind: "member", memberId: current.id, displayName: current.displayName };
    }
  }
  if (!actor) return failed(asOwner ? GENERIC_FAILURE : GENERIC_MEMBER_FAILURE);
  markAttemptSucceeded(db, gate.attemptId);

  await startSession(requestHeaders.get("user-agent"), actor);
  const next = safeNextPath(formData.get("next"));
  // Passkeys are the primary sign-in: until one exists, offer to add one right after a password login.
  const memberId = actor.kind === "member" ? actor.memberId : null;
  if (countPasskeys(db, memberId) === 0) redirect(`/setup/passkey?next=${encodeURIComponent(next)}`);
  redirect(next);
}
