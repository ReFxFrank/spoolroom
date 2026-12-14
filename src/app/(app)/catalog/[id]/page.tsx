import { ChevronRight, ExternalLink, Pencil, Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense, type ReactNode } from "react";
import { SubmitButton } from "@/components/forms/submit-button";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { Swatch } from "@/components/swatch";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { RemainingGauge } from "@/components/ui/gauge";
import { KeyValueList, type KeyValueItem } from "@/components/ui/key-value";
import { PageHeader } from "@/components/ui/page-header";
import { Pill, StatusPill } from "@/components/ui/status-pill";
import { getDb } from "@/db/client";
import type { SpoolStatus } from "@/db/schema/inventory";
import { requireSession } from "@/lib/auth/session";
import { formatDate, formatGrams, formatMoney } from "@/lib/format";
import { getProductDetail, type ProductDetail } from "@/lib/inventory/products";
import { getSettings } from "@/lib/inventory/settings";
import {
  archiveProductAction,
  deleteProductAction,
  unarchiveProductAction,
} from "../actions";
import {
  DATA_SOURCE_BADGE,
  DATA_SOURCE_LABEL,
  FORMAT_LABEL,
  formatTempRange,
  parsePositiveId,
  firstParam,
  swatchHexes,
} from "../_components/catalog-helpers";
import { DuplicateSheet } from "../_components/duplicate-sheet";
import { Flash } from "../_components/flash";
import { InlineActionForm } from "../_components/inline-action-form";
import { LinkToCatalog } from "../_components/link-to-catalog";
import { StapleForm } from "../_components/staple-form";
import { AnyBrandCard } from "@/components/staples/any-brand-card";
import { stapleGroupForProduct } from "@/lib/inventory/staple-groups";
import { safeExternalHref } from "@/lib/safe-url";
import { ItemPicture } from "@/components/pictures/item-picture";
import { PicturePanel } from "@/components/pictures/picture-panel";
import { filamentDrawing } from "@/components/pictures/specs";
import { pictureDetails } from "@/lib/pictures/service";
import type { PictureDetails } from "@/lib/pictures/types";
import { capitalize, daysLeftText, forecastBasisText, type Forecast } from "@/lib/forecast/logic";
import { productForecast } from "@/lib/forecast/service";
import { PriceWatchCard } from "@/components/sale-watch/price-watch-card";
import { productPriceWatch } from "@/lib/sale-watch/service";

export const metadata: Metadata = { title: "Product" };

const FLASH: Record<string, string> = {
  created: "Product added",
  updated: "Product saved",
  duplicated: "Copy created. Check the details and edit anything that differs.",
  fromCatalog: "Added from the catalog. Check it matches your spool, and edit anything that differs.",
};

/** Spools shown on the product page; the full list lives in Inventory. */
const SPOOL_PREVIEW = 8;
const ACTIVE: readonly SpoolStatus[] = ["loaded", "open", "sealed", "ordered"];

export default function ProductPage(props: PageProps<"/catalog/[id]">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <ProductView params={props.params} searchParams={props.searchParams} />
    </Suspense>
  );
}

