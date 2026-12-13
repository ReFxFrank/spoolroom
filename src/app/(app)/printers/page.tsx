import { CircleHelp, Printer, Settings } from "lucide-react";
import { PrintEnglish } from "@/components/print-english";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { getDb } from "@/db/client";
import { Swatch } from "@/components/swatch";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Pill } from "@/components/ui/status-pill";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { AcceptAmsButton } from "@/components/printer-sync/accept-ams-button";
import { LiveRefresh } from "@/components/printer-sync/live-refresh";
import {
  bannerViewer,
  formatClock,
  phaseLabel,
  phaseTone,
  RECONNECT_HREF,
  signedGrams,
  syncBanners,
} from "@/components/printer-sync/printer-sync-logic";
import { SyncBanners } from "@/components/printer-sync/sync-banners";
import { InstalledCard } from "@/components/accessories/installed-card";
import { nozzleReports } from "@/lib/accessories/nozzle";
import { installedOnPrinters } from "@/lib/accessories/service";
import { accessoryVisuals } from "@/lib/accessories/visuals";
import { askOwnerText, isOwnerActor } from "@/lib/auth/actor";
import { requireSession } from "@/lib/auth/session";
import { formatGrams } from "@/lib/format";
import { getOwnerDisplayName } from "@/lib/inventory/settings";
import { listSpools } from "@/lib/inventory/spools";
import { getPrinterSyncStatus } from "@/lib/printer-sync/status";
import { getPrintersView, spoolOptions, syncClock, type PrintJobView, type PrintersView } from "@/lib/printer-sync/view";
import { PrinterPanel } from "./_components/printer-panel";
import { AssignQuestion, ClaimQuestion, ReviewQuestion, SetupQuestion } from "./_components/questions";
import { SlotSheetProvider } from "./_components/slot-sheet";

export const metadata: Metadata = { title: "Printers" };

export default function PrintersPage() {
  return (
    <>
      <PageHeader
        title="Printers"
        description="What's in each AMS slot, as your Bambu printers report it."
        actions={
          <>
            <LiveRefresh />
            <Link href="/settings/printers" className={buttonVariants({ variant: "ghost", size: "sm" })}>
              <Settings className="size-4" aria-hidden="true" />
              Sync settings
            </Link>
          </>
        }
      />
      <Suspense fallback={<PageSkeleton />}>
        <PrintersData />
      </Suspense>
    </>
  );
}

