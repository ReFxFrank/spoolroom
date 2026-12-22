import { ChevronRight, Library, Plus, SearchX, Star, Tags } from "lucide-react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { Figure } from "@/components/motion/rolling-number";
import { ProductThumb } from "@/components/pictures/product-thumb";
import { Swatch, SwatchHex } from "@/components/swatch";
import { buttonVariants } from "@/components/ui/button";
import { hrefWithParam, RowLink, Table, TBody, TCell, TH, THead, TRow } from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";
import { FilterChips } from "@/components/ui/filter-chips";
import { PageHeader } from "@/components/ui/page-header";
import { Rows } from "@/components/ui/rows";
import { Skeleton } from "@/components/ui/skeleton";
import { Pill } from "@/components/ui/status-pill";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { isPhoneUserAgent } from "@/lib/device";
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
        className="mb-4"
        actions={
          // Phones: Brands is an icon button (its name stays "Brands") and, below 430 px, "New
          // product" reads "New" (same accessible name), so the three fit on one row at 320 px.
          <div className="catalog-head-actions flex flex-wrap items-center">
            <Link href="/catalog/brands" className={cn(buttonVariants({ size: "sm" }), "max-sm:w-11 max-sm:px-0")} title="Brands">
              <Tags className="size-4" aria-hidden="true" />
              <span className="max-sm:sr-only">Brands</span>
            </Link>
            <AddFromCatalog />
            <Link href="/catalog/new" className={buttonVariants({ variant: "primary", size: "sm" })}>
              <Plus className="size-4" aria-hidden="true" />
              <span>
                New<span className="max-[429px]:sr-only"> product</span>
              </span>
            </Link>
          </div>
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
  const phone = isPhoneUserAgent((await headers()).get("user-agent"));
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
              <Link href="/catalog/brands" className="link inline-flex min-h-11 items-center text-sm lg:min-h-6">
                Manage brands
              </Link>
            </>
          }
        />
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
      <p className="catalog-count" aria-live="polite">
        <Figure value={String(products.length)} />{" "}
        <span>product{products.length === 1 ? "" : "s"}</span>
        {filtered ? (
          <Link href="/catalog" className="link ml-2 font-normal">
            Clear filters
          </Link>
        ) : null}
      </p>
      <CatalogFilters
        q={q}
        brandId={brandId}
        material={material}
        archived={archived}
        brands={brands.map((b) => ({ id: b.id, name: b.name, archived: b.archivedAt !== null }))}
      />
      {materials.length > 1 ? <FilterChips label="Material" chips={materialChips} /> : null}

      {products.length === 0 ? (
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
      ) : (
        <>
          <ProductRows products={products} pictures={pictures} />
          {phone ? null : <ProductTable products={products} pictures={pictures} />}
        </>
      )}

      {!filtered ? <LinkSuggestions products={products} /> : null}
    </div>
  );
}

/** Where an imported product's facts came from (nothing for products added by hand). */
function SourceBadge({ product, className }: { product: Pick<ProductListItem, "dataSource">; className?: string }) {
  const label = DATA_SOURCE_BADGE[product.dataSource];
  if (!label) return null;
  return (
    <Pill tone="quiet" className={className}>
      <span className="sr-only">Source: </span>
      {label}
    </Pill>
  );
}

function StapleMark({ on }: { on: boolean }) {
  if (!on) return null;
  return (
    <span title="Staple">
      <Star className="catalog-star" aria-hidden="true" />
      <span className="sr-only">Staple</span>
    </span>
  );
}

/** Phone list: one row per product. */
function ProductRows({ products, pictures }: { products: readonly ProductListItem[]; pictures: ReadonlyMap<number, PictureRef> }) {
  return (
    <Rows className="catalog-list lg:hidden" aria-label="Products">
      {products.map((p) => (
        <li key={p.id}>
          <div className="row">
            <Link href={`/catalog/${p.id}`} className="row-main">
              <ProductThumb product={p} picture={pictures.get(p.id)} />
              <span className="row-text">
                <span className="row-title catalog-name">
                  {p.colorName}
                  <StapleMark on={p.isStaple} />
                </span>
                <span className="row-sub">
                  <SwatchHex name={p.colorName} hex={swatchHexes(p)} />
                  <span className="catalog-meta">
                    <span>
                      {p.brandName} {productSubtitle(p)}{`\u00a0· ${formatGrams(p.netWeightG).replace(" ", "\u00a0")}\u00a0net`}
                    </span>
                    <SourceBadge product={p} />
                    {p.archivedAt ? <Pill tone="quiet">Archived</Pill> : null}
                  </span>
                </span>
              </span>
              <span className="row-value">
                {p.inStock > 0 ? formatGrams(p.gramsOnHand) : <span className="catalog-none">None</span>}
                {p.inStock > 0 || p.counts.ordered > 0 ? <span className="row-sub">{stockLine(p.counts)}</span> : null}
              </span>
              <ChevronRight className="row-chevron" aria-hidden="true" />
            </Link>
          </div>
        </li>
      ))}
    </Rows>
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
              <TCell className="max-w-[18rem]">
                {/* The visible color name and hex stay part of the link name (WCAG 2.5.3); the brand and line lead for screen readers. */}
                <RowLink href={`/catalog/${p.id}`}>
                  <span className="sr-only">{p.brandName} {productSubtitle(p)}, </span>
                  <span className="flex items-center gap-3">
                    <ProductThumb product={p} picture={pictures.get(p.id)} />
                    <Swatch name={p.colorName} hex={swatchHexes(p)} size="xs" wrap />
                  </span>
                </RowLink>
              </TCell>
              <TCell>
                <span className="font-medium text-fg">{p.brandName}</span>{" "}
                <span className="text-fg-2">{productSubtitle(p)}</span>
                <SourceBadge product={p} className="ml-2" />
                {p.archivedAt ? (
                  <Pill tone="quiet" className="ml-2">
                    Archived
                  </Pill>
                ) : null}
              </TCell>
              <TCell numeric className="whitespace-nowrap">{formatGrams(p.netWeightG)}</TCell>
              <TCell numeric>
                <Count n={p.counts.sealed} />
              </TCell>
              <TCell numeric>
                <Count n={p.counts.open} />
              </TCell>
              <TCell numeric>
                <Count n={p.counts.loaded} />
              </TCell>
              <TCell numeric className="whitespace-nowrap">
                {p.inStock > 0 ? formatGrams(p.gramsOnHand) : <span className="text-fg-muted">None</span>}
              </TCell>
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
      <Skeleton className="h-14 w-32" />
      <Skeleton className="h-12 w-full rounded-full" />
      <div className="rows" aria-hidden="true">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="flex items-center gap-3 border-t border-line py-3">
            <Skeleton className="size-11 rounded-full" />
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
