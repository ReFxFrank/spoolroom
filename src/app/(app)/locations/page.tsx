import { MapPin, Plus, Printer } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Row, Rows } from "@/components/ui/rows";
import { MoreLink, Section } from "@/components/ui/section";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { listLocationTree, listPrinters } from "@/lib/inventory/locations";
import { listSpools, type SpoolListItem } from "@/lib/inventory/spools";
import { productPictures } from "@/lib/pictures/service";
import { AmsMap } from "./_components/ams-map";
import { ContentSkeleton } from "./_components/content-skeleton";
import { LocationTree } from "./_components/location-tree";
import { slotPictures, toSlotCandidates, toUnitItems } from "./_lib/views";

export const metadata: Metadata = { title: "Locations" };

export default function LocationsPage({ searchParams }: PageProps<"/locations">) {
  return (
    <>
      <PageHeader
        title="Locations"
        actions={
          <>
            <Link href="/locations/printers/new" className={buttonVariants({ variant: "secondary" })}>
              <Printer className="size-4" aria-hidden="true" />
              Add printer
            </Link>
            <Link href="/locations/new" className={buttonVariants({ variant: "primary" })}>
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

  const byLocation = new Map<number, SpoolListItem[]>();
  for (const s of spools) {
    if (s.locationId === null) continue;
    const list = byLocation.get(s.locationId) ?? [];
    list.push(s);
    byLocation.set(s.locationId, list);
  }
  const candidates = toSlotCandidates(spools);
  const pictures = slotPictures(db, printers);
  const shelfPictures = productPictures(db, spools.filter((s) => s.locationId !== null).map((s) => s.productId));
  const unplaced = spools.filter((s) => s.locationId === null && s.status !== "empty" && s.status !== "ordered").length;

  return (
    <div className="flex flex-col gap-9">
      {tree.length === 0 ? (
        <EmptyState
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
        <div className="flex flex-col gap-7">
          <LocationTree nodes={tree} spoolsByLocation={byLocation} pictures={shelfPictures} />
        </div>
      )}

      <div>
        {unplaced > 0 ? (
          <Rows closed>
            <Row title={`${unplaced === 1 ? "1 spool has" : `${unplaced} spools have`} no location yet.`} href="/inventory" />
          </Rows>
        ) : null}
        <Link
          href={showArchived ? "/locations" : "/locations?archived=1"}
          className="link inline-flex min-h-11 items-center text-sm lg:min-h-9"
          scroll={false}
        >
          {showArchived ? "Hide archived" : "Show archived"}
        </Link>
      </div>

      <Section
        title="Printers"
        description="Tap an empty slot to load a spool by hand. Bambu printers connected in Settings › Printers fill their slots by themselves."
      >
        {printers.length === 0 ? (
          <EmptyState
            icon={Printer}
            title="No printers yet"
            description="Add your printer and its AMS to track which spool sits in each slot. Works with any filament brand."
            actions={
              <Link href="/locations/printers/new" className={buttonVariants({ variant: "primary" })}>
                Add a printer
              </Link>
            }
          />
        ) : (
          <div className="grid gap-9 lg:grid-cols-2">
            {printers.map((p) => (
              <section key={p.id} aria-labelledby={`printer-${p.id}`} className="min-w-0">
                <div className="section-head mb-2 flex-wrap">
                  <div className="min-w-0 [flex:1_1_9rem]">
                    <h3 id={`printer-${p.id}`} className="headline [overflow-wrap:anywhere]">
                      {p.name}
                    </h3>
                    <p className="caption">{p.model}</p>
                  </div>
                  <MoreLink href={`/locations/printers/${p.id}`} aria-label={`Manage ${p.name}`}>
                    Manage
                  </MoreLink>
                </div>
                {p.units.length === 0 ? (
                  <p className="muted text-sm">
                    No AMS added.{" "}
                    <Link href={`/locations/printers/${p.id}`} className="link">
                      Add an AMS unit
                    </Link>
                  </p>
                ) : (
                  <AmsMap units={toUnitItems(p, pictures)} candidates={candidates} unitAs="h4" />
                )}
              </section>
            ))}
          </div>
        )}
      </Section>
    </div>
  );
}
