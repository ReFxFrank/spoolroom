import { ArrowLeft, Barcode, Search } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { Input } from "@/components/forms/field";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { FilterChips } from "@/components/ui/filter-chips";
import { PageHeader } from "@/components/ui/page-header";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { formatDate } from "@/lib/format";
import { pickerSwatchHex } from "@/lib/inventory/product-search";
import { productPickerItems } from "@/lib/inventory/products";
import { barcodeCountsBySource, listBarcodes, type BarcodeListItem } from "@/lib/scan/barcodes";
import {
  BARCODE_SOURCE_META,
  BARCODE_SOURCE_ORDER,
  describeBarcodeCounts,
  isBarcodeSourceKey,
  titleWithoutColor,
} from "../settings-logic";
import { BarcodeList, type BarcodeRow } from "./barcode-list";

export const metadata: Metadata = { title: "Learned barcodes" };

/** Rows rendered at once; a search narrows the rest. */
const MAX_ROWS = 300;

export default function BarcodesPage({ searchParams }: PageProps<"/settings/barcodes">) {
  return (
    <>
      {/* Phones get "‹ Settings" in the top bar; only desktop needs this one. */}
      <Link href="/settings" className="link mb-2 hidden min-h-8 items-center gap-1.5 text-sm lg:inline-flex">
        <ArrowLeft className="size-4" aria-hidden="true" />
        Settings
      </Link>
      <PageHeader
        title="Learned barcodes"
        description="Box barcodes SPOOLROOM knows, and the product each one adds. Fix a wrong one here."
      />
      <Suspense fallback={<PageSkeleton />}>
        <BarcodesData searchParams={searchParams} />
      </Suspense>
    </>
  );
}

function first(v: string | string[] | undefined): string {
  return (Array.isArray(v) ? v[0] : v)?.trim() ?? "";
}

function toRow(b: BarcodeListItem): BarcodeRow {
  return {
    id: b.id,
    display: b.display,
    source: b.source,
    productId: b.productId,
    productTitle: titleWithoutColor(b.productLabel, b.colorName),
    colorName: b.colorName,
    hex: pickerSwatchHex({ storeHex: b.storeHex, colorHexes: b.colorHexes }),
    productArchived: b.productArchived,
    seenLabel: b.lastSeenAt
      ? `Last scanned ${formatDate(b.lastSeenAt)}`
      : `Saved ${formatDate(b.firstSeenAt)}, not scanned since`,
  };
}

async function BarcodesData({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireSession();
  const sp = await searchParams;
  await connection();
  const db = getDb();

  const q = first(sp.q).slice(0, 200);
  const sourceRaw = first(sp.source);
  const source = isBarcodeSourceKey(sourceRaw) ? sourceRaw : undefined;
  const counts = barcodeCountsBySource(db);
  const all = listBarcodes(db, { q: q || undefined, source });
  const rows = all.slice(0, MAX_ROWS).map(toRow);
  const items = productPickerItems(db);

  const hrefFor = (s?: string) => {
    const p = new URLSearchParams();
    if (q) p.set("q", q);
    if (s) p.set("source", s);
    const qs = p.toString();
    return qs ? `/settings/barcodes?${qs}` : "/settings/barcodes";
  };

  if (counts.total === 0) {
    return (
      <EmptyState
        icon={Barcode}
        title="No barcodes yet"
        description="Scan a filament box SPOOLROOM doesn't know and pick its product. The code is remembered, so the next box of it adds in one tap."
      />
    );
  }

  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <p className="settings-note">{describeBarcodeCounts(counts)}</p>

      <form action="/settings/barcodes" method="get" role="search" className="flex flex-wrap gap-2">
        {source ? <input type="hidden" name="source" value={source} /> : null}
        <label htmlFor="barcode-search" className="sr-only">
          Search barcodes
        </label>
        <Input
          id="barcode-search"
          type="search"
          name="q"
          defaultValue={q}
          placeholder="Code, brand or color"
          autoComplete="off"
          enterKeyHint="search"
          className="input-search flex-[1_1_12rem]"
        />
        <button type="submit" className={buttonVariants({ variant: "secondary" })}>
          <Search className="size-4" aria-hidden="true" />
          Search
        </button>
      </form>

      <FilterChips
        label="Source"
        chips={[
          { key: "all", label: "All", href: hrefFor(), selected: !source, count: counts.total },
          ...BARCODE_SOURCE_ORDER.filter((s) => counts[s] > 0 || s === source).map((s) => ({
            key: s,
            label: BARCODE_SOURCE_META[s].label,
            href: hrefFor(s),
            selected: s === source,
            count: counts[s],
          })),
        ]}
      />

      <section aria-label="Saved barcodes">
        {rows.length === 0 ? (
          <EmptyState
            icon={Search}
            title="No barcode matches"
            description="Try fewer words, or part of the number."
            actions={
              <Link href="/settings/barcodes" className="link">
                Clear the search
              </Link>
            }
          />
        ) : (
          <>
            <BarcodeList rows={rows} items={items} />
            <p className="muted mt-3 text-xs">Deleting a code only forgets which product it adds. No spool is touched.</p>
            {all.length > rows.length ? (
              <p className="muted mt-3 text-sm">
                Showing {rows.length} of {all.length}. Search to find the rest.
              </p>
            ) : null}
          </>
        )}
      </section>
    </div>
  );
}
