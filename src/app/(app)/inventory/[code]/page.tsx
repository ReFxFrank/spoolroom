import { Droplets, ExternalLink, Library, MapPin, RotateCcw, ShoppingCart, Star, Tag, Timer } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { Swatch } from "@/components/swatch";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { RemainingGauge } from "@/components/ui/gauge";
import { KeyValueList, type KeyValueItem } from "@/components/ui/key-value";
import { Pill, StatusPill } from "@/components/ui/status-pill";
import { getDb } from "@/db/client";
import type { RemainingSource } from "@/db/schema/inventory";
import { attributionNames } from "@/lib/auth/household";
import { requireSession } from "@/lib/auth/session";
import { formatDate, formatGrams, formatMoney } from "@/lib/format";
import { locationOptions } from "@/lib/inventory/locations";
import { getOwnerDisplayName } from "@/lib/inventory/settings";
import { getSpoolDetail, listSpools } from "@/lib/inventory/spools";
import { SpoolDetailSkeleton } from "../_components/skeletons";
import { codeFromSegment, safeDecode } from "../_lib/spool-code";
import { materialSuffix, productTitle, swatchHex } from "../_lib/group";
import { FROM_LABEL_PARAM, FROM_LABEL_VALUE } from "../../s/[code]/label-target";
import { LabelCard } from "./label-card";
import { LabelQuickActions } from "./label-quick-actions";
import { SpoolActions } from "./spool-actions";
import { UsageHistory } from "./usage-history";
import { PrinterSyncCard } from "./printer-sync-card";
import { SpoolPrints } from "./spool-prints";
import { printsForSpool } from "@/lib/prints/service";
import { getSpoolPrinterSyncView } from "@/lib/printer-sync/view";
import { safeExternalHref } from "@/lib/safe-url";
import { ItemPicture } from "@/components/pictures/item-picture";
import { filamentDrawing } from "@/components/pictures/specs";
import { productPictures } from "@/lib/pictures/service";
import { DryingHistory, RunningSessionCard } from "@/components/drying/session-list";
import { StartDryingButton } from "@/components/drying/session-controls";
import { isDryable, openTooLong, openTooLongText } from "@/lib/drying/logic";
import { listDryingHistory, recentDryingMethods, runningSessionForSpool, dryingClock } from "@/lib/drying/service";
import { getDryingOpenDays } from "@/lib/inventory/settings";
import { spoolSwatchHex } from "@/components/spool-card";

export async function generateMetadata({ params }: PageProps<"/inventory/[code]">): Promise<Metadata> {
  const { code } = await params;
  return { title: codeFromSegment(code) ?? "Spool" };
}

export default function SpoolDetailPage({ params, searchParams }: PageProps<"/inventory/[code]">) {
  return (
    <Suspense fallback={<SpoolDetailSkeleton />}>
      <SpoolDetail params={params} searchParams={searchParams} />
    </Suspense>
  );
}

const SOURCE_LABEL: Record<RemainingSource, string> = {
  weigh_in: "Weighed",
  ams: "AMS estimate",
  manual: "Set by hand",
  estimate: "Estimate",
};

