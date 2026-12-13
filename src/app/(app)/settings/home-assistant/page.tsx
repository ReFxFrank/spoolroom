import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { getDb } from "@/db/client";
import { Card, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { askOwnerText, isOwnerActor } from "@/lib/auth/actor";
import { getAppOrigin } from "@/lib/auth/config";
import { requireSession } from "@/lib/auth/session";
import { HA_STATE_PATH } from "@/lib/ha/format";
import { listHaTokens, MAX_HA_TOKENS } from "@/lib/ha/tokens";
import { getOwnerDisplayName } from "@/lib/inventory/settings";
import { HaSettings } from "./ha-settings";

export const metadata: Metadata = { title: "Home Assistant · Settings" };

export default function HomeAssistantSettingsPage() {
  return (
    <>
      {/* Phones get "‹ Settings" in the top bar; only desktop needs this one. */}
      <Link href="/settings" className="link mb-2 hidden min-h-8 items-center gap-1.5 text-sm lg:inline-flex">
        <ArrowLeft className="size-4" aria-hidden="true" />
        Settings
      </Link>
      <PageHeader
        title="Home Assistant"
        description="Show spool levels, low stock, prints and maintenance in Home Assistant, read-only."
      />
      <Suspense fallback={<PageSkeleton />}>
        <HomeAssistantData />
      </Suspense>
    </>
  );
}

async function HomeAssistantData() {
  const session = await requireSession();
  await connection();
  const db = getDb();
  if (!isOwnerActor(session.actor)) {
    return (
      <Card className="max-w-3xl" aria-labelledby="ha-member">
        <CardTitle id="ha-member">Tokens</CardTitle>
        <p className="mt-2 text-sm text-fg-2" data-testid="ha-member-note">
          {askOwnerText(getOwnerDisplayName(db), "make a Home Assistant token")}
        </p>
      </Card>
    );
  }
  // APP_URL's origin; in development without APP_URL, the address this page was opened at.
  const h = await headers();
  const origin = getAppOrigin() ?? `${h.get("x-forwarded-proto") ?? "http"}://${h.get("host") ?? "localhost:3000"}`;
  return <HaSettings tokens={listHaTokens(db)} stateUrl={`${origin}${HA_STATE_PATH}`} max={MAX_HA_TOKENS} />;
}
