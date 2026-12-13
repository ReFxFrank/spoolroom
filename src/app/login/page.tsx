import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { getDb } from "@/db/client";
import { ownerExists } from "@/lib/auth/owner";
import { safeNextPath } from "@/lib/auth/redirect";
import { getSession } from "@/lib/auth/session";
import { SignedOutCleanup } from "@/components/offline/signed-out-cleanup";
import { AuthFormSkeleton, AuthShell } from "./_components/auth-shell";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Sign in", robots: { index: false, follow: false } };

export default function LoginPage(props: PageProps<"/login">) {
  return (
    <AuthShell title="Sign in" subtitle="Use your passkey, or your password as a fallback.">
      <SignedOutCleanup />
      <Suspense fallback={<AuthFormSkeleton />}>
        <LoginGate searchParams={props.searchParams} />
      </Suspense>
    </AuthShell>
  );
}

async function LoginGate({ searchParams }: { searchParams: PageProps<"/login">["searchParams"] }) {
  const params = await searchParams;
  const next = safeNextPath(Array.isArray(params.next) ? params.next[0] : params.next);

  // getSession() reads cookies(), so everything below runs per request.
  if (await getSession()) redirect(next);

  if (!ownerExists(getDb())) {
    return (
      <div className="space-y-4">
        <p className="text-sm">SPOOLROOM hasn&apos;t been set up yet.</p>
        <Link href="/setup" className="btn btn-primary flex min-h-11 w-full items-center justify-center">
          Start first-run setup
        </Link>
      </div>
    );
  }

  return <LoginForm next={next} />;
}
