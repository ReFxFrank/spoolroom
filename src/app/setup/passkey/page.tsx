import type { Metadata } from "next";
import { Suspense } from "react";
import { getDb } from "@/db/client";
import { actorMemberId } from "@/lib/auth/actor";
import { countPasskeys } from "@/lib/auth/passkeys";
import { safeNextPath } from "@/lib/auth/redirect";
import { requireSession } from "@/lib/auth/session";
import { AuthFormSkeleton, AuthShell } from "../../login/_components/auth-shell";
import { AddPasskey } from "./add-passkey";

export const metadata: Metadata = { title: "Add a passkey", robots: { index: false, follow: false } };

/**
 * Offered right after setup, after an owner recovery and after any password sign-in while the person (the owner or a
 * household member) has no passkey of their own; also the "Add a passkey" page from Settings.
 * /setup/* is public in the proxy, so this page enforces the session itself.
 */
export default function AddPasskeyPage(props: PageProps<"/setup/passkey">) {
  return (
    <AuthShell
      title="Add a passkey"
      subtitle="Sign in with Face ID, Touch ID, Windows Hello or your phone instead of typing a password."
    >
      <Suspense fallback={<AuthFormSkeleton />}>
        <PasskeyGate searchParams={props.searchParams} />
      </Suspense>
    </AuthShell>
  );
}

async function PasskeyGate({ searchParams }: { searchParams: PageProps<"/setup/passkey">["searchParams"] }) {
  const session = await requireSession();
  const params = await searchParams;
  const next = safeNextPath(Array.isArray(params.next) ? params.next[0] : params.next);
  // welcome=1: right after first-run setup; recovered=1: right after an owner recovery (/recover/<token>).
  const notice =
    params.welcome === "1"
      ? "Account created and signed in"
      : params.recovered === "1" && session.actor.kind === "owner"
        ? "Owner account recovered. You are signed in here; every other owner sign-in was signed out and alert notifications were turned off on the owner's devices (turn them on again in Settings › Alerts on each device you use)."
        : null;
  return <AddPasskey next={next} notice={notice} existingCount={countPasskeys(getDb(), actorMemberId(session.actor))} />;
}
