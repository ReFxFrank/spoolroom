import { ChevronRight } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { getDb } from "@/db/client";
import { InstalledCard, NozzleQuestion } from "@/components/accessories/installed-card";
import { PrintEnglish } from "@/components/print-english";
import { AcceptAmsButton } from "@/components/printer-sync/accept-ams-button";
import { AmsPicture } from "@/components/printer-sync/ams-picture";
import { LiveRefresh } from "@/components/printer-sync/live-refresh";
import { bannerViewer, formatClock, phaseLabel, phaseTone, RECONNECT_HREF, signedGrams, syncBanners, type SpoolOption } from "@/components/printer-sync/printer-sync-logic";
import { SyncBanners } from "@/components/printer-sync/sync-banners";
import { ItemPicture } from "@/components/pictures/item-picture";
import { cleanHexes, SwatchDisc, SwatchHex } from "@/components/swatch";
import { buttonVariants } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { Rows } from "@/components/ui/rows";
import { MoreLink, Section } from "@/components/ui/section";
import { Pill } from "@/components/ui/status-pill";
import { openNozzleChecks, type NozzleCheckView } from "@/lib/accessories/nozzle";
import { installedOnPrinters, type PrinterInstalledView } from "@/lib/accessories/service";
import { accessoryVisuals } from "@/lib/accessories/visuals";
import { askOwnerText, isOwnerActor } from "@/lib/auth/actor";
import { requireSession } from "@/lib/auth/session";
import { formatGrams } from "@/lib/format";
import { getOwnerDisplayName } from "@/lib/inventory/settings";
import { listSpools } from "@/lib/inventory/spools";
import { productPictures } from "@/lib/pictures/service";
import { getPrinterSyncStatus } from "@/lib/printer-sync/status";
import { getPrintersView, spoolOptions, syncClock, type PrintJobView, type PrintersView } from "@/lib/printer-sync/view";
import { newestEnded } from "./_components/printer-head";
import { PrinterList } from "./_components/printer-list";
import { PrinterPanel } from "./_components/printer-panel";
import { PrintersSkeleton } from "./_components/printers-skeleton";
import { AssignQuestion, ClaimQuestion, ReviewQuestion, SetupQuestion } from "./_components/questions";
import { SlotSheetProvider, type SlotPlace } from "./_components/slot-sheet";
import { chipDrawing, printColor } from "./_components/spool-look";

export const metadata: Metadata = { title: "Printers" };

