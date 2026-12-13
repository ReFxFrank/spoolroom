import { Library, Plus, SearchX, Star, Tags } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { ProductThumb } from "@/components/pictures/product-thumb";
import { Swatch } from "@/components/swatch";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { hrefWithParam, RowLink, Table, TBody, TCell, TH, THead, TRow } from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";
import { FilterChips } from "@/components/ui/filter-chips";
import { PageHeader } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { Pill } from "@/components/ui/status-pill";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { formatGrams } from "@/lib/format";
import { cn } from "@/lib/utils";
import { listBrands } from "@/lib/inventory/brands";
import { productPictures } from "@/lib/pictures/service";
import type { PictureRef } from "@/lib/pictures/types";
import { listFilamentTypes, listProducts, type ProductListItem } from "@/lib/inventory/products";
import { AddFromCatalog } from "./_components/add-from-catalog";
import { CatalogFilters } from "./_components/catalog-filters";
import {
  DATA_SOURCE_BADGE,
  firstParam,
  parsePositiveId,
  productSubtitle,
  stockLine,
  swatchHexes,
} from "./_components/catalog-helpers";
import { Flash } from "./_components/flash";
import { LinkSuggestions } from "./_components/link-suggestions";

export const metadata: Metadata = { title: "Catalog" };

const FLASH: Record<string, string> = { deleted: "Product deleted" };

export default function CatalogPage(props: PageProps<"/catalog">) {
  return (
    <>
      <PageHeader
        title="Catalog"
        description="Every filament you buy, from any brand."
        actions={
          // Phones: Brands is an icon button (its name stays "Brands") and, below 380 px, "New
          // product" reads "New" (same accessible name), so the three fit on one row at 320 px.
          <>
            <Link href="/catalog/brands" className={cn(buttonVariants({ size: "sm" }), "max-sm:w-11 max-sm:px-0")} title="Brands">
              <Tags className="size-4" aria-hidden="true" />
              <span className="max-sm:sr-only">Brands</span>
            </Link>
            <AddFromCatalog />
            <Link href="/catalog/new" className={buttonVariants({ variant: "primary", size: "sm" })}>
              <Plus className="size-4" aria-hidden="true" />
              <span>
                New<span className="max-[379px]:sr-only"> product</span>
              </span>
            </Link>
          </>
        }
      />
      <Suspense fallback={<ListSkeleton />}>
        <CatalogList searchParams={props.searchParams} />
      </Suspense>
    </>
  );
}

async function CatalogList({ searchParams }: { searchParams: PageProps<"/catalog">["searchParams"] }) {
  await requireSession();
  const sp = await searchParams;
  await connection();

  const q = firstParam(sp.q)?.slice(0, 200);
  const brandId = parsePositiveId(sp.brand) ?? undefined;
  const material = firstParam(sp.material)?.slice(0, 60);
  const archived = firstParam(sp.archived) === "1";
  const filtered = Boolean(q || brandId || material || archived);

  const db = getDb();
  const products = listProducts(db, { q, brandId, material, includeArchived: archived });
  // One query for the pictures of every listed product.
  const pictures = productPictures(
    db,
    products.map((p) => p.id),
  );
  const brands = listBrands(db, { includeArchived: true });
  const materials = listFilamentTypes(db);
  const flash = FLASH[firstParam(sp.saved) ?? ""] ?? null;

  if (!filtered && products.length === 0) {
    return (
      <>
        <Flash message={flash} />
        <Card>
          <EmptyState
            icon={Library}
            title="No products yet"
            description="A product is one filament you buy: brand, material, color and net weight are all it needs. Any brand works. Pick it from the filament catalog, or enter it yourself."
            actions={
              <>
                <AddFromCatalog size="default" variant="primary" />
                <Link href="/catalog/new" className={buttonVariants({ variant: "secondary" })}>
                  <Plus className="size-[1.125rem]" aria-hidden="true" />
                  Enter it yourself
                </Link>
                <Link href="/catalog/brands" className="link inline-flex min-h-11 items-center text-sm lg:min-h-0">
                  Manage brands
                </Link>
              </>
            }
          />
        </Card>
      </>
    );
  }

  // Chip links keep the other filters but never the one-off ?saved flag.
  const params = { ...sp, saved: undefined };
  const materialChips = [
    { key: "all", label: "All materials", href: hrefWithParam("/catalog", params, "material", null), selected: !material },
    ...materials.map((m) => ({
      key: m,
      label: m,
      href: hrefWithParam("/catalog", params, "material", m),
      selected: material?.toLowerCase() === m.toLowerCase(),
    })),
  ];

  return (
    <div className="flex flex-col gap-4">
      <Flash message={flash} />
      <CatalogFilters
        key={`${q ?? ""}|${brandId ?? ""}|${material ?? ""}|${archived}`}
        q={q}
        brandId={brandId}
        material={material}
        archived={archived}
        brands={brands.map((b) => ({ id: b.id, name: b.name, archived: b.archivedAt !== null }))}
      />
      {materials.length > 1 ? <FilterChips label="Material" chips={materialChips} /> : null}
      {!filtered ? <LinkSuggestions products={products} /> : null}

      <p className="muted text-sm" aria-live="polite">
        {products.length} product{products.length === 1 ? "" : "s"}
        {filtered ? (
          <>
            {" · "}
            <Link href="/catalog" className="link">
              Clear filters
            </Link>
          </>
        ) : null}
      </p>

      {products.length === 0 ? (
        <Card>
          <EmptyState
            icon={SearchX}
            title="No products match"
            description="Try a different search, or add the product if it's new."
            actions={
              <Link href="/catalog/new" className={buttonVariants({ variant: "primary" })}>
                <Plus className="size-[1.125rem]" aria-hidden="true" />
                New product
              </Link>
            }
          />
        </Card>
      ) : (
        <>
          <ProductCards products={products} pictures={pictures} />
          <ProductTable products={products} pictures={pictures} />
        </>
      )}
    </div>
  );
}

