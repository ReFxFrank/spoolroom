import { Droplets, ExternalLink, Timer } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { DryingHistory, RunningSessionCard } from "@/components/drying/session-list";
import { Figure } from "@/components/motion/rolling-number";
import { ItemPicture } from "@/components/pictures/item-picture";
import { filamentDrawing, spoolScene, spoolSwatchHex } from "@/components/pictures/specs";
import { StudioView } from "@/components/studio/studio-view";
import { cleanHexes, SwatchDisc } from "@/components/swatch";
import { RemainingGauge } from "@/components/ui/gauge";
import { gaugeTone } from "@/components/ui/gauge-logic";
import { KeyValueList, type KeyValueItem } from "@/components/ui/key-value";
import { Row, Rows } from "@/components/ui/rows";
import { MoreLink, Section } from "@/components/ui/section";
import { Pill, STATUS_LABEL } from "@/components/ui/status-pill";
import { getDb } from "@/db/client";
import type { RemainingSource } from "@/db/schema/inventory";
import { attributionNames } from "@/lib/auth/household";
import { requireSession } from "@/lib/auth/session";
import { isDryable, openTooLong, openTooLongText } from "@/lib/drying/logic";
import { dryingClock, listDryingHistory, recentDryingMethods, runningSessionForSpool } from "@/lib/drying/service";
import { daysLeftText } from "@/lib/forecast/logic";
import { productForecast } from "@/lib/forecast/service";
import { formatDate, formatGrams, formatMoney } from "@/lib/format";
import { locationOptions } from "@/lib/inventory/locations";
import { stockByProduct } from "@/lib/inventory/queries";
import { getDryingOpenDays, getOwnerDisplayName } from "@/lib/inventory/settings";
import { getSpoolDetail, listSpools } from "@/lib/inventory/spools";
import { productPictures } from "@/lib/pictures/service";
import { getSpoolPrinterSyncView } from "@/lib/printer-sync/view";
import { printsForSpool } from "@/lib/prints/service";
import { safeExternalHref } from "@/lib/safe-url";
import { getSampleManifest } from "@/lib/sample-data/service";
import { cn } from "@/lib/utils";
import { materialSuffix, productTitle } from "../_lib/group";
import { codeFromSegment, safeDecode } from "../_lib/spool-code";
import { FROM_LABEL_PARAM, FROM_LABEL_VALUE } from "../../s/[code]/label-target";
import { arrivalSheet, DO_PARAM } from "./action-plan";
import { figureSize, gramsNumber } from "./grams-number";
import { LabelCard } from "./label-card";
import { LabelQuickActions } from "./label-quick-actions";
import { PrinterSyncCard } from "./printer-sync-card";
import { SpoolActions } from "./spool-actions";
import { SpoolPrints } from "./spool-prints";
import { SpoolPageSkeleton } from "./spool-skeleton";
import { SpoolStage } from "./spool-stage";
import { UsageHistory } from "./usage-history";
import { UseChart } from "./use-chart";
import { spoolStory } from "./use-chart-logic";

export async function generateMetadata({ params }: PageProps<"/inventory/[code]">): Promise<Metadata> {
  const { code } = await params;
  return { title: codeFromSegment(code) ?? "Spool" };
}

