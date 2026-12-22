import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { FirstRun } from "@/components/home/first-run";
import { HomePrint } from "@/components/home/home-print";
import { NeedsYou } from "@/components/home/needs-you";
import { RecentSpools } from "@/components/home/recent";
import { AddRows, DryingNow, SyncNotice, UpNext } from "@/components/home/sections";
import { HomeSkeleton } from "@/components/home/skeleton";
import { Staples } from "@/components/home/staples";
import { InStock, StockHero } from "@/components/home/stock";
import { HomeAmsStrip } from "@/components/printer-sync/home-ams-strip";
import { bannerViewer, syncBanners } from "@/components/printer-sync/printer-sync-logic";
import { SampleBanner } from "@/components/sample-data/sample-banner";
import { getDb } from "@/db/client";
import { openNozzleChecks } from "@/lib/accessories/nozzle";
import { reorderAlerts } from "@/lib/accessories/service";
import { askOwnerText, isOwnerActor } from "@/lib/auth/actor";
import { attributionNames } from "@/lib/auth/household";
import { requireSession } from "@/lib/auth/session";
import { isPastPlanned } from "@/lib/drying/logic";
import { dryingCardContext, dryingClock, listRunningSessions, needsDrying } from "@/lib/drying/service";
import { lastPrints } from "@/lib/home/last-prints";
import { homeNeeds } from "@/lib/home/needs";
import { homePrinter } from "@/lib/home/print";
import { lowStaples, stapleEntries } from "@/lib/home/staples";
import { getOwnerDisplayName, getSettings } from "@/lib/inventory/settings";
import { homeSummary } from "@/lib/inventory/summary";
import { dueSummary } from "@/lib/maintenance/service";
import { productPictures } from "@/lib/pictures/service";
import { loadUpNext } from "@/lib/print-queue/service";
import { getPrinterSyncStatus } from "@/lib/printer-sync/status";
import { getHomeStripView } from "@/lib/printer-sync/view";
import { onSaleProductIds } from "@/lib/sale-watch/service";
import { canLoadSampleData, sampleDataStatus } from "@/lib/sample-data/service";

export const metadata: Metadata = { title: "Home" };

export default function HomePage() {
  return (
    <>
      {/* What prints is the title one sees; its name is the first h2. */}
      <h1 className="sr-only">Home</h1>
      <Suspense fallback={<HomeSkeleton />}>
        <HomeData />
      </Suspense>
    </>
  );
}

async function HomeData() {
  const session = await requireSession();
  await connection();
  const db = getDb();
  const now = dryingClock();
  const isOwner = isOwnerActor(session.actor);
  const owner = getOwnerDisplayName(db);
  const summary = homeSummary(db);

  const strip = getHomeStripView(db);
  const synced = strip.printers.length > 0;
  const last = lastPrints(db, strip.printers.map((p) => p.serial));
  const printers = strip.printers.map((p) => homePrinter(p, last.get(p.serial) ?? null, now));
  const banners = synced ? syncBanners(getPrinterSyncStatus(db, { now }), now, bannerViewer(session.actor, owner)) : [];
  const boards = synced ? <HomeAmsStrip strip={strip} doing={new Map(printers.map((p) => [p.serial, p.doing]))} /> : null;

  const sessions = listRunningSessions(db);
  const over = sessions.filter((s) => isPastPlanned(s, now));
  const onSale = onSaleProductIds(db, now);
  const staples = stapleEntries(summary);
  const needs = homeNeeds({
    printers: strip.printers,
    questions: strip.openCount,
    drift: strip.driftCount,
    nozzles: openNozzleChecks(db),
    lowStaples: lowStaples(staples, onSale),
    upkeep: dueSummary(db, now).items,
    reorder: reorderAlerts(db, now),
    dried: over,
    toDry: needsDrying(db, now),
  });

  if (summary.totalSpools === 0) {
    return (
      <div className="home">
        <SyncNotice banners={banners} />
        <FirstRun offerSample={isOwner && canLoadSampleData(db)} connect={!synced} />
        <NeedsYou needs={needs} />
        {boards}
      </div>
    );
  }

  const productIds = [...summary.recentSpools.map((s) => s.productId), ...staples.flatMap((s) => (s.productId === null ? [] : [s.productId]))];
  const pictures = productPictures(db, [...new Set(productIds)]);
  const recent = <RecentSpools spools={summary.recentSpools} names={attributionNames(db, owner)} pictures={pictures} drying={dryingCardContext(db, now)} />;
  return (
    <div className="home wide">
      {sampleDataStatus(db).loaded ? <SampleBanner isOwner={isOwner} askOwner={askOwnerText(owner, "remove it in Settings")} /> : null}
      <SyncNotice banners={banners} />
      {synced ? (
        <HomePrint printers={printers}>
          <NeedsYou needs={needs} />
        </HomePrint>
      ) : (
        <StockHero summary={summary} shelf={recent}>
          <NeedsYou needs={needs} />
        </StockHero>
      )}
      {synced ? recent : null}
      {boards}
      <div className="home-rest">
        <InStock summary={summary} currency={getSettings(db).currency} />
        <Staples entries={staples} onSale={onSale} pictures={pictures} />
        <div className="home-stack">
          <DryingNow sessions={sessions.filter((s) => !over.includes(s))} now={now} />
          <UpNext upNext={loadUpNext(db)} />
          <AddRows />
        </div>
      </div>
    </div>
  );
}