async function PrintersData() {
  const session = await requireSession();
  await connection();
  const db = getDb();
  const now = syncClock();
  // Connecting the Bambu account is owner-only: members get "Ask <owner> to ..." instead.
  const isOwner = isOwnerActor(session.actor);
  const ownerName = getOwnerDisplayName(db);
  const status = getPrinterSyncStatus(db, { now });
  const banners = syncBanners(status, now, bannerViewer(session.actor, ownerName));
  const spools = listSpools(db, { status: ["ordered", "sealed", "open", "loaded", "empty"] });
  const view = getPrintersView(db, spools);
  const options = spoolOptions(spools);

  if (view.printers.length === 0) {
    return (
      <div className="flex flex-col gap-4">
        <SyncBanners banners={banners} reconnectHref={RECONNECT_HREF} />
        <Card>
          <EmptyState
            icon={Printer}
            title={status.account ? "No printers on your Bambu account" : "Connect your Bambu account"}
            description={
              status.account
                ? isOwner
                  ? "Bind your printers in Bambu Handy, then tap Refresh printers in Settings > Printers."
                  : `Bind the printers in Bambu Handy. ${askOwnerText(ownerName, "refresh the printer list in Settings > Printers")}`
                : isOwner
                  ? "SPOOLROOM then shows which spool is in each AMS slot and books the grams each print uses. You can still record slots by hand under Locations."
                  : `${askOwnerText(ownerName, "connect the Bambu account in Settings > Printers")} SPOOLROOM then shows which spool is in each AMS slot. You can still record slots by hand under Locations.`
            }
            actions={
              <>
                <Link href="/settings/printers" className={buttonVariants({ variant: isOwner ? "primary" : "secondary" })}>
                  {status.account || !isOwner ? "Open Settings > Printers" : "Connect in Settings"}
                </Link>
                <Link href="/locations" className="link inline-flex min-h-11 items-center text-sm lg:min-h-0">
                  Record slots by hand
                </Link>
              </>
            }
          />
        </Card>
      </div>
    );
  }

  return (
    <SlotSheetProvider options={options}>
      <div className="flex flex-col gap-4 lg:gap-5">
        <SyncBanners banners={banners} reconnectHref={RECONNECT_HREF} />
        {status.phase !== "connected" ? (
          <p className="flex flex-wrap items-center gap-2 text-sm text-fg-2" data-testid="sync-phase-line">
            <Pill tone={phaseTone(status.phase)}>
              <span className="pill-dot" aria-hidden="true" />
              {phaseLabel(status.phase)}
            </Pill>
            {status.message ? <span className="min-w-0">{status.message}</span> : null}
          </p>
        ) : null}

        <Questions view={view} options={options} now={now} />

        {view.printers.map((p) => (
          <PrinterPanel key={p.serial} printer={p} statusRequestsEnabled={status.statusRequestsEnabled} now={now} />
        ))}

        <InstalledSection now={now} />

        <div className="grid gap-4 lg:grid-cols-2 lg:gap-5">
          <DriftCard view={view} now={now} />
          <PrintsCard awaiting={view.awaiting} recent={view.recent} now={now} />
        </div>
      </div>
    </SlotSheetProvider>
  );
}

function Questions({ view, options, now }: { view: PrintersView; options: ReturnType<typeof spoolOptions>; now: number }) {
  if (view.openCount === 0) return null;
  return (
    <Card aria-labelledby="printers-questions">
      <CardHeader>
        <CardTitle id="printers-questions" className="flex items-center gap-2">
          <CircleHelp className="size-4 text-hotend-text" aria-hidden="true" />
          Needs your answer
        </CardTitle>
        <span className="muted text-sm tabular">{view.openCount}</span>
      </CardHeader>
      <ul className="flex flex-col gap-3">
        {view.setup.map((q) => (
          <SetupQuestion key={`s${q.promptId}`} q={q} />
        ))}
        {view.claims.map((q) => (
          <ClaimQuestion key={`c${q.promptId}`} q={q} />
        ))}
        {view.assigns.map((q) => (
          <AssignQuestion key={`a${q.promptId}`} q={q} />
        ))}
        {view.reviews.map((j) => (
          <ReviewQuestion key={`r${j.jobId}`} job={j} options={options} now={now} />
        ))}
      </ul>
    </Card>
  );
}