async function ProductView({
  params,
  searchParams,
}: {
  params: PageProps<"/catalog/[id]">["params"];
  searchParams: PageProps<"/catalog/[id]">["searchParams"];
}) {
  await requireSession();
  const [{ id: rawId }, sp] = await Promise.all([params, searchParams]);
  const id = parsePositiveId(rawId);
  if (!id) notFound();
  await connection();
  const db = getDb();
  const detail = getProductDetail(db, id);
  if (!detail) notFound();
  const { currency } = getSettings(db);

  const { product: p, brand, stock } = detail;
  const archived = p.archivedAt !== null;
  const title = `${p.line?.trim() || p.material} ${p.colorName}`;
  const flash = FLASH[firstParam(sp.saved) ?? ""] ?? null;
  const picture = pictureDetails(db, { kind: "product", id: p.id });
  const anyBrand = archived ? null : stapleGroupForProduct(db, p.id);
  // Runs-out forecast: how long what is on hand lasts at the pace of the last 60 days.
  const forecast = productForecast(db, p.id, stock.gramsOnHand);
  // Price watch: staples and the product an any-brand staple suggests (src/lib/sale-watch).
  const { view: priceWatch, now } = productPriceWatch(db, { id: p.id, storeUrl: p.storeUrl, archived }, detail.isStaple || anyBrand?.item?.suggested?.productId === p.id);

  return (
    <>
      <Flash message={flash} />
      <PageHeader
        title={title}
        description={
          <span className="inline-flex flex-wrap items-center gap-2">
            <Link href={`/catalog?brand=${brand.id}`} className="link">
              {brand.name}
            </Link>
            {p.dataSource !== "manual" ? (
              <Pill tone="blue">
                <span className="sr-only">Source: </span>
                {DATA_SOURCE_BADGE[p.dataSource]}
              </Pill>
            ) : null}
            {archived ? <Pill tone="muted">Archived</Pill> : null}
          </span>
        }
      />

      <div className="grid gap-4 lg:grid-cols-3 lg:items-start">
        <div className="flex min-w-0 flex-col gap-4 lg:col-span-2">
          <OverviewCard detail={detail} picture={picture} forecast={forecast} />
          <SpoolsCard detail={detail} />
          <Card>
            <CardHeader>
              <CardTitle>Details</CardTitle>
              <Link href={`/catalog/${p.id}/edit`} className="link inline-flex min-h-11 items-center text-sm lg:min-h-0">
                Edit
              </Link>
            </CardHeader>
            <KeyValueList items={detailItems(detail)} columns={2} />
          </Card>
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          <Card>
            <StapleForm
              productId={p.id}
              isStaple={detail.isStaple}
              minSealed={detail.reorderRule?.minSealed ?? null}
              minGrams={detail.reorderRule?.minGrams ?? null}
              minDays={detail.reorderRule?.minDays ?? null}
              daysLeft={forecast.daysLeft}
              sealedCount={stock.counts.sealed}
              inUseCount={stock.counts.open + stock.counts.loaded}
              gramsOnHand={stock.gramsOnHand}
              orderedCount={stock.counts.ordered}
            />
          </Card>
          {anyBrand ? <AnyBrandCard productId={p.id} keys={anyBrand.keys} item={anyBrand.item} /> : null}
          <Card>
            <CardTitle>Picture</CardTitle>
            <div className="mt-3">
              <PicturePanel subject={{ kind: "product", id: p.id }} details={picture} />
            </div>
          </Card>
          <PriceCard detail={detail} currency={currency} />
          <PriceWatchCard productId={p.id} view={priceWatch} now={now} />
          <BarcodesCard detail={detail} />
          <Card>
            <CardTitle>Manage</CardTitle>
            <div className="mt-3 flex flex-col gap-3">
              {p.dataSource === "manual" && !p.sourceRef && !archived ? (
                <LinkToCatalog productId={p.id} brandName={brand.name} />
              ) : null}
              <DuplicateSheet productId={p.id} label={detail.label} />
              {archived ? (
                <InlineActionForm action={unarchiveProductAction} fields={{ id: p.id }}>
                  <SubmitButton variant="secondary" size="block" pendingLabel="Restoring…">
                    Restore product
                  </SubmitButton>
                </InlineActionForm>
              ) : (
                <InlineActionForm action={archiveProductAction} fields={{ id: p.id }}>
                  <SubmitButton variant="secondary" size="block" pendingLabel="Archiving…">
                    Archive product
                  </SubmitButton>
                  <p className="field-hint">Hides it from lists and the product picker. Its spools stay as they are.</p>
                </InlineActionForm>
              )}
              {detail.spools.length === 0 ? (
                <InlineActionForm action={deleteProductAction} fields={{ id: p.id }}>
                  <ConfirmButton submit size="block" confirmLabel="Tap again to delete" pendingLabel="Deleting…">
                    Delete product
                  </ConfirmButton>
                  <p className="field-hint">No spools use it, so it can be deleted for good.</p>
                </InlineActionForm>
              ) : (
                <p className="field-hint">
                  Products with spools on record can&apos;t be deleted. Archive it instead.
                </p>
              )}
            </div>
          </Card>
        </div>
      </div>
    </>
  );
}