export default function PrintersPage() {
  return (
    <div className="wide">
      <PageHeader
        title="Printers"
        actions={
          <>
            <LiveRefresh />
            <Link href="/settings/printers" className={buttonVariants({ variant: "ghost", size: "sm", className: "-mr-4 lg:-mr-3.5" })}>
              Sync settings
            </Link>
          </>
        }
      />
      <Suspense fallback={<PrintersSkeleton />}>
        <PrintersData />
      </Suspense>
    </div>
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

  if (view.printers.length === 0) {
    return (
      <div className="printers">
        <SyncBanners banners={banners} reconnectHref={RECONNECT_HREF} />
        <NoPrinters connected={status.account !== null} isOwner={isOwner} ownerName={ownerName} />
      </div>
    );
  }

  // The pickers show a photo someone took of the spool; the rest are drawn from the options.
  const pictures = productPictures(db, spools.map((s) => s.productId));
  const spoolById = new Map(spools.map((s) => [s.id, s]));
  const options = spoolOptions(spools).map((o): SpoolOption => {
    const spool = spoolById.get(o.id);
    const photo = spool && pictures.get(spool.productId);
    return { ...o, ...(spool && spool.format !== "spool" ? { format: spool.format } : {}), ...(photo?.source === "own" ? { photo } : {}) };
  });
  const places = view.printers.flatMap((p) =>
    p.units.flatMap((u) =>
      u.slots.filter((slot) => slot.locationId !== null).map((slot): SlotPlace => ({ printerName: p.name, slot, neededG: p.print?.runoutWarnings.find((w) => w.slotKey === slot.key)?.neededG ?? null })),
    ),
  );
  const last = newestEnded([...view.awaiting, ...view.reviews, ...view.recent]);
  const installed = installedOnPrinters(db, now);
  const synced = new Set(view.printers.map((p) => p.linkedPrinter?.id));

  return (
    <SlotSheetProvider options={options} places={places}>
      <div className="printers">
        {banners.length > 0 || status.phase !== "connected" ? (
          <div className="flex flex-col gap-3">
            <SyncBanners banners={banners} reconnectHref={RECONNECT_HREF} />
            {status.phase !== "connected" ? (
              <p className="caption flex flex-wrap items-center gap-2" data-testid="sync-phase-line">
                <Pill tone={phaseTone(status.phase)}>
                  <span className="pill-dot" aria-hidden="true" />
                  {phaseLabel(status.phase)}
                </Pill>
                {status.message ? <span className="min-w-0">{status.message}</span> : null}
              </p>
            ) : null}
          </div>
        ) : null}

        <Questions view={view} checks={openNozzleChecks(db)} options={options} now={now} />

        <PrinterList>
          {view.printers.map((p) => (
            <PrinterPanel
              key={p.serial}
              printer={p}
              last={last.get(p.serial) ?? null}
              installed={installed.find((i) => i.printerId === p.linkedPrinter?.id) ?? null}
              statusRequestsEnabled={status.statusRequestsEnabled}
              askOwner={isOwner ? null : askOwnerText(ownerName, "let SPOOLROOM ask printers for a full status in Settings > Printers")}
              now={now}
            />
          ))}
        </PrinterList>

        <InstalledElsewhere printers={installed.filter((i) => !synced.has(i.printerId))} />

        <div className="printers-below">
          <CrossCheck view={view} now={now} />
          <RecentPrints awaiting={view.awaiting} recent={view.recent} now={now} />
        </div>
      </div>
    </SlotSheetProvider>
  );
}

function NoPrinters({ connected, isOwner, ownerName }: { connected: boolean; isOwner: boolean; ownerName: string }) {
  const title = connected ? "No printers on your Bambu account" : "Connect your Bambu account";
  const text = connected
    ? isOwner
      ? "Bind your printers in Bambu Handy, then tap Refresh printers in Settings > Printers."
      : `Bind the printers in Bambu Handy. ${askOwnerText(ownerName, "refresh the printer list in Settings > Printers")}`
    : isOwner
      ? "SPOOLROOM then shows which spool is in each AMS slot and books the grams each print uses. You can still record slots by hand under Locations."
      : `${askOwnerText(ownerName, "connect the Bambu account in Settings > Printers")} SPOOLROOM then shows which spool is in each AMS slot. You can still record slots by hand under Locations.`;
  return (
    <section aria-labelledby="no-printers" className="printers-none">
      <AmsPicture slots={[]} />
      <div>
        <h2 id="no-printers" className="headline text-balance">
          {title}
        </h2>
        <p className="mt-1.5 max-w-md text-[0.9375rem] leading-[1.375rem] text-pretty text-fg-2">{text}</p>
        <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-2">
          <Link href="/settings/printers" className={buttonVariants({ variant: isOwner ? "primary" : "secondary" })}>
            {connected || !isOwner ? "Open Settings > Printers" : "Connect in Settings"}
          </Link>
          <Link href="/locations" className="link inline-flex min-h-11 items-center text-sm">
            Record slots by hand
          </Link>
        </div>
      </div>
    </section>
  );
}

function Questions({ view, checks, options, now }: { view: PrintersView; checks: readonly NozzleCheckView[]; options: readonly SpoolOption[]; now: number }) {
  const count = view.openCount + checks.length;
  if (count === 0) return null;
  const first = [...view.setup, ...view.claims, ...view.assigns][0]?.promptId ?? null;
  return (
    <Section id="printers-questions" title="Needs your answer" count={count}>
      <Rows closed>
        {view.setup.map((q) => (
          <SetupQuestion key={`s${q.promptId}`} q={q} lead={q.promptId === first} />
        ))}
        {view.claims.map((q) => (
          <ClaimQuestion key={`c${q.promptId}`} q={q} lead={q.promptId === first} />
        ))}
        {view.assigns.map((q) => (
          <AssignQuestion key={`a${q.promptId}`} q={q} lead={q.promptId === first} />
        ))}
        {view.reviews.map((j) => (
          <ReviewQuestion key={`r${j.jobId}`} job={j} options={options} now={now} />
        ))}
        {checks.map((c, i) => (
          <li key={`n${c.printerId}`}>
            <NozzleQuestion check={c} returnTo="/printers" lead={i === 0 && first === null && view.reviews.length === 0} />
          </li>
        ))}
      </Rows>
    </Section>
  );
}

function CrossCheck({ view, now }: { view: PrintersView; now: number }) {
  return (
    <Section title="AMS cross-check">
      {view.drift.length === 0 ? (
        <p className="text-[0.9375rem] leading-[1.375rem]">No RFID spool disagrees with the AMS right now.</p>
      ) : (
        <Rows>
          {view.drift.map(({ spool, drift }) => (
            <li key={spool.id} data-testid={`drift-${spool.code}`} className="pb-4">
              <Link href={`/inventory/${spool.code}`} className="row-main">
                <ItemPicture picture={null} drawing={chipDrawing(spool)} alt="" size="sm" decorative />
                <span className="row-text">
                  <span className="row-title">
                    {spool.colorName} <span className="printers-aside">{spool.code}</span>
                  </span>
                  <SwatchHex name={spool.colorName} hex={spool.swatchHex} />
                </span>
                <span className="row-value">
                  {signedGrams(drift.driftG)}
                  <span className="row-sub">in the AMS</span>
                </span>
              </Link>
              <p className="caption">
                SPOOLROOM {formatGrams(spool.remainingG)} · AMS {formatGrams(drift.amsG)} ({drift.amsPercent}%) · read {formatClock(drift.observedAt, now)}
                <span className="block">
                  {drift.mode === "anchored"
                    ? "Weighed or set by hand, so SPOOLROOM keeps that figure until you choose."
                    : "SPOOLROOM follows the AMS with its next reading."}
                </span>
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Link href={`/inventory/${spool.code}?do=weigh`} className={buttonVariants({ size: "sm" })}>
                  Weigh it
                </Link>
                <AcceptAmsButton spoolId={spool.id} amsG={drift.amsG} />
              </div>
            </li>
          ))}
        </Rows>
      )}
      <p className="caption mt-2 max-w-xl text-pretty">
        An RFID spool follows the AMS once the two differ by more than 5% (at least 10 g). What you weighed or set by hand stays, and shows here when the AMS disagrees.
      </p>
    </Section>
  );
}

function RecentPrints({ awaiting, recent, now }: { awaiting: readonly PrintJobView[]; recent: readonly PrintJobView[]; now: number }) {
  return (
    <Section
      title="Recent prints"
      action={
        <MoreLink href="/prints" data-testid="printers-all-prints">
          All prints
        </MoreLink>
      }
    >
      {awaiting.length === 0 && recent.length === 0 ? (
        <p className="text-[0.9375rem] leading-[1.375rem]">No prints recorded yet.</p>
      ) : (
        <Rows>
          {[...awaiting, ...recent].map((j) => (
            <PrintRow key={j.jobId} job={j} now={now} />
          ))}
        </Rows>
      )}
      <p className="caption mt-2 max-w-xl text-pretty">The grams are the slicer&rsquo;s estimate, asked for once after each print. A failed print counts as far as it got.</p>
    </Section>
  );
}

function PrintRow({ job: j, now }: { job: PrintJobView; now: number }) {
  const color = printColor(j);
  return (
    <li>
      <Link href={`/prints/${j.jobId}`} className="row-main">
        {color ? <SwatchDisc name={color.colorName} hex={color.swatchHex} /> : null}
        <span className="row-text">
          <span className="row-title">
            {j.name}
            <PrintEnglish english={j.nameEnglish} className="font-normal" />
          </span>
          {color ? (
            <span className="row-sub">
              {color.colorName}, {cleanHexes(color.swatchHex).join(" / ") || "no hex"}
            </span>
          ) : null}
          <span className="row-sub">
            {j.printerName}, {formatClock(j.endedAt ?? j.startedAt, now)}
          </span>
        </span>
        {j.status === "booked" ? (
          <span className="row-value">
            {formatGrams(j.bookedG)}
            {j.result === "FAILED" ? <span className="row-sub"> (failed, scaled)</span> : null}
          </span>
        ) : (
          <span className="row-value">
            <span className="row-sub">Getting the grams from Bambu Cloud…</span>
          </span>
        )}
        <ChevronRight className="row-chevron" aria-hidden="true" />
      </Link>
    </li>
  );
}

/** Hotend and build plate on the printers that aren't synced: the others have theirs under the AMS. */
function InstalledElsewhere({ printers }: { printers: readonly PrinterInstalledView[] }) {
  if (printers.length === 0) return null;
  const visuals = accessoryVisuals(getDb(), printers.flatMap((p) => [p.hotend, p.plate]));
  return (
    <Section title="Installed" data-testid="installed-section" action={<MoreLink href="/accessories">All hotends and plates</MoreLink>}>
      <div className="printers-below">
        {printers.map((p) => (
          <InstalledCard key={p.printerId} printer={p} check={null} returnTo="/printers" visuals={visuals} />
        ))}
      </div>
    </Section>
  );
}
