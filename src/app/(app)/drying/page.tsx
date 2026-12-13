import { Droplets, MapPin } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { spoolSwatchHex } from "@/components/spool-card";
import { Swatch } from "@/components/swatch";
import { DryingHistory, RunningSessionCard } from "@/components/drying/session-list";
import { StartDryingButton } from "@/components/drying/session-controls";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { Pill } from "@/components/ui/status-pill";
import { getDb } from "@/db/client";
import { attributionNames } from "@/lib/auth/household";
import { requireSession } from "@/lib/auth/session";
import { openTooLongText } from "@/lib/drying/logic";
import { listDryingHistory, listRunningSessions, needsDrying, recentDryingMethods, dryingClock } from "@/lib/drying/service";
import { getDryingOpenDays, getOwnerDisplayName } from "@/lib/inventory/settings";

export const metadata: Metadata = { title: "Drying log" };

/** How many finished sessions the log shows (newest first). */
const HISTORY_LIMIT = 100;

export default function DryingPage() {
  return (
    <>
      <PageHeader title="Drying log" description="What's in the dryer, which open spools have gone too long without drying, and every session so far." />
      <Suspense fallback={<PageSkeleton />}>
        <DryingData />
      </Suspense>
    </>
  );
}

async function DryingData() {
  await requireSession();
  await connection();
  const db = getDb();
  const now = dryingClock();
  const running = listRunningSessions(db);
  const needs = needsDrying(db, now);
  const history = listDryingHistory(db, { limit: HISTORY_LIMIT });
  const methods = recentDryingMethods(db);
  const names = attributionNames(db, getOwnerDisplayName(db));
  const openDays = getDryingOpenDays(db);
  const overrides = Object.keys(openDays.byType).length;

  return (
    <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
      <div className="flex min-w-0 flex-col gap-4">
        <Card aria-labelledby="drying-now">
          <CardHeader>
            <CardTitle id="drying-now">Drying now</CardTitle>
            {running.length > 0 ? <span className="muted text-sm tabular">{running.length} running</span> : null}
          </CardHeader>
          {running.length === 0 ? (
            <p className="muted text-sm">
              Nothing in the dryer. Start a session from a spool&apos;s page, or select spools on Inventory and tap Dry.
            </p>
          ) : (
            <div className="flex flex-col gap-3">
              {running.map((s) => (
                <RunningSessionCard key={s.id} session={s} names={names} now={now} />
              ))}
            </div>
          )}
        </Card>

        <Card aria-labelledby="drying-needs">
          <CardHeader>
            <CardTitle id="drying-needs">Needs drying</CardTitle>
            {needs.length > 0 ? <span className="muted text-sm tabular">{needs.length}</span> : null}
          </CardHeader>
          <p className="muted mb-3 text-sm">
            Open or loaded spools not dried for {openDays.defaultDays} days (SPOOLROOM&apos;s own default
            {overrides > 0 ? `, ${overrides} type${overrides === 1 ? "" : "s"} set differently` : ""}; change it in{" "}
            <Link href="/settings#settings-drying" className="link">
              Settings › Drying
            </Link>
            ). Spools in a dry box location aren&apos;t counted.
          </p>
          {needs.length === 0 ? (
            <p className="text-sm text-fg-2" data-testid="needs-drying-empty">
              Nothing has been open too long.
            </p>
          ) : (
            <>
              <ul className="flex flex-col divide-y divide-line" data-testid="needs-drying">
                {needs.map(({ spool, flag }) => (
                  <li key={spool.id} className="flex flex-col gap-1.5 py-2.5 first:pt-0">
                    <span className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
                      <Link href={`/inventory/${spool.code}`} className="link mono shrink-0 text-sm">
                        {spool.code}
                      </Link>
                      <Swatch name={spool.colorName} hex={spoolSwatchHex(spool)} size="sm" layout="inline" wrap />
                    </span>
                    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted">
                      <Pill tone="amber">{openTooLongText(flag)}</Pill>
                      <span>
                        {spool.brandName} {spool.line ?? spool.material}
                      </span>
                      {spool.locationLabel ? (
                        <span className="inline-flex min-w-0 items-center gap-1">
                          <MapPin className="size-3.5 shrink-0" aria-hidden="true" />
                          <span className="truncate">{spool.locationLabel}</span>
                        </span>
                      ) : null}
                    </span>
                  </li>
                ))}
              </ul>
              <StartDryingButton
                className="mt-3"
                size="block"
                label={needs.length === 1 ? "Dry it" : `Dry these (${needs.length})`}
                methods={methods}
                spools={needs.map(({ spool }) => ({ id: spool.id, code: spool.code, colorName: spool.colorName, hex: spoolSwatchHex(spool) }))}
              />
            </>
          )}
        </Card>
      </div>

      <Card aria-labelledby="drying-history-title">
        <CardHeader>
          <CardTitle id="drying-history-title" className="flex items-center gap-2">
            <Droplets className="size-4 text-fg-muted" aria-hidden="true" />
            History
          </CardTitle>
          {history.length >= HISTORY_LIMIT ? <span className="muted text-xs">Latest {HISTORY_LIMIT}</span> : null}
        </CardHeader>
        <DryingHistory
          sessions={history}
          names={names}
          emptyText="No drying logged yet. Finished sessions and every “Mark dried today” show up here."
        />
      </Card>
    </div>
  );
}