function OverviewCard({ detail, picture, forecast }: { detail: ProductDetail; picture: PictureDetails; forecast: Forecast }) {
  const { product: p, stock } = detail;
  const hexes = swatchHexes(p);
  const tiles: { status: SpoolStatus; label: string }[] = [
    { status: "sealed", label: "Sealed" },
    { status: "open", label: "Open" },
    { status: "loaded", label: "Loaded" },
    { status: "ordered", label: "Ordered" },
  ];

  return (
    <Card>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 flex-col gap-3">
          <ItemPicture
            picture={picture.shown}
            drawing={filamentDrawing(p)}
            alt={detail.label}
            size="lg"
            priority
          />
          <Swatch name={p.colorName} hex={hexes} size="xl" />
          {p.colorHexes.length > 1 ? (
            <ul className="flex flex-wrap gap-x-4 gap-y-2" aria-label="All colors">
              {p.colorHexes.map((hex, i) => (
                <li key={`${hex}-${i}`}>
                  <Swatch name={`Color ${i + 1}`} hex={hex} size="xs" layout="inline" />
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        <div className="flex flex-col gap-2 sm:w-48 sm:shrink-0">
          <Link href={`/inventory/new?product=${p.id}`} className={buttonVariants({ variant: "primary", size: "block" })}>
            <Plus className="size-[1.125rem]" aria-hidden="true" />
            Add spools
          </Link>
          <Link href={`/catalog/${p.id}/edit`} className={buttonVariants({ size: "block" })}>
            <Pencil className="size-4" aria-hidden="true" />
            Edit
          </Link>
        </div>
      </div>

      <div className="mt-5 border-t border-line pt-4">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="section-title">Stock</h2>
          <p className="text-sm tabular text-fg-2">
            {stock.inStock > 0
              ? `${formatGrams(stock.gramsOnHand)} on hand in ${stock.inStock} spool${stock.inStock === 1 ? "" : "s"}`
              : "None in stock"}
          </p>
        </div>
        <ul className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {tiles.map((t) => (
            <li key={t.status}>
              <Link
                href={`/inventory?product=${p.id}&status=${t.status}`}
                className="surface-raised flex min-h-16 flex-col justify-center px-3 py-2 transition-colors hover:border-line-strong"
              >
                <span className="text-xs font-medium text-fg-muted">{t.label}</span>
                <span className="text-xl font-semibold tabular text-fg">{stock.counts[t.status]}</span>
              </Link>
            </li>
          ))}
        </ul>
        <ForecastLine forecast={forecast} gramsOnHand={stock.gramsOnHand} ordered={stock.counts.ordered} />
        <Link
          href={`/inventory?product=${p.id}&status=all`}
          className="link mt-3 inline-flex min-h-11 items-center gap-0.5 text-sm lg:min-h-0"
        >
          All spools of this product
          <ChevronRight className="size-4" aria-hidden="true" />
        </Link>
      </div>
    </Card>
  );
}

/**
 * Runs-out forecast under the stock tiles: "About 3 weeks left at your pace · + 1 on order" and
 * "Based on 320 g used in the last 60 days." Never a guess: without enough history it says so.
 * Hidden for a product with nothing on hand and no use in the window (nothing to say).
 */
function ForecastLine({ forecast, gramsOnHand, ordered }: { forecast: Forecast; gramsOnHand: number; ordered: number }) {
  const { rate, daysLeft } = forecast;
  if (gramsOnHand <= 0 && rate.usedG <= 0) return null;
  const onOrder = ordered > 0 ? ` · + ${ordered} on order` : "";
  return (
    <div className="mt-3 text-sm" data-testid="product-forecast">
      {daysLeft !== null ? (
        <p className="font-medium text-fg tabular">
          {gramsOnHand > 0 ? `${capitalize(daysLeftText(daysLeft))} at your pace` : "None on hand"}
          {onOrder}
        </p>
      ) : null}
      <p className={daysLeft !== null ? "muted mt-0.5 tabular" : "muted tabular"}>
        {forecastBasisText(rate)}
        {daysLeft === null && ordered > 0 ? ` ${ordered} on order.` : null}
      </p>
    </div>
  );
}

function SpoolsCard({ detail }: { detail: ProductDetail }) {
  const active = detail.spools
    .filter((s) => ACTIVE.includes(s.status))
    .sort((a, b) => ACTIVE.indexOf(a.status) - ACTIVE.indexOf(b.status) || a.seq - b.seq);
  if (active.length === 0) return null;
  const shown = active.slice(0, SPOOL_PREVIEW);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Spools</CardTitle>
        {active.length > shown.length ? (
          <Link href={`/inventory?product=${detail.product.id}`} className="link text-sm">
            See all {active.length}
          </Link>
        ) : null}
      </CardHeader>
      <ul className="-mx-4 divide-y divide-line border-t border-line lg:-mx-5">
        {shown.map((s) => (
          <li key={s.id}>
            <Link
              href={`/inventory/${s.code}`}
              className="flex min-h-14 items-center gap-3 px-4 py-2.5 hover:bg-hover active:bg-press lg:px-5"
            >
              <span className="mono w-14 shrink-0 text-xs text-fg-muted">{s.code}</span>
              <StatusPill status={s.status} className="shrink-0" />
              <span className="muted hidden min-w-0 flex-1 truncate text-sm sm:block">{s.locationLabel ?? "No location"}</span>
              <RemainingGauge
                remainingG={s.remainingG}
                initialNetG={s.initialNetG}
                size="sm"
                className="ml-auto w-32 shrink-0 sm:w-40"
              />
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** External link; anything that isn't an http(s) URL is shown as plain text, never as a link. */
function ExternalA({ href, children }: { href: string; children: ReactNode }) {
  const safe = safeExternalHref(href);
  if (!safe) return <span className="break-all">{children}</span>;
  return (
    <a href={safe} target="_blank" rel="noopener noreferrer" className="link inline-flex items-center gap-1 break-all">
      {children}
      <ExternalLink className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  );
}

function detailItems(detail: ProductDetail): KeyValueItem[] {
  const { product: p, brand } = detail;
  const emptySpool =
    detail.emptySpoolWeightG !== null ? (
      `${formatGrams(detail.emptySpoolWeightG)}${detail.emptySpoolWeightSource === "brand" ? ` (${brand.name} default)` : ""}`
    ) : (
      <span className="text-fg-muted">
        Not set.{" "}
        <Link href={`/catalog/${p.id}/edit`} className="link">
          Add it
        </Link>{" "}
        to weigh spools.
      </span>
    );

  const source =
    p.sourceUrl ? (
      <ExternalA href={p.sourceUrl}>{DATA_SOURCE_LABEL[p.dataSource]}</ExternalA>
    ) : (
      DATA_SOURCE_LABEL[p.dataSource]
    );

  const items: (KeyValueItem | null)[] = [
    {
      label: "Brand",
      value: (
        <Link href={`/catalog/brands/${brand.id}/edit`} className="link">
          {brand.name}
        </Link>
      ),
    },
    p.line ? { label: "Line", value: p.line } : null,
    { label: "Material", value: p.material },
    p.modifiers.length ? { label: "Modifiers", value: p.modifiers.join(", ") } : null,
    { label: "Net weight", value: formatGrams(p.netWeightG) },
    { label: "Format", value: FORMAT_LABEL[p.format] },
    { label: "Diameter", value: `${p.diameterMm} mm` },
    { label: "Empty spool", value: emptySpool },
    p.density !== null ? { label: "Density", value: `${p.density} g/cm³` } : null,
    formatTempRange(p.nozzleTempMinC, p.nozzleTempMaxC)
      ? { label: "Nozzle", value: formatTempRange(p.nozzleTempMinC, p.nozzleTempMaxC) }
      : null,
    formatTempRange(p.bedTempMinC, p.bedTempMaxC) ? { label: "Bed", value: formatTempRange(p.bedTempMinC, p.bedTempMaxC) } : null,
    p.bambuColorCode ? { label: "Bambu color code", value: p.bambuColorCode, mono: true } : null,
    p.bambuFilamentId ? { label: "Bambu filament ID", value: p.bambuFilamentId, mono: true } : null,
    p.amsHex ? { label: "AMS hex", value: p.amsHex, mono: true } : null,
    p.storeUrl ? { label: "Store", value: <ExternalA href={p.storeUrl}>{hostOf(p.storeUrl)}</ExternalA> } : null,
    { label: "Source", value: source },
    p.locallyEditedAt ? { label: "Edited here", value: formatDate(p.locallyEditedAt) } : null,
    p.notes ? { label: "Notes", value: <span className="whitespace-pre-line">{p.notes}</span>, wide: true } : null,
  ];
  return items.filter((i): i is KeyValueItem => i !== null);
}

function PriceCard({ detail, currency }: { detail: ProductDetail; currency: string }) {
  const { product: p, priceHistory } = detail;
  const last = priceHistory[0];
  if (!last && p.defaultPriceCents === null) {
    return (
      <Card>
        <CardTitle>Price</CardTitle>
        <p className="muted mt-1 text-sm">No price yet. Prices you enter when adding spools show here.</p>
      </Card>
    );
  }
  return (
    <Card>
      <CardTitle>Price</CardTitle>
      <KeyValueList
        className="mt-3"
        items={[
          {
            label: "Last paid",
            value: last ? `${formatMoney(last.cents, last.currency ?? currency)} on ${formatDate(last.date)}` : null,
          },
          ...(p.defaultPriceCents !== null ? [{ label: "Typical price", value: formatMoney(p.defaultPriceCents, currency) }] : []),
        ]}
      />
      {priceHistory.length > 1 ? (
        <ul className="mt-3 flex flex-col divide-y divide-line border-t border-line text-sm">
          {priceHistory.slice(0, 5).map((pt) => (
            <li key={pt.spoolId} className="flex items-baseline justify-between gap-3 py-2">
              <span className="min-w-0 truncate text-fg-2">
                {formatDate(pt.date)}
                {pt.vendor ? ` · ${pt.vendor}` : ""}
              </span>
              <span className="shrink-0 tabular text-fg">{formatMoney(pt.cents, pt.currency ?? currency)}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </Card>
  );
}

const SYMBOLOGY_LABEL: Record<string, string> = {
  ean13: "EAN-13",
  upca: "UPC-A",
  qr: "QR",
  code128: "Code 128",
  datamatrix: "Data Matrix",
  other: "Other",
};

function BarcodesCard({ detail }: { detail: ProductDetail }) {
  return (
    <Card>
      <CardTitle>Barcodes</CardTitle>
      {detail.barcodes.length === 0 ? (
        <p className="muted mt-1 text-sm">No barcodes linked yet.</p>
      ) : (
        <ul className="mt-2 flex flex-col divide-y divide-line">
          {detail.barcodes.map((b) => (
            <li key={b.id} className="flex items-baseline justify-between gap-3 py-2">
              <span className="mono min-w-0 truncate text-sm text-fg">{b.code}</span>
              <span className="shrink-0 text-xs text-fg-muted">
                {SYMBOLOGY_LABEL[b.symbology] ?? b.symbology}
                {b.source === "seeded-unverified" ? " · unverified" : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