function DriftCard({ view, now }: { view: PrintersView; now: number }) {
  return (
    <Card aria-labelledby="printers-drift">
      <CardTitle id="printers-drift">AMS cross-check</CardTitle>
      <p className="muted mt-1 mb-3 text-sm leading-relaxed">
        For RFID spools SPOOLROOM takes what the AMS estimates is left, like Bambu Studio, and books each print&rsquo;s grams in between.
        When they differ by more than 5% (at least 10 g), it follows the AMS, once a running print is booked. A weigh-in or an amount
        you set by hand wins: those spools show here when the AMS disagrees, to weigh again or use the AMS value.
      </p>
      {view.drift.length === 0 ? (
        <p className="text-sm text-fg-2">No RFID spool disagrees with the AMS right now.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line">
          {view.drift.map(({ spool, drift }) => (
            <li key={spool.id} className="flex flex-col gap-2 py-3 first:pt-0" data-testid={`drift-${spool.code}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Link href={`/inventory/${spool.code}`} className="flex min-w-0 items-center gap-2 hover:underline">
                  <Swatch name={spool.colorName} hex={spool.swatchHex} size="sm" layout="inline" />
                  <span className="mono text-xs text-fg-muted">{spool.code}</span>
                </Link>
                <Pill tone="amber">AMS {signedGrams(drift.driftG)}</Pill>
              </div>
              <p className="text-sm text-fg-2 tabular">
                SPOOLROOM {formatGrams(spool.remainingG)} · AMS {formatGrams(drift.amsG)} ({drift.amsPercent}%) · read {formatClock(drift.observedAt, now)}
              </p>
              <p className="muted text-xs">
                {drift.mode === "anchored"
                  ? "Weighed or set by hand, so SPOOLROOM keeps that figure until you choose."
                  : "SPOOLROOM follows the AMS with its next reading."}
              </p>
              <div className="flex flex-wrap gap-2">
                <Link href={`/inventory/${spool.code}`} className={buttonVariants({ variant: "primary", size: "sm" })}>
                  Weigh it
                </Link>
                <AcceptAmsButton spoolId={spool.id} amsG={drift.amsG} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function PrintsCard({ awaiting, recent, now }: { awaiting: PrintJobView[]; recent: PrintJobView[]; now: number }) {
  return (
    <Card aria-labelledby="printers-prints">
      <CardHeader>
        <CardTitle id="printers-prints">Recent prints</CardTitle>
        <Link href="/prints" className="link inline-flex min-h-11 items-center text-sm lg:min-h-0" data-testid="printers-all-prints">
          All prints
        </Link>
      </CardHeader>
      <p className="muted mt-1 mb-3 text-sm leading-relaxed">
        After each print SPOOLROOM asks Bambu Cloud once for the slicer&rsquo;s grams and books them to the spools that were in the slots
        (an estimate; failed prints are scaled by their progress).
      </p>
      {awaiting.length === 0 && recent.length === 0 ? (
        <p className="text-sm text-fg-2">No prints recorded yet.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line">
          {awaiting.map((j) => (
            <li key={j.jobId} className="flex flex-wrap items-baseline justify-between gap-2 py-2.5 first:pt-0">
              <span className="min-w-0 text-sm text-fg">
                {j.name}<PrintEnglish english={j.nameEnglish} /> <span className="text-fg-muted">· {j.printerName}</span>
              </span>
              <span className="text-xs text-fg-muted">Getting the grams from Bambu Cloud…</span>
            </li>
          ))}
          {recent.map((j) => (
            <li key={j.jobId} className="flex flex-wrap items-baseline justify-between gap-2 py-2.5 first:pt-0">
              <Link href={`/prints/${j.jobId}`} className="link min-w-0 text-sm">
                {j.name}<PrintEnglish english={j.nameEnglish} /> <span className="text-fg-muted">· {j.printerName}</span>
              </Link>
              <span className="text-xs text-fg-muted tabular">
                {formatGrams(j.bookedG)}
                {j.result === "FAILED" ? " (failed, scaled)" : ""} · {formatClock(j.endedAt ?? j.startedAt, now)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** Hotend and build plate on each printer, with print hours and the nozzle question. */
function InstalledSection({ now }: { now: number }) {
  const db = getDb();
  const installed = installedOnPrinters(db, now);
  if (installed.length === 0) return null;
  const checks = nozzleReports(db).filter((c) => c.open);
  const visuals = accessoryVisuals(db, installed.flatMap((p) => [p.hotend, p.plate]));
  return (
    <section aria-labelledby="installed-title" className="flex flex-col gap-3" data-testid="installed-section">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="installed-title" className="section-title">
          Installed
        </h2>
        <Link href="/accessories" className="link inline-flex min-h-11 items-center text-sm lg:min-h-0">
          All hotends and plates
        </Link>
      </div>
      <div className="grid gap-4 lg:grid-cols-2 lg:gap-5">
        {installed.map((p) => (
          <InstalledCard key={p.printerId} printer={p} check={checks.find((c) => c.printerId === p.printerId) ?? null} returnTo="/printers" visuals={visuals} />
        ))}
      </div>
    </section>
  );
}
