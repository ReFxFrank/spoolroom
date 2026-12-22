import { ChevronRight, ExternalLink, Pencil, Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense, type ReactNode } from "react";
import { SubmitButton } from "@/components/forms/submit-button";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { Swatch, SwatchHex } from "@/components/swatch";
import { Figure } from "@/components/motion/rolling-number";
import { Shelf, SpoolStand } from "@/components/spools/stand";
import { StudioView } from "@/components/studio/studio-view";
import { buttonVariants } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { KeyValueList, type KeyValueItem } from "@/components/ui/key-value";
import { PageHeader } from "@/components/ui/page-header";
import { Row, Rows } from "@/components/ui/rows";
import { MoreLink, Section } from "@/components/ui/section";
import { Pill, StatusPill } from "@/components/ui/status-pill";
import { getDb } from "@/db/client";
import type { SpoolStatus } from "@/db/schema/inventory";
import { requireSession } from "@/lib/auth/session";
import { formatDate, formatGrams, formatMoney, formatPercent } from "@/lib/format";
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
  productSubtitle,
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
import { cn } from "@/lib/utils";
import { ItemPicture } from "@/components/pictures/item-picture";
import { PicturePanel } from "@/components/pictures/picture-panel";
import { filamentDrawing, filamentScene } from "@/components/pictures/specs";
import { pictureDetails } from "@/lib/pictures/service";
import type { PictureDetails } from "@/lib/pictures/types";
import type { SpoolListItem } from "@/lib/inventory/queries";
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

  const hexes = swatchHexes(p);
  const subtitle = productSubtitle(p);

  return (
    <>
      <Flash message={flash} />
      <div className="catalog-product">
        <div className="catalog-lead">
          <Stage detail={detail} picture={picture} />
          <div className="flex flex-col gap-3">
            <PageHeader
              title={title}
              description={
                <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <SwatchHex name={p.colorName} hex={hexes} />
                  <span>
                    <Link href={`/catalog?brand=${brand.id}`} className="link">
                      {brand.name}
                    </Link>{" "}
                    {subtitle}
                  </span>
                  {p.dataSource !== "manual" ? (
                    <Pill tone="quiet">
                      <span className="sr-only">Source: </span>
                      {DATA_SOURCE_BADGE[p.dataSource]}
                    </Pill>
                  ) : null}
                  {archived ? <Pill tone="quiet">Archived</Pill> : null}
                </span>
              }
            />
            {p.colorHexes.length > 1 ? (
              <ul className="flex flex-wrap gap-x-4 gap-y-2" aria-label="All colors">
                {p.colorHexes.map((hex, i) => (
                  <li key={`${hex}-${i}`}>
                    <Swatch name={`Color ${i + 1}`} hex={hex} size="xs" layout="inline" />
                  </li>
                ))}
              </ul>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Link href={`/inventory/new?product=${p.id}`} className={cn(buttonVariants({ variant: "primary" }), "flex-1")}>
                <Plus className="size-[1.125rem]" aria-hidden="true" />
                Add spools
              </Link>
              <Link href={`/catalog/${p.id}/edit`} className={buttonVariants()}>
                <Pencil className="size-4" aria-hidden="true" />
                Edit
              </Link>
            </div>
          </div>
          <Stock detail={detail} forecast={forecast} currency={currency} />
        </div>

        <div className="catalog-story">
          <Spools detail={detail} picture={picture} />
          <div className="flex flex-col gap-6">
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
            {anyBrand ? <AnyBrandCard productId={p.id} keys={anyBrand.keys} item={anyBrand.item} /> : null}
          </div>
          <PriceWatchCard productId={p.id} view={priceWatch} now={now} />
          <Prices detail={detail} currency={currency} />
          <Section
            title="Details"
            action={
              <Link href={`/catalog/${p.id}/edit`} className="more-link">
                Edit
              </Link>
            }
          >
            <KeyValueList items={detailItems(detail)} />
          </Section>
          <Barcodes detail={detail} />
          <div>
            <div className="section-head">
              <h2 className="section-title">Picture</h2>
            </div>
            <PicturePanel subject={{ kind: "product", id: p.id }} details={picture} />
          </div>
          <Section title="Manage">
            <div className="flex flex-col gap-3">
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
                <p className="field-hint">Products with spools on record can&apos;t be deleted. Archive it instead.</p>
              )}
            </div>
          </Section>
        </div>
      </div>
    </>
  );
}

/** The filament large: its picture when there is one, else its spool, to be turned. */
function Stage({ detail, picture }: { detail: ProductDetail; picture: PictureDetails }) {
  const drawing = filamentDrawing(detail.product);
  return (
    <div className="catalog-stage">
      {picture.shown ? (
        <ItemPicture picture={picture.shown} drawing={drawing} alt={detail.label} size="lg" priority />
      ) : (
        <span className="catalog-stage-spool" data-picture="drawn" role="img" aria-label={`${detail.label} (drawing)`}>
          <StudioView scene={filamentScene(drawing, { zoom: 3.4 })} turn="drag" className="size-full" />
        </span>
      )}
    </div>
  );
}