/** Where an imported product's facts came from (nothing for products added by hand). */
function SourceBadge({ product, className }: { product: Pick<ProductListItem, "dataSource">; className?: string }) {
  const label = DATA_SOURCE_BADGE[product.dataSource];
  if (!label) return null;
  return (
    <Pill tone="blue" className={className}>
      <span className="sr-only">Source: </span>
      {label}
    </Pill>
  );
}

function StapleMark({ on }: { on: boolean }) {
  if (!on) return null;
  return (
    <span className="inline-flex items-center" title="Staple">
      <Star className="size-4 fill-current text-warning" aria-hidden="true" />
      <span className="sr-only">Staple</span>
    </span>
  );
}

/** Phone list: one tappable card per product. */
function ProductCards({ products, pictures }: { products: readonly ProductListItem[]; pictures: ReadonlyMap<number, PictureRef> }) {
  return (
    <ul className="surface divide-y divide-line lg:hidden" aria-label="Products">
      {products.map((p) => (
        <li key={p.id}>
          <Link href={`/catalog/${p.id}`} className="flex flex-col gap-2 px-4 py-3.5 active:bg-press">
            <div className="flex items-start justify-between gap-3">
              <ProductThumb product={p} picture={pictures.get(p.id)} />
              <Swatch name={p.colorName} hex={swatchHexes(p)} size="lg" className="min-w-0 flex-1" />
              <div className="flex shrink-0 items-center gap-2 pt-1">
                <SourceBadge product={p} />
                {p.archivedAt ? <Pill tone="muted">Archived</Pill> : null}
                <StapleMark on={p.isStaple} />
              </div>
            </div>
            <div className="min-w-0">
              <p className="truncate text-[0.9375rem] font-medium text-fg">
                {p.brandName} <span className="font-normal text-fg-2">{productSubtitle(p)}</span>
              </p>
              <p className="muted mt-0.5 text-sm tabular">
                {formatGrams(p.netWeightG)} net · {stockLine(p.counts)}
                {p.inStock > 0 ? ` · ${formatGrams(p.gramsOnHand)} on hand` : ""}
              </p>
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function Count({ n }: { n: number }) {
  return n ? <>{n}</> : <span className="text-fg-muted">0</span>;
}

/** Desktop list: dense table, whole row clickable. */
function ProductTable({ products, pictures }: { products: readonly ProductListItem[]; pictures: ReadonlyMap<number, PictureRef> }) {
  return (
    <div className="hidden lg:block">
      <Table aria-label="Products">
        <THead>
          <TRow>
            <TH>Color</TH>
            <TH>Product</TH>
            <TH numeric>Net</TH>
            <TH numeric>Sealed</TH>
            <TH numeric>Open</TH>
            <TH numeric>Loaded</TH>
            <TH numeric>On hand</TH>
            <TH align="center">
              <span className="sr-only">Staple</span>
              <Star className="mx-auto size-3.5" aria-hidden="true" />
            </TH>
          </TRow>
        </THead>
        <TBody>
          {products.map((p) => (
            <TRow key={p.id} interactive>
              <TCell className="max-w-[16rem]">
                {/* The visible color name and hex stay part of the link name (WCAG 2.5.3); the brand and line lead for screen readers. */}
                <RowLink href={`/catalog/${p.id}`}>
                  <span className="sr-only">{p.brandName} {productSubtitle(p)}, </span>
                  <span className="flex items-center gap-3">
                    <ProductThumb product={p} picture={pictures.get(p.id)} size="xs" />
                    <Swatch name={p.colorName} hex={swatchHexes(p)} size="sm" />
                  </span>
                </RowLink>
              </TCell>
              <TCell>
                <span className="font-medium text-fg">{p.brandName}</span>{" "}
                <span className="text-fg-2">{productSubtitle(p)}</span>
                <SourceBadge product={p} className="ml-2" />
                {p.archivedAt ? (
                  <Pill tone="muted" className="ml-2">
                    Archived
                  </Pill>
                ) : null}
              </TCell>
              <TCell numeric>{formatGrams(p.netWeightG)}</TCell>
              <TCell numeric>
                <Count n={p.counts.sealed} />
              </TCell>
              <TCell numeric>
                <Count n={p.counts.open} />
              </TCell>
              <TCell numeric>
                <Count n={p.counts.loaded} />
              </TCell>
              <TCell numeric>{p.inStock > 0 ? formatGrams(p.gramsOnHand) : <span className="text-fg-muted">—</span>}</TCell>
              <TCell align="center">
                <StapleMark on={p.isStaple} />
              </TCell>
            </TRow>
          ))}
        </TBody>
      </Table>
    </div>
  );
}

function ListSkeleton() {
  return (
    <div role="status" aria-label="Loading products" className="flex flex-col gap-4">
      <Skeleton className="h-11 w-full" />
      <div className="surface flex flex-col gap-4 p-4">
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className="flex items-center gap-3">
            <Skeleton className="size-10 rounded-full" />
            <div className="flex flex-1 flex-col gap-1.5">
              <Skeleton className="h-3.5 w-2/5" />
              <Skeleton className="h-3 w-1/3" />
            </div>
          </div>
        ))}
      </div>
      <span className="sr-only">Loading…</span>
    </div>
  );
}
