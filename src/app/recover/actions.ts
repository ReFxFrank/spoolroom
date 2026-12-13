"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getDb } from "@/db/client";
import { getClientIp } from "@/lib/auth/client-ip";
import { checkRequestOrigin } from "@/lib/auth/origin";
import { hashPassword, passwordSchema } from "@/lib/auth/password";
import { beginAttempt, formatRetryAfter, markAttemptSucceeded } from "@/lib/auth/rate-limit";
import { completeOwnerRecovery, findUsableRecovery, INVALID_RECOVERY_MESSAGE, RECOVER_RATE_LIMIT } from "@/lib/auth/recovery";
import { startSession } from "@/lib/auth/session";

export type RecoverState = {
  error: string | null;
  /** The link is unknown, used, revoked or expired: the page swaps the form for the generic message. */
  invalid?: boolean;
  fieldErrors: Partial<Record<"password" | "confirm", string>>;
};

const recoverSchema = z
  .object({
    token: z.string().max(128),
    password: passwordSchema,
    confirm: z.string(),
  })
  .refine((v) => v.password === v.confirm, { path: ["confirm"], message: "Passwords don't match." });

function fail(error: string | null, fieldErrors: RecoverState["fieldErrors"] = {}): RecoverState {
  return { error, fieldErrors };
}

/**
 * /recover/<token>: sets a new owner password with a recovery link made on the server
 * (ops/docker/recover-owner.mjs) and signs this browser in as the owner. Public like setup: the
 * link is the credential. Origin-checked; rate limited per IP under the "recover" kind before the
 * token is looked at (record first, flip to success once the token checks out). The link is
 * re-checked and used up inside the transaction that changes the password, which also signs every
 * other owner session out, forgets the owner's known devices and deletes the owner's push
 * subscriptions (src/lib/auth/recovery.ts).
 */
export async function completeRecovery(_prev: RecoverState, formData: FormData): Promise<RecoverState> {
  const requestHeaders = await headers();
  const foreignOrigin = checkRequestOrigin(requestHeaders, { where: "owner recovery" });
  if (foreignOrigin) return fail(foreignOrigin);

  const parsed = recoverSchema.safeParse({
    token: formData.get("token"),
    password: formData.get("password"),
    confirm: formData.get("confirm"),
  });
  if (!parsed.success) {
    const fieldErrors: RecoverState["fieldErrors"] = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path[0];
      if ((key === "password" || key === "confirm") && !fieldErrors[key]) fieldErrors[key] = issue.message;
    }
    if (Object.keys(fieldErrors).length === 0) return { error: INVALID_RECOVERY_MESSAGE, invalid: true, fieldErrors };
    return fail(null, fieldErrors);
  }

  const db = getDb();
  const gate = beginAttempt(db, { ip: getClientIp(requestHeaders), kind: "recover" }, RECOVER_RATE_LIMIT);
  if (!gate.allowed) return fail(`Too many attempts. Try again in ${formatRetryAfter(gate.retryAfterMs)}.`);
  if (!findUsableRecovery(db, parsed.data.token)) return { error: INVALID_RECOVERY_MESSAGE, invalid: true, fieldErrors: {} };
  markAttemptSucceeded(db, gate.attemptId);

  const passwordHash = await hashPassword(parsed.data.password);
  const result = completeOwnerRecovery(db, {
    token: parsed.data.token,
    passwordHash,
    removePasskeys: formData.get("removePasskeys") === "on",
  });
  if (!result.ok) return { error: INVALID_RECOVERY_MESSAGE, invalid: true, fieldErrors: {} };

  await startSession(requestHeaders.get("user-agent"));
  console.info(`[auth] owner account recovered with a server-made link; ${result.passkeysRemoved} owner passkey(s) removed, owner signed out elsewhere`);
  redirect("/setup/passkey?recovered=1");
}