/** Price per gram with enough precision to mean something (2.499 cents -> "$0.025"). */
function formatPerGram(cents: number, currency: string): string {
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      minimumFractionDigits: 3,
      maximumFractionDigits: 3,
    }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(3)} ${currency}`;
  }
}

async function SpoolDetail({
  params,
  searchParams,
}: {
  params: Promise<{ code: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireSession();
  const { code: rawCode } = await params;
  const sp = await searchParams;
  // Opened from a scanned spool label (/s/S-0042 redirects here with ?from=label): quick actions first.
  const fromLabel = sp[FROM_LABEL_PARAM] === FROM_LABEL_VALUE;
  await connection();
  const db = getDb();

  const code = codeFromSegment(rawCode);
  const detail = code ? getSpoolDetail(db, code) : null;
  if (!detail) notFound();
  // One URL per spool: /inventory/s42 and /inventory/S-42 land on /inventory/S-0042.
  // ?from=label survives the redirect, so a label printed with an old spelling still gets its quick actions.
  if (safeDecode(rawCode) !== detail.spool.code) {
    redirect(`/inventory/${detail.spool.code}${fromLabel ? `?${FROM_LABEL_PARAM}=${FROM_LABEL_VALUE}` : ""}`);
  }

  const { spool, item, product, brand, purchase } = detail;
  // Only an http(s) store link becomes the Reorder button (a restored backup could hold anything).
  const storeHref = safeExternalHref(product.storeUrl);
  const href = `/inventory/${spool.code}`;
  // A spool shows its product's picture (own photo, else official, else the drawing).
  const picture = productPictures(db, [product.id]).get(product.id) ?? null;

  // Location picker rows, with the other spools already in each place.
  const occupants = new Map<number, string[]>();
  for (const s of listSpools(db)) {
    if (s.locationId === null || s.id === spool.id) continue;
    const list = occupants.get(s.locationId) ?? [];
    list.push(s.code);
    occupants.set(s.locationId, list);
  }
  const locations = locationOptions(db).map((l) => ({
    id: l.id,
    label: l.label,
    printerId: l.printerId,
    occupants: occupants.get(l.id) ?? [],
  }));

  const actionSpool = {
    id: spool.id,
    code: spool.code,
    status: spool.status,
    remainingG: spool.remainingG,
    initialNetG: spool.initialNetG,
    locationId: spool.locationId,
  };
  const emptySpool = {
    grams: detail.emptySpoolWeightG,
    source: detail.emptySpoolWeightSource,
    brandName: brand.name,
  };

  const printerSync = getSpoolPrinterSyncView(db, spool.id);
  // Drying log: the session it's in now, its past sessions, and the "open too long" flag.
  const now = dryingClock();
  const names = attributionNames(db, getOwnerDisplayName(db));
  const dryingNow = runningSessionForSpool(db, spool.id);
  const dryingHistory = listDryingHistory(db, { spoolId: spool.id, limit: 20 });
  const dryingMethods = recentDryingMethods(db);
  const dryableSpool = { id: spool.id, code: spool.code, colorName: product.colorName, hex: spoolSwatchHex(product) };
  const tooLong = openTooLong({ ...spool, locationType: detail.location?.type ?? null, material: product.material, line: product.line }, getDryingOpenDays(db), now, dryingNow !== null);
  const prints = printsForSpool(db, spool.id);
  const suffix = materialSuffix(product);
  const details: KeyValueItem[] = [
    {
      label: "Location",
      value: detail.location ? detail.location.label : "No location",
    },
    ...(detail.lastSlot && detail.lastSlot.id !== spool.locationId
      ? [{ label: "Last printer slot", value: detail.lastSlot.label }]
      : []),
    {
      label: "Purchase",
      value: purchase ? (
        <Link href={`/purchases/${purchase.id}`} className="link">
          {purchase.vendor}
          {purchase.orderNumber ? ` #${purchase.orderNumber}` : ""}
        </Link>
      ) : null,
    },
    { label: "Price paid", value: spool.pricePaidCents !== null ? formatMoney(spool.pricePaidCents, detail.currency) : null },
    {
      label: "Cost per gram",
      value:
        detail.costPerGramCents !== null
          ? `${formatPerGram(detail.costPerGramCents, detail.currency)} · ${formatMoney(Math.round(detail.costPerGramCents * 1000), detail.currency)}/kg`
          : null,
    },
    { label: "Held new", value: formatGrams(spool.initialNetG) },
    {
      label: "Remaining from",
      value: `${SOURCE_LABEL[spool.remainingSource]}${spool.remainingUpdatedAt ? `, ${formatDate(spool.remainingUpdatedAt)}` : ""}`,
    },
    {
      label: "Empty spool weight",
      value:
        detail.emptySpoolWeightG !== null
          ? `${formatGrams(detail.emptySpoolWeightG)} (${detail.emptySpoolWeightSource === "product" ? "this product" : `${brand.name} default`})`
          : "Not known yet",
    },
    { label: "Ordered", value: spool.orderedAt ? formatDate(spool.orderedAt) : null },
    { label: "Received", value: spool.receivedAt ? formatDate(spool.receivedAt) : null },
    { label: "Opened", value: spool.openedAt ? formatDate(spool.openedAt) : null },
    ...(spool.emptiedAt ? [{ label: "Emptied", value: formatDate(spool.emptiedAt) }] : []),
    ...(spool.archivedAt ? [{ label: "Archived", value: formatDate(spool.archivedAt) }] : []),
    { label: "Dried", value: spool.driedAt ? formatDate(spool.driedAt) : "Never" },
    { label: "Batch", value: spool.batchNumber, mono: true },
    { label: "Notes", value: spool.notes ? <span className="whitespace-pre-line">{spool.notes}</span> : null, wide: true },
  ];

  return (
    <>
      <header className="mb-5 lg:mb-6">
        <p className="mb-1.5 flex items-center gap-2">
          <span className="mono text-sm text-fg-2">{spool.code}</span>
          <StatusPill status={spool.status} />
          {tooLong ? (
            <Pill tone="amber">
              <Timer className="size-3" aria-hidden="true" />
              <span data-testid="open-too-long">{openTooLongText(tooLong)}</span>
            </Pill>
          ) : null}
          {detail.isStaple ? (
            <span className="pill" data-tone="zinc">
              <Star className="size-3" aria-hidden="true" />
              Staple
            </span>
          ) : null}
        </p>
        <h1 className="page-title">{product.colorName}</h1>
        <p className="muted mt-1 text-[0.9375rem] lg:text-sm">
          <Link href={`/catalog/${product.id}`} className="link">
            {productTitle({ brandName: brand.name, line: product.line, material: product.material })}
          </Link>
          {suffix ? ` · ${suffix}` : ""} · {formatGrams(product.netWeightG)} {product.format}
        </p>
      </header>

      <LabelQuickActions
        fromLabel={fromLabel}
        spool={actionSpool}
        allowedNextStatuses={detail.allowedNextStatuses}
        emptySpool={emptySpool}
        locations={locations}
        drying={isDryable(spool.status) ? { runningKey: dryingNow?.key ?? null, methods: dryingMethods, spool: dryableSpool } : undefined}
      />

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
        <div className="flex flex-col gap-4">
          <Card aria-label="Remaining and actions">
            <div className="flex flex-col gap-4">
              <div className="flex items-center gap-4">
                <ItemPicture
                  picture={picture}
                  drawing={filamentDrawing({ storeHex: product.storeHex, colorHexes: product.colorHexes, format: product.format })}
                  alt={`${brand.name} ${product.line ?? product.material} ${product.colorName}`}
                  size="md"
                  priority
                />
                <Swatch name={product.colorName} hex={swatchHex(item)} size="xl" />
              </div>
              <RemainingGauge remainingG={spool.remainingG} initialNetG={spool.initialNetG} size="lg" />
              {detail.location ? (
                <p className="flex items-center gap-1.5 text-sm text-fg-2">
                  <MapPin className="size-4 shrink-0 text-fg-muted" aria-hidden="true" />
                  <span className="truncate">{detail.location.label}</span>
                </p>
              ) : null}
              <SpoolActions
                spool={actionSpool}
                allowedNextStatuses={detail.allowedNextStatuses}
                emptySpool={emptySpool}
                locations={locations}
                editHref={`${href}/edit`}
              />
            </div>
          </Card>

          <Card aria-labelledby="spool-drying-title" data-testid="spool-drying">
            <CardHeader>
              <CardTitle id="spool-drying-title" className="flex items-center gap-2">
                <Droplets className="size-4 text-fg-muted" aria-hidden="true" />
                Drying
              </CardTitle>
              <Link href="/drying" className="link inline-flex min-h-11 items-center text-sm lg:min-h-0">
                Drying log
              </Link>
            </CardHeader>
            <div className="flex flex-col gap-4">
              {dryingNow ? (
                <RunningSessionCard session={dryingNow} names={names} now={now} exceptSpoolId={spool.id} />
              ) : isDryable(spool.status) ? (
                <StartDryingButton methods={dryingMethods} spools={[dryableSpool]} />
              ) : null}
              <DryingHistory
                sessions={dryingHistory}
                names={names}
                exceptSpoolId={spool.id}
                emptyText={dryingNow ? null : spool.driedAt ? "No drying sessions logged for this spool yet." : "Never dried in SPOOLROOM."}
              />
            </div>
          </Card>

          <Card aria-labelledby="spool-details-title">
            <CardHeader>
              <CardTitle id="spool-details-title">Details</CardTitle>
            </CardHeader>
            <KeyValueList items={details} columns={2} />
          </Card>
        </div>

        <div className="flex flex-col gap-4">
          <Card aria-labelledby="spool-product-title">
            <CardHeader>
              <CardTitle id="spool-product-title">Product</CardTitle>
            </CardHeader>
            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
              <Link href={`/inventory/new?again=${spool.code}`} className={buttonVariants({ variant: "secondary" })}>
                <RotateCcw className="size-4" aria-hidden="true" />
                Buy again
              </Link>
              <Link href={`/reorder?product=${spool.productId}`} className={buttonVariants({ variant: "secondary" })} data-testid="spool-reorder">
                <ShoppingCart className="size-4" aria-hidden="true" />
                Reorder
              </Link>
              {storeHref ? (
                <a
                  href={storeHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={buttonVariants({ variant: "secondary" })}
                >
                  <ExternalLink className="size-4" aria-hidden="true" />
                  Reorder
                  <span className="sr-only"> (opens the store in a new tab)</span>
                </a>
              ) : null}
              <Link href={`/catalog/${product.id}`} className={buttonVariants({ variant: "ghost" })}>
                <Library className="size-4" aria-hidden="true" />
                Product page
              </Link>
            </div>
          </Card>

          <Card aria-labelledby="spool-label-title">
            <CardHeader>
              <CardTitle id="spool-label-title" className="flex items-center gap-2">
                <Tag className="size-4 text-fg-muted" aria-hidden="true" />
                Label
              </CardTitle>
            </CardHeader>
            <LabelCard
              spoolId={spool.id}
              printedLabel={spool.labelPrintedAt ? formatDate(spool.labelPrintedAt) : null}
              printHref={`/labels?ids=${spool.id}`}
            />
          </Card>

          {printerSync ? <PrinterSyncCard view={printerSync} spoolId={spool.id} remainingG={spool.remainingG} /> : null}

          <SpoolPrints items={prints.items} total={prints.total} />

          <Card aria-labelledby="spool-history-title">
            <CardHeader>
              <CardTitle id="spool-history-title">Usage history</CardTitle>
            </CardHeader>
            <UsageHistory events={detail.usageEvents} names={names} />
          </Card>
        </div>
      </div>
    </>
  );
}
