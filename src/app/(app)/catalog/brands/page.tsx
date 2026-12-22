import { Plus, Tags } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { buttonVariants } from "@/components/ui/button";
import { RowLink, Table, TBody, TCell, TH, THead, TRow } from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";
import { FilterChips } from "@/components/ui/filter-chips";
import { PageHeader } from "@/components/ui/page-header";
import { Row, Rows } from "@/components/ui/rows";
import { Skeleton } from "@/components/ui/skeleton";
import { Pill } from "@/components/ui/status-pill";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { formatGrams } from "@/lib/format";
import { listBrands, type BrandListItem } from "@/lib/inventory/brands";
import { firstParam } from "../_components/catalog-helpers";
import { Flash } from "../_components/flash";

export const metadata: Metadata = { title: "Brands" };

const FLASH: Record<string, string> = {
  created: "Brand added",
  updated: "Brand saved",
  deleted: "Brand deleted",
};

export default function BrandsPage(props: PageProps<"/catalog/brands">) {
  return (
    <>
      <PageHeader
        title="Brands"
        description="Set each brand's empty spool weight once and weigh-ins work for all its products."
        actions={
          <Link href="/catalog/brands/new" className={buttonVariants({ variant: "primary", size: "sm" })}>
            <Plus className="size-4" aria-hidden="true" />
            New brand
          </Link>
        }
      />
      <Suspense fallback={<BrandsSkeleton />}>
        <BrandList searchParams={props.searchParams} />
      </Suspense>
    </>
  );
}

async function BrandList({ searchParams }: { searchParams: PageProps<"/catalog/brands">["searchParams"] }) {
  await requireSession();
  const sp = await searchParams;
  await connection();
  const showArchived = firstParam(sp.archived) === "1";
  const all = listBrands(getDb(), { includeArchived: true });
  const brands = showArchived ? all : all.filter((b) => b.archivedAt === null);
  const archivedCount = all.length - all.filter((b) => b.archivedAt === null).length;
  const flash = FLASH[firstParam(sp.saved) ?? ""] ?? null;

  if (all.length === 0) {
    return (
      <>
        <Flash message={flash} />
        <EmptyState
          icon={Tags}
          title="No brands yet"
          description="Add one here, or just type a new brand name while adding a product."
          actions={
            <Link href="/catalog/brands/new" className={buttonVariants({ variant: "primary" })}>
              <Plus className="size-[1.125rem]" aria-hidden="true" />
              Add a brand
            </Link>
          }
        />
      </>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <Flash message={flash} />
      {archivedCount > 0 ? (
        <FilterChips
          label="Show"
          chips={[
            { key: "active", label: "Active", href: "/catalog/brands", selected: !showArchived },
            {
              key: "all",
              label: "Include archived",
              href: "/catalog/brands?archived=1",
              selected: showArchived,
              count: archivedCount,
            },
          ]}
        />
      ) : null}

      <Rows className="catalog-list lg:hidden" aria-label="Brands">
        {brands.map((b) => (
          <Row
            key={b.id}
            href={`/catalog/brands/${b.id}/edit`}
            title={b.name}
            sub={
              <>
                {emptySpoolText(b)}
                {b.archivedAt ? <Pill tone="quiet" className="ml-2">Archived</Pill> : null}
              </>
            }
            value={productCount(b)}
            valueSub={`${b.spoolCount} spool${b.spoolCount === 1 ? "" : "s"}`}
          />
        ))}
      </Rows>

      <div className="hidden lg:block">
        <Table aria-label="Brands">
          <THead>
            <TRow>
              <TH>Brand</TH>
              <TH numeric>Empty spool</TH>
              <TH numeric>Products</TH>
              <TH numeric>Spools</TH>
              <TH>Website</TH>
            </TRow>
          </THead>
          <TBody>
            {brands.map((b) => (
              <TRow key={b.id} interactive>
                <TCell>
                  <RowLink href={`/catalog/brands/${b.id}/edit`} className="font-medium text-fg">
                    {b.name}
                  </RowLink>
                  {b.archivedAt ? (
                    <Pill tone="quiet" className="ml-2">
                      Archived
                    </Pill>
                  ) : null}
                </TCell>
                <TCell numeric>
                  {b.defaultEmptySpoolWeightG !== null ? (
                    formatGrams(b.defaultEmptySpoolWeightG)
                  ) : (
                    <span className="text-fg-muted">Not set</span>
                  )}
                </TCell>
                <TCell numeric>{b.productCount}</TCell>
                <TCell numeric>{b.spoolCount}</TCell>
                <TCell className="max-w-[16rem] truncate text-fg-muted">{b.website ? hostOf(b.website) : "—"}</TCell>
              </TRow>
            ))}
          </TBody>
        </Table>
      </div>
    </div>
  );
}

function productCount(b: BrandListItem): string {
  return `${b.productCount} product${b.productCount === 1 ? "" : "s"}`;
}

function emptySpoolText(b: BrandListItem): string {
  return b.defaultEmptySpoolWeightG !== null
    ? `Empty spool ${formatGrams(b.defaultEmptySpoolWeightG)}`
    : "Empty spool weight not set";
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function BrandsSkeleton() {
  return (
    <div role="status" aria-label="Loading brands" className="flex flex-col gap-6 py-3">
      {Array.from({ length: 4 }, (_, i) => (
        <div key={i} className="flex flex-col gap-1.5">
          <Skeleton className="h-3.5 w-1/3" />
          <Skeleton className="h-3 w-1/2" />
        </div>
      ))}
      <span className="sr-only">Loading…</span>
    </div>
  );
}
