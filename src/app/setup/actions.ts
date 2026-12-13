"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getDb } from "@/db/client";
import { getClientIp } from "@/lib/auth/client-ip";
import { checkRequestOrigin } from "@/lib/auth/origin";
import { createOwner, ownerExists } from "@/lib/auth/owner";
import { hashPassword, passwordSchema } from "@/lib/auth/password";
import { beginAttempt, formatRetryAfter, markAttemptSucceeded } from "@/lib/auth/rate-limit";
import { startSession } from "@/lib/auth/session";
import { getSetupToken, verifySetupToken } from "@/lib/auth/setup-token";

export type SetupState = {
  error: string | null;
  fieldErrors: Partial<Record<"token" | "password" | "confirm", string>>;
};

const setupSchema = z
  .object({
    token: z.string().min(1, "Enter the setup token.").max(512),
    password: passwordSchema,
    confirm: z.string(),
  })
  .refine((v) => v.password === v.confirm, { path: ["confirm"], message: "Passwords don't match." });

function fail(error: string | null, fieldErrors: SetupState["fieldErrors"] = {}): SetupState {
  return { error, fieldErrors };
}

export async function completeSetup(_prev: SetupState, formData: FormData): Promise<SetupState> {
  const requestHeaders = await headers();
  const foreignOrigin = checkRequestOrigin(requestHeaders, { where: "setup" });
  if (foreignOrigin) return fail(foreignOrigin);

  const expectedToken = getSetupToken();
  if (!expectedToken) return fail("Setup is disabled: SETUP_TOKEN is not set on the server.");

  const db = getDb();
  if (ownerExists(db)) redirect("/login");

  const ip = getClientIp(requestHeaders);
  const parsed = setupSchema.safeParse({
    token: formData.get("token"),
    password: formData.get("password"),
    confirm: formData.get("confirm"),
  });
  if (!parsed.success) {
    const fieldErrors: SetupState["fieldErrors"] = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path[0];
      if ((key === "token" || key === "password" || key === "confirm") && !fieldErrors[key]) fieldErrors[key] = issue.message;
    }
    return fail(null, fieldErrors);
  }

  // Per-IP limit only (setup is not in the global cap: SETUP_TOKEN is 256-bit). The attempt is
  // recorded as a failure before anything else happens and flipped once the token checks out.
  const gate = beginAttempt(db, { ip, kind: "setup" });
  if (!gate.allowed) return fail(`Too many attempts. Try again in ${formatRetryAfter(gate.retryAfterMs)}.`);
  if (!verifySetupToken(parsed.data.token, expectedToken)) return fail(null, { token: "That setup token is not correct." });
  markAttemptSucceeded(db, gate.attemptId);

  const created = createOwner(db, { passwordHash: await hashPassword(parsed.data.password) });
  if (!created) redirect("/login");

  await startSession(requestHeaders.get("user-agent"));
  redirect("/setup/passkey?welcome=1");
}
