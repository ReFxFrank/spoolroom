import type { Metadata } from "next";
import { headers } from "next/headers";
import { connection } from "next/server";
import { Suspense } from "react";
import { getDb } from "@/db/client";
import { getClientIp } from "@/lib/auth/client-ip";
import { countPasskeys } from "@/lib/auth/passkeys";
import { checkRateLimit, formatRetryAfter } from "@/lib/auth/rate-limit";
import { findUsableRecovery, INVALID_RECOVERY_MESSAGE, RECOVER_RATE_LIMIT } from "@/lib/auth/recovery";
import { getSession } from "@/lib/auth/session";
import { getOwnerDisplayName } from "@/lib/inventory/settings";
import { SignOutForm } from "@/components/shell/sign-out-form";
import { AuthFormSkeleton, AuthShell } from "../../login/_components/auth-shell";
import { RecoverForm, RecoveryLinkInvalid } from "./recover-form";

// The token is in the path: "same-origin" sends no Referer to any other site. (Not "no-referrer":
// that makes the browser send Origin: null on this page's form posts, which the Origin check refuses.)
export const metadata: Metadata = { title: "Recover the owner account", robots: { index: false, follow: false }, referrer: "same-origin" };

/**
 * /recover/<token>: owner account recovery with a link made on the server (ops/docker/recover-owner.mjs).
 * Public (src/lib/auth/public-paths.ts), so it checks the token itself and every unknown, used,
 * revoked or expired token gets the same message. Like /join it only READS the rate limit (a GET
 * has no Origin check); the Origin-checked Server Action records attempts.
 */
export default function RecoverPage(props: PageProps<"/recover/[token]">) {
  return (
    <AuthShell title="Recover the owner account" subtitle="Set a new password. Every other sign-in of the owner is signed out.">
      <Suspense fallback={<AuthFormSkeleton />}>
        <RecoverGate params={props.params} />
      </Suspense>
    </AuthShell>
  );
}

async function RecoverGate({ params }: { params: PageProps<"/recover/[token]">["params"] }) {
  const { token } = await params;
  const ip = getClientIp(await headers());
  const session = await getSession();
  await connection();
  const db = getDb();

  const limit = checkRateLimit(db, { ip, kind: "recover" }, RECOVER_RATE_LIMIT);
  if (!limit.allowed) {
    return (
      <p className="notice-error" role="alert">
        Too many attempts. Try again in {formatRetryAfter(limit.retryAfterMs)}.
      </p>
    );
  }
  if (!findUsableRecovery(db, token)) return <RecoveryLinkInvalid message={INVALID_RECOVERY_MESSAGE} />;

  if (session) {
    // Recovering would replace this browser's session: say so instead of silently switching accounts.
    const who = session.actor.kind === "member" ? session.actor.displayName : getOwnerDisplayName(db);
    return (
      <div className="space-y-4" data-testid="recover-signed-in">
        <p className="text-sm text-fg-2">
          This browser is signed in as <span className="font-medium text-fg">{who}</span>. Sign out first, then open the
          recovery link again. It keeps working until it expires.
        </p>
        <SignOutForm />
      </div>
    );
  }

  return <RecoverForm token={token} passkeyCount={countPasskeys(db, null)} />;
}