export default function SpoolDetailPage({ params, searchParams }: PageProps<"/inventory/[code]">) {
  return (
    <Suspense fallback={<SpoolPageSkeleton />}>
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
  // What the address asks for survives the redirect: a label printed with an old spelling still gets
  // its quick actions, and ?do=weigh its sheet.
  if (safeDecode(rawCode) !== detail.spool.code) {
    const query = new URLSearchParams();
    if (fromLabel) query.set(FROM_LABEL_PARAM, FROM_LABEL_VALUE);
    const wanted = sp[DO_PARAM];
    const sheet = typeof wanted === "string" ? arrivalSheet(wanted) : null;
    if (sheet) query.set(DO_PARAM, sheet);
    redirect(`/inventory/${detail.spool.code}${query.size > 0 ? `?${query}` : ""}`);
  }

  const { spool, product, brand, purchase } = detail;
  // Only an http(s) store link becomes the store link (a restored backup could hold anything).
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
  const hex = spoolSwatchHex(product);
  const drying = isDryable(spool.status)
    ? { runningKey: dryingNow?.key ?? null, methods: dryingMethods, spool: { id: spool.id, code: spool.code, colorName: product.colorName, hex } }
    : null;
  const tooLong = openTooLong({ ...spool, locationType: detail.location?.type ?? null, material: product.material, line: product.line }, getDryingOpenDays(db), now, dryingNow !== null);
  const prints = printsForSpool(db, spool.id);
  const suffix = materialSuffix(product);
  const title = productTitle({ brandName: brand.name, line: product.line, material: product.material });
  const sample = getSampleManifest(db)?.ids.spools.includes(spool.id) ?? false;
  const past = spool.status === "empty" || spool.status === "archived";
  const story = spoolStory(detail.usageEvents, { productId: product.id, initialNetG: spool.initialNetG, openedAt: spool.openedAt, ended: past }, now);
  // The pace is known per product, never per spool.
  const onHand = stockByProduct(db, [product.id]).get(product.id)?.gramsOnHand ?? 0;
  const daysLeft = onHand > 0 ? productForecast(db, product.id, onHand, now).daysLeft : null;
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
    { label: "Sold as", value: `${formatGrams(product.netWeightG)} ${product.format}` },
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
    ...(spool.batchNumber ? [{ label: "Batch", value: spool.batchNumber, mono: true }] : []),
    ...(spool.notes ? [{ label: "Notes", value: <span className="whitespace-pre-line">{spool.notes}</span>, wide: true }] : []),
  ];

  const full = { ...product, ...spool };
  const alt = `${title} ${product.colorName}`;
  const percent = detail.percentRemaining;
  const figure = gramsNumber(spool.remainingG);
  const dryingId = `drying-${spool.code}`;
  const pills = spool.status === "ordered" || spool.status === "archived" || sample || tooLong !== null || dryingNow !== null;
  const inPrinter = detail.location !== null && detail.location.printerId !== null;
  const loadedHere = spool.status === "loaded" && inPrinter;
  // Printers shows only printers that sync; a printer kept by hand has its page under Locations.
  const placeHref = !detail.location
    ? undefined
    : printerSync?.slot
      ? `/printers?slot=${detail.location.id}`
      : inPrinter
        ? `/locations/printers/${detail.location.printerId}`
        : `/inventory?location=${detail.location.id}`;
  const dryingSection = (
    <Section
      id={dryingId}
      title="Drying"
      className="spool-section"
      action={<MoreLink href="/drying">Drying log</MoreLink>}
      data-testid="spool-drying"
    >
      <div className="flex flex-col gap-5">
        {dryingNow ? <RunningSessionCard session={dryingNow} names={names} now={now} exceptSpoolId={spool.id} /> : null}
        <DryingHistory
          sessions={dryingHistory}
          names={names}
          exceptSpoolId={spool.id}
          emptyText={dryingNow ? null : spool.driedAt ? "No drying sessions logged for this spool yet." : "Never dried in SPOOLROOM."}
        />
      </div>
    </Section>
  );

  return (
    <>
      <LabelQuickActions
        fromLabel={fromLabel}
        spool={actionSpool}
        allowedNextStatuses={detail.allowedNextStatuses}
        emptySpool={emptySpool}
        locations={locations}
        drying={drying}
      />

      <div className="spool-page">
        <div className="spool-main">
          <SpoolStage className="spool-stage">
            {picture?.source === "own" ? (
              <>
                <ItemPicture picture={picture} drawing={filamentDrawing(full)} alt={alt} size="lg" priority className="spool-photo spool-hero" />
                <StudioView scene={spoolScene(full, { zoom: 3.4 })} turn="drag" className="spool-beside" />
              </>
            ) : (
              <>
                <StudioView
                  scene={spoolScene(full, { zoom: 3.6, yaw: 0.56 })}
                  opening={percent > 0 && percent < 100 ? spoolScene({ ...full, remainingG: spool.initialNetG }, { zoom: 3.6, yaw: 0.56 }) : undefined}
                  turn="drag"
                  className="spool-hero size-full"
                />
                {picture ? (
                  <ItemPicture picture={picture} drawing={filamentDrawing(full)} alt={alt} size="lg" priority className="spool-official" />
                ) : null}
              </>
            )}
          </SpoolStage>

          <header>
            <div className="spool-name">
              <h1 className="page-title">{product.colorName}</h1>
              <span className="spool-code">{spool.code}</span>
            </div>
            <div className="spool-what">
              <span className="spool-hex">
                <SwatchDisc name={product.colorName} hex={hex} size="sm" />
                <span>{cleanHexes(hex).join(" / ") || "No hex"}</span>
              </span>
              <span>
                <Link href={`/catalog/${product.id}`} className="link">
                  {title}
                </Link>
                {suffix ? ` · ${suffix}` : ""}
              </span>
            </div>
            {pills ? (
              <p className="mt-3 flex flex-wrap items-center gap-2">
                {spool.status === "ordered" ? <Pill tone="outline">Ordered</Pill> : null}
                {spool.status === "archived" ? <Pill>Archived</Pill> : null}
                {dryingNow ? (
                  <Pill>
                    <Droplets className="size-3" aria-hidden="true" />
                    Drying
                  </Pill>
                ) : null}
                {tooLong ? (
                  <Pill tone="hot" className="h-auto min-h-6 max-w-full py-1 whitespace-normal">
                    <Timer className="size-3" aria-hidden="true" />
                    <span data-testid="open-too-long">{openTooLongText(tooLong)}</span>
                  </Pill>
                ) : null}
                {sample ? <Pill>Sample</Pill> : null}
              </p>
            ) : null}
          </header>

          <Rows closed aria-label="Place" className="spool-place">
            <Row
              title={detail.location ? `${loadedHere ? "Loaded in " : ""}${detail.location.place}` : "No place yet"}
              value={
                printerSync?.slot?.active
                  ? "Printing"
                  : loadedHere || spool.status === "ordered" || spool.status === "archived"
                    ? undefined
                    : STATUS_LABEL[spool.status]
              }
              href={placeHref}
            />
          </Rows>

          <section aria-label="Remaining and actions" className="flex flex-col gap-4">
            <div className="spool-left">
              <Figure value={figure} unit="g" size={figureSize(figure)} />
              <p className="spool-left-side">
                <span className={cn("spool-percent", !past && gaugeTone(percent) === "critical" && "text-hot")}>{percent} % left</span>
                <span>{SOURCE_LABEL[spool.remainingSource]}</span>
                {spool.remainingUpdatedAt ? <span>{formatDate(spool.remainingUpdatedAt)}</span> : null}
              </p>
            </div>
            <RemainingGauge remainingG={spool.remainingG} initialNetG={spool.initialNetG} size="lg" hideLabel tint={cleanHexes(hex)} />
            {daysLeft !== null ? (
              <p className="caption">
                All {product.colorName} you have: {daysLeftText(daysLeft)}
              </p>
            ) : null}
            <SpoolActions
              spool={actionSpool}
              allowedNextStatuses={detail.allowedNextStatuses}
              emptySpool={emptySpool}
              locations={locations}
              drying={drying}
              editHref={`${href}/edit`}
              labelHref={`/labels?ids=${spool.id}`}
              dryingId={dryingId}
            />
          </section>
        </div>

        <div className="spool-more-info">
          {dryingNow ? dryingSection : null}
          {story ? <UseChart story={story} hex={hex} /> : null}
          <SpoolPrints items={prints.items} total={prints.total} />
          {dryingNow ? null : dryingSection}
          <Section title="Usage history">
            <UsageHistory events={detail.usageEvents} names={names} />
          </Section>
          {printerSync ? <PrinterSyncCard view={printerSync} spoolId={spool.id} remainingG={spool.remainingG} /> : null}
          <Section title="Label">
            <LabelCard spoolId={spool.id} printedLabel={spool.labelPrintedAt ? formatDate(spool.labelPrintedAt) : null} printHref={`/labels?ids=${spool.id}`} />
          </Section>
          <Section title="Product">
            <Rows>
              <Row title="Product page" sub={detail.isStaple ? "Staple" : undefined} href={`/catalog/${product.id}`} />
              <Row title="Buy again" sub="Add another one like this" href={`/inventory/new?again=${spool.code}`} />
              <Row title="Reorder" sub="Put an order together" href={`/reorder?product=${spool.productId}`} data-testid="spool-reorder" />
              {storeHref ? (
                <li>
                  <a href={storeHref} target="_blank" rel="noopener noreferrer" className="row-main">
                    <span className="row-text">
                      <span className="row-title">
                        Store page<span className="sr-only"> (opens the store in a new tab)</span>
                      </span>
                      <span className="row-sub">{new URL(storeHref).hostname.replace(/^www\./, "")}</span>
                    </span>
                    <ExternalLink className="row-chevron" aria-hidden="true" />
                  </a>
                </li>
              ) : null}
            </Rows>
          </Section>
          <Section
            title="Details"
            action={
              <MoreLink href={`${href}/edit`}>
                Edit<span className="sr-only"> details</span>
              </MoreLink>
            }
          >
            <KeyValueList items={details} />
          </Section>
        </div>
      </div>
    </>
  );
}
