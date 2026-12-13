import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { getDb } from "@/db/client";
import { ownerExists } from "@/lib/auth/owner";
import { getSetupToken } from "@/lib/auth/setup-token";
import { AuthFormSkeleton, AuthShell } from "../login/_components/auth-shell";
import { SetupForm } from "./setup-form";

export const metadata: Metadata = { title: "Setup", robots: { index: false, follow: false } };

export default function SetupPage() {
  return (
    <AuthShell title="First-run setup" subtitle="Create the owner account. This page disappears once it's done.">
      <Suspense fallback={<AuthFormSkeleton />}>
        <SetupGate />
      </Suspense>
    </AuthShell>
  );
}

async function SetupGate() {
  // better-sqlite3 is synchronous: wait for a real request before touching the database.
  await connection();
  if (ownerExists(getDb())) redirect("/login");

  if (!getSetupToken()) {
    return (
      <div className="space-y-3 text-sm" role="status">
        <p className="font-medium">Setup is disabled.</p>
        <p className="muted">
          Set <code>SETUP_TOKEN</code> in the server&apos;s <code>.env</code> (for example{" "}
          <code>openssl rand -hex 32</code>), restart SPOOLROOM, then reload this page.
        </p>
      </div>
    );
  }
  return <SetupForm />;
}
