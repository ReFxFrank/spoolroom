import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { connection } from "next/server";
import { Suspense } from "react";
import { getDb } from "@/db/client";
import { getClientIp } from "@/lib/auth/client-ip";
import { findUsableInvite } from "@/lib/auth/household";
import { INVALID_INVITE_MESSAGE, JOIN_RATE_LIMIT } from "@/lib/auth/join";
import { checkRateLimit, formatRetryAfter } from "@/lib/auth/rate-limit";
import { getSession } from "@/lib/auth/session";
import { getOwnerDisplayName } from "@/lib/inventory/settings";
import { SignOutForm } from "@/components/shell/sign-out-form";
import { AuthFormSkeleton, AuthShell } from "../../login/_components/auth-shell";
import { JoinForm } from "./join-form";

export const metadata: Metadata = { title: "Join SPOOLROOM", robots: { index: false, follow: false } };

/**
 * /join/<token>: the household invite page. Public (src/lib/auth/public-paths.ts), so it checks
 * the token itself and every unknown, used, revoked or expired token gets the same message. It only
 * READS the join rate limit: a plain GET has no Origin check (any page can embed it), so it never
 * records a failure. Failures are recorded by the Origin-checked POST routes (/api/auth/join/*),
 * under their own "join" kind, which never counts toward password or passkey sign-in.
 */
export default function JoinPage(props: PageProps<"/join/[token]">) {
  return (
    <AuthShell title="Join SPOOLROOM" subtitle="Your own sign-in for the household's filament.">
      <Suspense fallback={<AuthFormSkeleton />}>
        <JoinGate params={props.params} />
      </Suspense>
    </AuthShell>
  );
}

async function JoinGate({ params }: { params: PageProps<"/join/[token]">["params"] }) {
  const { token } = await params;
  const ip = getClientIp(await headers());
  const session = await getSession();
  await connection();
  const db = getDb();

  const limit = checkRateLimit(db, { ip, kind: "join" }, JOIN_RATE_LIMIT);
  if (!limit.allowed) {
    return (
      <p className="notice-error" role="alert">
        Too many attempts. Try again in {formatRetryAfter(limit.retryAfterMs)}.
      </p>
    );
  }
  const invite = findUsableInvite(db, token);
  if (!invite) {
    return (
      <div className="space-y-4" data-testid="invite-invalid">
        <p className="text-sm text-fg-2" role="alert">
          {INVALID_INVITE_MESSAGE}
        </p>
        <Link href="/login" className="btn btn-secondary flex min-h-11 w-full items-center justify-center">
          Go to sign in
        </Link>
      </div>
    );
  }

  const ownerName = getOwnerDisplayName(db);
  if (session) {
    // Accepting would replace this browser's session: say so instead of silently switching accounts.
    const who = session.actor.kind === "member" ? session.actor.displayName : ownerName;
    return (
      <div className="space-y-4" data-testid="invite-signed-in">
        <p className="text-sm text-fg-2">
          This browser is signed in as <span className="font-medium text-fg">{who}</span>. To accept the invite for{" "}
          <span className="font-medium text-fg">{invite.displayName}</span>, sign out first, then open the link again (or
          open it on {invite.displayName}&apos;s own phone).
        </p>
        <SignOutForm />
      </div>
    );
  }

  return <JoinForm token={token} displayName={invite.displayName} ownerName={ownerName} />;
}
