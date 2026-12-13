import { CircleAlert, Plus, Wrench } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { InstalledCard } from "@/components/accessories/installed-card";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Pill } from "@/components/ui/status-pill";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { upkeepClock } from "@/lib/accessories/hours";
import { formatHours } from "@/lib/accessories/hours-math";
import { nozzleReports } from "@/lib/accessories/nozzle";
import { accessoryStock, installedOnPrinters, listAccessories, type StockGroup } from "@/lib/accessories/service";
import { formatDiameter } from "@/lib/accessories/spec";
import { StockRuleForm } from "./_components/stock-rule-form";
import { AccessoryPicture, accessoryCatalogName } from "@/components/accessories/accessory-picture";
import { accessoryVisuals, type AccessoryVisuals } from "@/lib/accessories/visuals";

export const metadata: Metadata = { title: "Accessories" };

export default function AccessoriesPage({ searchParams }: PageProps<"/accessories">) {
  return (
    <>
      <PageHeader
        title="Accessories"
        description="Hotends and build plates: what you have, where it is, and what's on each printer."
        actions={
          <Link href="/accessories/new" className={buttonVariants({ variant: "primary", size: "sm" })}>
            <Plus className="size-4" aria-hidden="true" />
            Add hotend or plate
          </Link>
        }
      />
      <Suspense fallback={<PageSkeleton />}>
        <AccessoriesData searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function AccessoriesData({ searchParams }: { searchParams: PageProps<"/accessories">["searchParams"] }) {
  await requireSession();
  const sp = await searchParams;
  const showArchived = sp.archived === "1";
  await connection();
  const db = getDb();
  const now = upkeepClock();
  const stock = accessoryStock(db, now);
  const printers = installedOnPrinters(db, now);
  const checks = nozzleReports(db).filter((c) => c.open);
  const archived = showArchived ? listAccessories(db, { includeArchived: true, now }).filter((a) => a.archivedAt !== null) : [];
  const low = stock.filter((g) => g.low);
  const visuals = accessoryVisuals(db, [
    ...stock.flatMap((g) => [...g.installed, ...g.inStock]),
    ...printers.flatMap((p) => [p.hotend, p.plate]),
    ...archived,
  ]);

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:items-start lg:gap-5">
      <div className="flex min-w-0 flex-col gap-4">
        {low.length > 0 ? (
          <Card aria-labelledby="acc-reorder" data-testid="accessory-reorder">
            <CardTitle id="acc-reorder" className="flex items-center gap-2">
              <CircleAlert className="size-4 text-warning" aria-hidden="true" />
              Time to reorder
            </CardTitle>
            <ul className="mt-2 flex flex-col gap-1">
              {low.map((g) => (
                <li key={g.specKey} className="text-sm text-fg">
                  {g.title}: {g.inStock.length} spare{g.inStock.length === 1 ? "" : "s"}, alert below {g.minInStock}
                </li>
              ))}
            </ul>
          </Card>
        ) : null}

        {stock.length === 0 ? (
          <Card>
            <EmptyState
              className="py-6"
              icon={Wrench}
              title="No hotends or plates yet"
              description="Add the hotends and build plates you own, spares included. Each one keeps its own print hours."
              actions={
                <Link href="/accessories/new" className={buttonVariants({ variant: "primary" })}>
                  Add hotend or plate
                </Link>
              }
            />
          </Card>
        ) : (
          (["hotend", "build_plate"] as const).map((kind) => {
            const groups = stock.filter((g) => g.kind === kind);
            if (groups.length === 0) return null;
            return (
              <section key={kind} aria-labelledby={`acc-${kind}`} className="flex flex-col gap-3">
                <h2 id={`acc-${kind}`} className="section-title">
                  {kind === "hotend" ? "Hotends" : "Build plates"}
                </h2>
                {groups.map((g) => (
                  <StockGroupCard key={g.specKey} group={g} visuals={visuals} />
                ))}
              </section>
            );
          })
        )}

        {archived.length > 0 ? (
          <Card aria-labelledby="acc-archived">
            <CardTitle id="acc-archived">Archived</CardTitle>
            <ul className="mt-2 flex flex-col divide-y divide-line">
              {archived.map((a) => (
                <li key={a.id}>
                  <Link href={`/accessories/${a.id}`} className="flex min-h-11 items-center justify-between gap-3 py-2 text-sm hover:underline">
                    <AccessoryPicture a={a} visuals={visuals} size="xs" />
                    <span className="min-w-0 flex-1">
                      {a.title}
                      {a.label ? <span className="text-fg-muted"> · {a.label}</span> : null}
                    </span>
                    <span className="text-xs text-fg-muted tabular">{formatHours(a.hours)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        ) : null}
        <Link href={showArchived ? "/accessories" : "/accessories?archived=1"} className="link inline-flex min-h-11 items-center self-start text-sm lg:min-h-0" scroll={false}>
          {showArchived ? "Hide archived" : "Show archived"}
        </Link>
      </div>

      <section aria-labelledby="acc-printers" className="flex min-w-0 flex-col gap-3">
        <div>
          <h2 id="acc-printers" className="section-title">
            On the printers
          </h2>
          <p className="muted mt-0.5 text-sm">
            Hours count from the prints SPOOLROOM records, plus a starting figure you can set under{" "}
            <Link href="/maintenance" className="link">
              Maintenance
            </Link>
            .
          </p>
        </div>
        {printers.length === 0 ? (
          <Card>
            <p className="text-sm text-fg-2">
              No printers yet. Add one under{" "}
              <Link href="/locations" className="link">
                Locations
              </Link>{" "}
              or connect your Bambu account.
            </p>
          </Card>
        ) : (
          printers.map((p) => <InstalledCard key={p.printerId} printer={p} check={checks.find((c) => c.printerId === p.printerId) ?? null} returnTo="/accessories" visuals={visuals} />)
        )}
      </section>
    </div>
  );
}

function StockGroupCard({ group, visuals }: { group: StockGroup; visuals: AccessoryVisuals }) {
  const spec = group.spec;
  return (
    <Card aria-label={group.title} data-testid={`stock-${group.specKey}`}>
      <CardHeader className="mb-2 flex-wrap">
        <div className="min-w-0">
          <h3 className="text-base font-semibold text-fg">{group.title}</h3>
          <p className="muted text-xs tabular">
            {group.inStock.length} in stock · {group.installed.length} installed
          </p>
        </div>
        {group.low ? <Pill tone="amber">Reorder</Pill> : null}
      </CardHeader>
      {group.inStock.length + group.installed.length > 0 ? (
        <ul className="flex flex-col divide-y divide-line">
          {[...group.installed, ...group.inStock].map((a) => (
            <li key={a.id}>
              <Link
                href={`/accessories/${a.id}`}
                className="-mx-2 flex min-h-11 items-center justify-between gap-3 rounded-md px-2 py-2 transition-colors duration-150 ease-out hover:bg-hover"
              >
                <AccessoryPicture a={a} visuals={visuals} size="sm" />
                <span className="min-w-0 flex-1 text-sm">
                  <span className="text-fg">{a.label ?? `#${a.id}`}</span>
                  {accessoryCatalogName(a, visuals) ? <span className="block truncate text-xs text-fg-2">{accessoryCatalogName(a, visuals)}</span> : null}
                  <span className="block text-xs text-fg-muted">
                    {a.installedPrinterName ? `On ${a.installedPrinterName}` : (a.locationName ?? "No place set")}
                    {a.fitsModels.length ? ` · fits ${a.fitsModels.join(", ")}` : ""}
                  </span>
                </span>
                <span className="shrink-0 text-xs text-fg-muted tabular">{formatHours(a.hours)}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-fg-2">None left.</p>
      )}
      <StockRuleForm
        kind={spec.kind}
        nozzleDiameterMm={spec.nozzleDiameterMm !== null ? formatDiameter(spec.nozzleDiameterMm) : ""}
        nozzleMaterial={spec.nozzleMaterial ?? ""}
        plateType={spec.plateType ?? ""}
        minInStock={group.minInStock}
      />
    </Card>
  );
}