/** Grams on hand, how long they last, and the spools by state. */
function Stock({ detail, forecast, currency }: { detail: ProductDetail; forecast: Forecast; currency: string }) {
  const { product: p, stock, priceHistory } = detail;
  const last = priceHistory[0];
  const states: { status: SpoolStatus; label: string }[] = [
    { status: "sealed", label: "Sealed" },
    { status: "open", label: "Open" },
    { status: "loaded", label: "Loaded" },
    { status: "ordered", label: "Ordered" },
  ];
  const grams = formatGrams(stock.inStock > 0 ? stock.gramsOnHand : 0).replace(/\s*g$/, "");

  return (
    <section aria-labelledby="catalog-stock" className="flex flex-col gap-3">
      <h2 id="catalog-stock" className="sr-only">
        Stock
      </h2>
      <div className="catalog-amount">
        <Figure value={grams} unit="g" size="min(4rem, 20vw)" />
        <div className="catalog-amount-side">
          <p className="font-semibold text-fg">
            {stock.inStock > 0 ? `on hand in ${stock.inStock} spool${stock.inStock === 1 ? "" : "s"}` : "None in stock"}
          </p>
          <ForecastLine forecast={forecast} gramsOnHand={stock.gramsOnHand} ordered={stock.counts.ordered} />
          {last ? (
            <p>
              Last paid {formatMoney(last.cents, last.currency ?? currency)}
            </p>
          ) : null}
        </div>
      </div>
      <ul className="catalog-states">
        {states.map((t) => (
          <li key={t.status}>
            <Link href={`/inventory?product=${p.id}&status=${t.status}`} className="catalog-state">
              {t.label} <b>{stock.counts[t.status]}</b>
            </Link>
          </li>
        ))}
      </ul>
      <Link href={`/inventory?product=${p.id}&status=all`} className="more-link self-start">
        All spools of this product
        <ChevronRight className="row-chevron" aria-hidden="true" />
      </Link>
    </section>
  );
}

/**
 * Runs-out forecast: "About 3 weeks left at your pace · + 1 on order" and what it is based on.
 * Never a guess: without enough history it says so. Hidden for a product with nothing on hand and
 * no use in the window (nothing to say).
 */
function ForecastLine({ forecast, gramsOnHand, ordered }: { forecast: Forecast; gramsOnHand: number; ordered: number }) {
  const { rate, daysLeft } = forecast;
  if (gramsOnHand <= 0 && rate.usedG <= 0) return null;
  const onOrder = ordered > 0 ? ` · + ${ordered} on order` : "";
  return (
    <div data-testid="product-forecast">
      {daysLeft !== null ? (
        <p className="text-fg">
          {gramsOnHand > 0 ? `${capitalize(daysLeftText(daysLeft))} at your pace` : "None on hand"}
          {onOrder}
        </p>
      ) : null}
      <p>
        {forecastBasisText(rate)}
        {daysLeft === null && ordered > 0 ? ` ${ordered} on order.` : null}
      </p>
    </div>
  );
}

/** The product's shelf: the spools still in play, standing. */
function Spools({ detail, picture }: { detail: ProductDetail; picture: PictureDetails }) {
  const active = detail.spools
    .filter((s) => ACTIVE.includes(s.status))
    .sort((a, b) => ACTIVE.indexOf(a.status) - ACTIVE.indexOf(b.status) || a.seq - b.seq);
  if (active.length === 0) return null;
  const shown = active.slice(0, SPOOL_PREVIEW);

  return (
    <Section
      title="Spools"
      count={active.length}
      action={active.length > shown.length ? <MoreLink href={`/inventory?product=${detail.product.id}`}>See all {active.length}</MoreLink> : null}
    >
      <Shelf aria-label="Spools of this product">
        {shown.map((s: SpoolListItem) => (
          <li key={s.id}>
            <Link href={`/inventory/${s.code}`} className="stand-cell">
              <SpoolStand
                spool={s}
                picture={picture.shown}
                turn="row"
                facts={
                  <>
                    <span className="stand-grams">
                      {formatGrams(s.remainingG)} <span className="stand-code">{s.code}</span>
                    </span>
                    <span>{formatPercent(s.percentRemaining)} left</span>
                    <StatusPill status={s.status} />
                    <span>{s.placeLabel ?? "No location"}</span>
                  </>
                }
              />
            </Link>
          </li>
        ))}
      </Shelf>
    </Section>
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

function Prices({ detail, currency }: { detail: ProductDetail; currency: string }) {
  const { product: p, priceHistory } = detail;
  const last = priceHistory[0];
  if (!last && p.defaultPriceCents === null) {
    return (
      <Section title="Price">
        <p className="muted text-sm">No price yet. Prices you enter when adding spools show here.</p>
      </Section>
    );
  }
  return (
    <Section title="Price">
      <KeyValueList
        items={[
          {
            label: "Last paid",
            value: last ? `${formatMoney(last.cents, last.currency ?? currency)} on ${formatDate(last.date)}` : null,
          },
          ...(p.defaultPriceCents !== null ? [{ label: "Typical price", value: formatMoney(p.defaultPriceCents, currency) }] : []),
        ]}
      />
      {priceHistory.length > 1 ? (
        <ul className="flex flex-col divide-y divide-line border-t border-line text-sm">
          {priceHistory.slice(0, 5).map((pt) => (
            <li key={pt.spoolId} className="flex items-baseline justify-between gap-3 py-2">
              <span className="min-w-0 text-fg-2">
                {formatDate(pt.date)}
                {pt.vendor ? ` · ${pt.vendor}` : ""}
              </span>
              <span className="shrink-0 text-fg">{formatMoney(pt.cents, pt.currency ?? currency)}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </Section>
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

function Barcodes({ detail }: { detail: ProductDetail }) {
  return (
    <Section title="Barcodes">
      {detail.barcodes.length === 0 ? (
        <p className="muted text-sm">No barcodes linked yet.</p>
      ) : (
        <Rows>
          {detail.barcodes.map((b) => (
            <Row
              key={b.id}
              title={<span className="mono break-all">{b.code}</span>}
              sub={`${SYMBOLOGY_LABEL[b.symbology] ?? b.symbology}${b.source === "seeded-unverified" ? " · unverified" : ""}`}
            />
          ))}
        </Rows>
      )}
    </Section>
  );
}
