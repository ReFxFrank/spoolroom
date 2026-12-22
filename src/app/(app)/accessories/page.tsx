import { Plus, Wrench } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { InstalledCard } from "@/components/accessories/installed-card";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Row, Rows } from "@/components/ui/rows";
import { Section } from "@/components/ui/section";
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
          <Link href="/accessories/new" className={buttonVariants({ variant: "primary" })}>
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
    <div className="flex flex-col gap-9">
      {low.length > 0 ? (
        <Section title="Time to reorder" data-testid="accessory-reorder">
          <Rows closed>
            {low.map((g) => (
              <Row key={g.specKey} title={g.title} hot sub={`${g.inStock.length} spare${g.inStock.length === 1 ? "" : "s"}, alert below ${g.minInStock}`} />
            ))}
          </Rows>
        </Section>
      ) : null}

      <div className="grid gap-9 lg:grid-cols-2 lg:items-start">
        <Section
          title="On the printers"
          description={
            <>
              Hours count from the prints SPOOLROOM records, plus a starting figure you can set under{" "}
              <Link href="/maintenance" className="link">
                Maintenance
              </Link>
              .
            </>
          }
        >
          {printers.length === 0 ? (
            <p className="text-sm text-fg-2">
              No printers yet. Add one under{" "}
              <Link href="/locations" className="link">
                Locations
              </Link>{" "}
              or connect your Bambu account.
            </p>
          ) : (
            <div className="flex flex-col gap-6">
              {printers.map((p) => (
                <InstalledCard key={p.printerId} printer={p} check={checks.find((c) => c.printerId === p.printerId) ?? null} returnTo="/accessories" visuals={visuals} />
              ))}
            </div>
          )}
        </Section>

        <div className="flex min-w-0 flex-col gap-9">
          {stock.length === 0 ? (
            <EmptyState
              icon={Wrench}
              title="No hotends or plates yet"
              description="Add the hotends and build plates you own, spares included. Each one keeps its own print hours."
              actions={
                <Link href="/accessories/new" className={buttonVariants({ variant: "primary" })}>
                  Add hotend or plate
                </Link>
              }
            />
          ) : (
            (["hotend", "build_plate"] as const).map((kind) => {
              const groups = stock.filter((g) => g.kind === kind);
              if (groups.length === 0) return null;
              return (
                <Section key={kind} title={kind === "hotend" ? "Hotends" : "Build plates"}>
                  <div className="flex flex-col gap-6">
                    {groups.map((g) => (
                      <StockGroupList key={g.specKey} group={g} visuals={visuals} />
                    ))}
                  </div>
                </Section>
              );
            })
          )}

          {archived.length > 0 ? (
            <Section title="Archived">
              <Rows closed>
                {archived.map((a) => (
                  <Row
                    key={a.id}
                    href={`/accessories/${a.id}`}
                    leading={<AccessoryPicture a={a} visuals={visuals} size="sm" className="places-thumb" />}
                    title={a.title}
                    sub={a.label}
                    value={formatHours(a.hours)}
                  />
                ))}
              </Rows>
            </Section>
          ) : null}
          <Link href={showArchived ? "/accessories" : "/accessories?archived=1"} className="link inline-flex min-h-11 items-center self-start text-sm lg:min-h-9" scroll={false}>
            {showArchived ? "Hide archived" : "Show archived"}
          </Link>
        </div>
      </div>
    </div>
  );
}

function StockGroupList({ group, visuals }: { group: StockGroup; visuals: AccessoryVisuals }) {
  const spec = group.spec;
  return (
    <section aria-label={group.title} data-testid={`stock-${group.specKey}`} className="min-w-0">
      <div className="mb-1 flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 className="row-title">{group.title}</h3>
        <p className="caption">
          {group.inStock.length} in stock · {group.installed.length} installed
          {group.low ? <span className="font-semibold text-hot"> · Reorder</span> : null}
        </p>
      </div>
      {group.inStock.length + group.installed.length > 0 ? (
        <Rows>
          {[...group.installed, ...group.inStock].map((a) => {
            const catalog = accessoryCatalogName(a, visuals);
            return (
              <Row
                key={a.id}
                href={`/accessories/${a.id}`}
                leading={<AccessoryPicture a={a} visuals={visuals} size="sm" className="places-thumb" />}
                title={a.label ?? `#${a.id}`}
                sub={
                  <>
                    {catalog ? <span className="block">{catalog}</span> : null}
                    {a.installedPrinterName ? `On ${a.installedPrinterName}` : (a.locationName ?? "No place set")}
                    {a.fitsModels.length ? ` · fits ${a.fitsModels.join(", ")}` : ""}
                  </>
                }
                value={formatHours(a.hours).replace(" ", "\u00a0")}
              />
            );
          })}
        </Rows>
      ) : (
        <p className="text-sm text-fg-2">None left.</p>
      )}
      <details className="places-disclose">
        <summary>
          <span>{group.minInStock ? `Keep ${group.minInStock} in stock` : "No reorder alert"}</span>
          <span className="link">{group.minInStock ? "Change" : "Set"}</span>
        </summary>
        <StockRuleForm
          kind={spec.kind}
          nozzleDiameterMm={spec.nozzleDiameterMm !== null ? formatDiameter(spec.nozzleDiameterMm) : ""}
          nozzleMaterial={spec.nozzleMaterial ?? ""}
          plateType={spec.plateType ?? ""}
          minInStock={group.minInStock}
        />
      </details>
    </section>
  );
}
