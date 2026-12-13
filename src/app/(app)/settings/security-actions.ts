"use server";

/*
 * Settings > Security: the signed-in person's own password (the owner's, or a household member's).
 * Nobody can change anyone else's password here; the owner removes a member instead.
 */

import { headers } from "next/headers";
import { actionFail, actionOk, type ActionState } from "@/components/forms/action-state";
import { getDb } from "@/db/client";
import { getClientIp } from "@/lib/auth/client-ip";
import { HouseholdError, getActiveMember, setMemberPassword } from "@/lib/auth/household";
import { checkRequestOrigin } from "@/lib/auth/origin";
import { getOwner, updateOwnerPassword } from "@/lib/auth/owner";
import { hashPassword, passwordSchema, verifyPassword } from "@/lib/auth/password";
import { beginAttempt, formatRetryAfter, markAttemptSucceeded, memberAttemptTarget, ownerAttemptTarget } from "@/lib/auth/rate-limit";
import { deleteSessionsFor } from "@/lib/auth/session-store";
import { isKnownDeviceRequest, requireSession } from "@/lib/auth/session";

function formText(formData: FormData, key: string): string {
  const v = formData.get(key);
  return typeof v === "string" ? v : "";
}

/**
 * Sets or changes the caller's password. The current password is required whenever one exists
 * (rate limited like sign-in); a passkey-only member sets a first one without it. Afterwards the
 * caller's other sessions are signed out and their known devices forgotten; this browser stays
 * signed in.
 */
export async function changePasswordAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requireSession();
  const requestHeaders = await headers();
  const foreignOrigin = checkRequestOrigin(requestHeaders, { where: "password change" });
  if (foreignOrigin) return actionFail(foreignOrigin);

  const next = formText(formData, "newPassword");
  const parsed = passwordSchema.safeParse(next);
  if (!parsed.success) {
    const message = parsed.error.issues[0]?.message ?? "Check the new password.";
    return actionFail(message, { newPassword: message });
  }
  if (next !== formText(formData, "confirmPassword")) {
    return actionFail("Passwords don't match.", { confirmPassword: "Passwords don't match." });
  }

  const db = getDb();
  const actor = session.actor;
  const memberId = actor?.kind === "member" ? actor.memberId : null;
  let existingHash: string | null;
  if (memberId === null) {
    existingHash = getOwner(db)?.passwordHash ?? null;
    if (!existingHash) return actionFail("Setup isn't finished.");
  } else {
    const member = getActiveMember(db, memberId);
    if (!member) return actionFail("That account no longer exists.");
    existingHash = member.passwordHash;
  }

  if (existingHash) {
    // Counted against this person's own account, like a sign-in (see rate-limit.ts).
    const knownDevice = await isKnownDeviceRequest({ memberId });
    const target = memberId === null ? ownerAttemptTarget() : memberAttemptTarget(memberId);
    const gate = beginAttempt(db, { ip: getClientIp(requestHeaders), kind: "password", target, knownDevice });
    if (!gate.allowed) return actionFail(`Too many attempts. Try again in ${formatRetryAfter(gate.retryAfterMs)}.`);
    const current = formText(formData, "currentPassword");
    if (!current || !(await verifyPassword(existingHash, current))) {
      return actionFail("That isn't your current password.", { currentPassword: "That isn't your current password." });
    }
    markAttemptSucceeded(db, gate.attemptId);
  }

  const passwordHash = await hashPassword(next);
  try {
    if (memberId === null) updateOwnerPassword(db, { passwordHash });
    else setMemberPassword(db, memberId, passwordHash);
  } catch (e) {
    if (e instanceof HouseholdError) return actionFail(e.message);
    throw e;
  }
  deleteSessionsFor(db, memberId, { exceptSessionId: session.sessionId });
  return actionOk(existingHash ? "Password changed. Your other devices are signed out." : "Password set.");
}
