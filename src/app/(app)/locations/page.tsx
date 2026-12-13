import { ChevronRight, MapPin, Plus, Printer } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { listLocationTree, listPrinters } from "@/lib/inventory/locations";
import { listSpools } from "@/lib/inventory/spools";
import { AmsMap } from "./_components/ams-map";
import { ContentSkeleton } from "./_components/content-skeleton";
import { LocationTree } from "./_components/location-tree";
import type { SlotSpool } from "./_components/types";
import { slotPictures, toSlotCandidates, toSlotSpool, toUnitItems } from "./_lib/views";

export const metadata: Metadata = { title: "Locations" };

export default function LocationsPage({ searchParams }: PageProps<"/locations">) {
  return (
    <>
      <PageHeader
        title="Locations"
        actions={
          <>
            <Link href="/locations/printers/new" className={buttonVariants({ variant: "secondary", size: "sm" })}>
              <Printer className="size-4" aria-hidden="true" />
              Add printer
            </Link>
            <Link href="/locations/new" className={buttonVariants({ variant: "primary", size: "sm" })}>
              <Plus className="size-4" aria-hidden="true" />
              Add location
            </Link>
          </>
        }
      />
      <Suspense fallback={<ContentSkeleton />}>
        <LocationsContent searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function LocationsContent({ searchParams }: { searchParams: PageProps<"/locations">["searchParams"] }) {
  await requireSession();
  const sp = await searchParams;
  const showArchived = sp.archived === "1";
  await connection();
  const db = getDb();

  const tree = listLocationTree(db, { includeArchived: showArchived });
  const printers = listPrinters(db);
  const spools = listSpools(db, { sort: "color" });

  const byLocation = new Map<number, SlotSpool[]>();
  for (const s of spools) {
    if (s.locationId === null) continue;
    const list = byLocation.get(s.locationId) ?? [];
    list.push(toSlotSpool(s));
    byLocation.set(s.locationId, list);
  }
  const candidates = toSlotCandidates(spools);
  const pictures = slotPictures(db, printers);
  const unplaced = spools.filter((s) => s.locationId === null && s.status !== "empty" && s.status !== "ordered").length;

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:items-start">
      <Card aria-labelledby="storage-title">
        <CardHeader>
          <CardTitle id="storage-title">Storage</CardTitle>
          <Link
            href={showArchived ? "/locations" : "/locations?archived=1"}
            className="link inline-flex min-h-11 items-center text-sm lg:min-h-0"
            scroll={false}
          >
            {showArchived ? "Hide archived" : "Show archived"}
          </Link>
        </CardHeader>
        {tree.length === 0 ? (
          <EmptyState
            className="py-6"
            icon={MapPin}
            title="No shelves or dry boxes yet"
            description="Add the places you keep filament so every spool can be found."
            actions={
              <Link href="/locations/new" className={buttonVariants({ variant: "primary" })}>
                Add a location
              </Link>
            }
          />
        ) : (
          <LocationTree nodes={tree} spoolsByLocation={byLocation} />
        )}
        {unplaced > 0 ? (
          <p className="muted mt-3 border-t border-line pt-3 text-sm">
            {unplaced === 1 ? "1 spool has" : `${unplaced} spools have`} no location yet.
          </p>
        ) : null}
      </Card>

      <section aria-labelledby="printers-title" className="flex flex-col gap-4">
        <div className="flex items-end justify-between gap-3">
          <div>
            <h2 id="printers-title" className="section-title">
              Printers
            </h2>
            <p className="muted mt-0.5 text-sm">
              Tap an empty slot to load a spool by hand. Bambu printers connected in Settings › Printers fill their slots by themselves.
            </p>
          </div>
        </div>
        {printers.length === 0 ? (
          <Card>
            <EmptyState
              className="py-6"
              icon={Printer}
              title="No printers yet"
              description="Add your printer and its AMS to track which spool sits in each slot. Works with any filament brand."
              actions={
                <Link href="/locations/printers/new" className={buttonVariants({ variant: "primary" })}>
                  Add a printer
                </Link>
              }
            />
          </Card>
        ) : (
          printers.map((p) => (
            <Card key={p.id} aria-labelledby={`printer-${p.id}`}>
              <CardHeader>
                <div className="min-w-0">
                  <CardTitle id={`printer-${p.id}`} className="truncate">
                    {p.name}
                  </CardTitle>
                  <p className="muted text-xs">{p.model}</p>
                </div>
                <Link
                  href={`/locations/printers/${p.id}`}
                  className="link inline-flex min-h-11 shrink-0 items-center gap-0.5 text-sm lg:min-h-0"
                  aria-label={`Manage ${p.name}`}
                >
                  Manage
                  <ChevronRight className="size-4" aria-hidden="true" />
                </Link>
              </CardHeader>
              {p.units.length === 0 ? (
                <p className="muted text-sm">
                  No AMS added.{" "}
                  <Link href={`/locations/printers/${p.id}`} className="link">
                    Add an AMS unit
                  </Link>
                </p>
              ) : (
                <AmsMap units={toUnitItems(p, pictures)} candidates={candidates} />
              )}
            </Card>
          ))
        )}
      </section>
    </div>
  );
}
