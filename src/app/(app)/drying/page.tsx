import { inArray } from "drizzle-orm";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { DryingBar } from "@/components/drying/drying-progress";
import { SessionControls, StartDryingButton } from "@/components/drying/session-controls";
import { DryingHistory } from "@/components/drying/session-list";
import { spoolSwatchHex } from "@/components/pictures/specs";
import { ProductThumb } from "@/components/pictures/product-thumb";
import { Shelf, SpoolStand } from "@/components/spools/stand";
import { SwatchHex } from "@/components/swatch";
import { PageHeader } from "@/components/ui/page-header";
import { Row, Rows } from "@/components/ui/rows";
import { Section } from "@/components/ui/section";
import { getDb } from "@/db/client";
import { spools } from "@/db/schema/inventory";
import { attributionName, attributionNames } from "@/lib/auth/household";
import { requireSession } from "@/lib/auth/session";
import { openTooLongText } from "@/lib/drying/logic";
import { listDryingHistory, listRunningSessions, needsDrying, recentDryingMethods, dryingClock } from "@/lib/drying/service";
import { formatReady } from "@/lib/format";
import { selectSpoolItems } from "@/lib/inventory/queries";
import { getDryingOpenDays, getOwnerDisplayName } from "@/lib/inventory/settings";
import { productPictures } from "@/lib/pictures/service";
import { DryingTime } from "./_components/drying-time";

export const metadata: Metadata = { title: "Drying log" };

/** How many finished sessions the log shows (newest first). */
const HISTORY_LIMIT = 100;

export default function DryingPage() {
  return (
    <div className="flex flex-col gap-9">
      <PageHeader title="Drying log" className="mb-0 lg:mb-0" />
      <Suspense fallback={<PageSkeleton />}>
        <DryingData />
      </Suspense>
    </div>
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
  // One query for the spools in the dryer and those waiting for it.
  const ids = [...running.flatMap((s) => s.spools.map((x) => x.id)), ...needs.map((n) => n.spool.id)];
  const items = new Map((ids.length ? selectSpoolItems(db, inArray(spools.id, ids)) : []).map((s) => [s.id, s]));
  const pictures = productPictures(
    db,
    [...items.values()].map((s) => s.productId),
  );

  return (
    <>
      {running.length === 0 ? (
        <Section title="Drying now">
          <p className="muted text-sm">
            Nothing in the dryer. Start a session from a spool&apos;s page, or select spools on Inventory and tap Dry.
          </p>
        </Section>
      ) : (
        running.map((session) => {
          const readyAt = session.plannedMinutes !== null ? session.startedAt + session.plannedMinutes * 60_000 : null;
          const details = [
            session.temperatureC !== null ? `${session.temperatureC} °C` : null,
            session.method,
            names.show ? `by ${attributionName(names, session.startedByMemberId)}` : null,
          ]
            .filter(Boolean)
            .join(" · ");
          const label = session.spools.length === 1 ? session.spools[0].code : `${session.spools.length} spools`;
          return (
            <Section key={session.id} title="Drying now" data-testid="running-session">
              <div className="flex flex-col gap-4">
                <DryingTime startedAt={session.startedAt} plannedMinutes={session.plannedMinutes} serverNow={now} />
                <div className="max-w-md">
                  <DryingBar startedAt={session.startedAt} plannedMinutes={session.plannedMinutes} serverNow={now} />
                </div>
                <Shelf aria-label="Spools" className="orders-shelf">
                  {session.spools.map((ref) => {
                    const s = items.get(ref.id);
                    if (!s) return null;
                    return (
                      <li key={ref.id}>
                        <Link href={`/inventory/${s.code}`} className="stand-cell">
                          <SpoolStand
                            spool={s}
                            picture={pictures.get(s.productId)}
                            turn="row"
                            facts={
                              <>
                                <span className="stand-grams">{s.code}</span>
                                <span>
                                  {s.brandName} {s.line ?? s.material}
                                </span>
                              </>
                            }
                          />
                        </Link>
                      </li>
                    );
                  })}
                </Shelf>
                <p className="caption break-words">
                  {details ? <span className="block">{details}</span> : null}
                  Started {formatReady(session.startedAt, now)}
                  {readyAt !== null && readyAt > now ? ` · ready ${formatReady(readyAt, now)}` : ""}
                </p>
                {session.note ? <p className="text-sm break-words whitespace-pre-line text-fg-2">{session.note}</p> : null}
                <div className="max-w-md">
                  <SessionControls sessionKey={session.key} label={label} />
                </div>
              </div>
            </Section>
          );
        })
      )}

      <div className="grid grid-cols-1 gap-9 lg:grid-cols-2 lg:items-start lg:gap-12">
        <Section title="Needs drying" count={needs.length > 0 ? needs.length : undefined}>
          {needs.length === 0 ? (
            <p className="text-sm text-fg-2" data-testid="needs-drying-empty">
              Nothing has been open too long.
            </p>
          ) : (
            <>
              <Rows data-testid="needs-drying">
                {needs.map(({ spool, flag }) => {
                  const item = items.get(spool.id);
                  return (
                    <Row
                      key={spool.id}
                      href={`/inventory/${spool.code}`}
                      leading={item ? <ProductThumb product={item} picture={pictures.get(item.productId)} /> : null}
                      title={spool.colorName}
                      sub={
                        <>
                          <SwatchHex name={spool.colorName} hex={spoolSwatchHex(spool)} />
                          <span className="block text-(--hot)">{openTooLongText(flag)}</span>
                          <span className="block">
                            {spool.code} · {spool.brandName} {spool.line ?? spool.material}
                            {spool.locationLabel ? ` · ${spool.locationLabel}` : ""}
                          </span>
                        </>
                      }
                    />
                  );
                })}
              </Rows>
              <StartDryingButton
                className="mt-3"
                size="block"
                label={needs.length === 1 ? "Dry it" : `Dry these (${needs.length})`}
                methods={methods}
                spools={needs.map(({ spool }) => ({ id: spool.id, code: spool.code, colorName: spool.colorName, hex: spoolSwatchHex(spool) }))}
              />
            </>
          )}
          <p className="caption mt-3">
            Open or loaded spools not dried for {openDays.defaultDays} days (SPOOLROOM&apos;s own default
            {overrides > 0 ? `, ${overrides} type${overrides === 1 ? "" : "s"} set differently` : ""}; change it in{" "}
            <Link href="/settings#settings-drying" className="link">
              Settings › Drying
            </Link>
            ). Spools in a dry box location aren&apos;t counted.
          </p>
        </Section>

        <Section title="History" action={history.length >= HISTORY_LIMIT ? <span className="muted text-xs">Latest {HISTORY_LIMIT}</span> : undefined}>
          <DryingHistory
            sessions={history}
            names={names}
            emptyText="No drying logged yet. Finished sessions and every “Mark dried today” show up here."
          />
        </Section>
      </div>
    </>
  );
}
