import { ChevronDown, Download, ExternalLink, ShieldAlert } from "lucide-react";
import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense, type ReactNode } from "react";
import { getDb } from "@/db/client";
import { PageHeader } from "@/components/ui/page-header";
import { Row, Rows } from "@/components/ui/rows";
import { Section as PageSection } from "@/components/ui/section";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { StudioSwitch } from "@/components/studio/studio-switch";
import { actorMemberId, askOwnerText, isOwnerActor } from "@/lib/auth/actor";
import { getActiveMember, listMembers, listPendingInvites } from "@/lib/auth/household";
import { listPasskeys } from "@/lib/auth/passkeys";
import { lastOwnerRecovery, RECOVERY_NOTICE_MS } from "@/lib/auth/recovery";
import { requireSession } from "@/lib/auth/session";
import { AUTO_REFRESH_MARKER, getCatalogStatus, isCatalogRefreshRunning } from "@/lib/catalog/refresh";
import type { CatalogSourceStatus } from "@/lib/catalog/types";
import { LabelPhotoSettings } from "@/components/label-photo/label-photo-settings";
import { TranslateSettings } from "@/components/label-photo/translate-settings";
import { bannerViewer } from "@/components/printer-sync/printer-sync-logic";
import { getLabelSettings, getOwnerDisplayName, getSettings, getTranslateEnabled } from "@/lib/inventory/settings";
import { getDiscordStatus, listPushDevices } from "@/lib/alerts/service";
import { vapidStatus } from "@/lib/alerts/push";
import { printPushOnFor } from "@/lib/print-notify/service";
import { nextSlot, scheduleText } from "@/lib/weekly-summary/schedule";
import { weeklyPushOnFor } from "@/lib/weekly-summary/service";
import { salePushOnFor } from "@/lib/sale-watch/service";
import { isLabelPhotoConfigured } from "@/lib/label-photo/client";
import { labelPhotoStatus } from "@/lib/label-photo/service";
import { translationStatus } from "@/lib/translate/service";
import { getPrinterSyncStatus } from "@/lib/printer-sync/status";
import { getLabelTemplate } from "@/lib/labels/templates";
import { labelPhotoBlock } from "@/components/label-photo/label-photo-logic";
import { phaseLabel, phaseTone } from "@/components/printer-sync/printer-sync-logic";
import { syncClock } from "@/lib/printer-sync/view";
import { countPendingPairings, listTvs } from "@/lib/tv/pairing";
import { listHaTokens } from "@/lib/ha/tokens";
import { barcodeCountsBySource } from "@/lib/scan/barcodes";
import { CatalogRefreshForm } from "./catalog-refresh-form";
import { GeneralForm } from "./general-form";
import { HashLanding } from "./hash-landing";
import { LabelSettings } from "./label-settings";
import { PrinterSyncSection } from "./printer-sync-section";
import { Passkeys } from "./passkeys";
import { PasswordForm } from "./password-form";
import { PeopleSettings } from "./people/people-settings";
import { TvSettings } from "./people/tv-settings";
import { RestoreForm } from "./restore-form";
import { LoadSampleForm, RemoveSampleForm } from "@/components/sample-data/sample-data-forms";
import { canLoadSampleData, sampleDataStatus } from "@/lib/sample-data/service";
import { AlertSettings } from "./alerts/alert-settings";
import { DryingSettings } from "./drying-settings";
import { listFilamentTypes } from "@/lib/inventory/products";
import {
  countState,
  describeBarcodeCounts,
  describeCatalogCounts,
  describeCatalogState,
  formatCatalogTime,
  peopleState,
  shortCatalogVersion,
} from "./settings-logic";

export const metadata: Metadata = { title: "Settings" };

const COMING_LATER = ["API keys"];

export default function SettingsPage(props: PageProps<"/settings">) {
  return (
    <>
      <PageHeader title="Settings" />
      <Suspense fallback={<PageSkeleton />}>
        <SettingsData searchParams={props.searchParams} />
      </Suspense>
    </>
  );
}

async function SettingsData({ searchParams }: { searchParams: PageProps<"/settings">["searchParams"] }) {
  const session = await requireSession();
  const params = await searchParams;
  await connection();
  const db = getDb();
  const settings = getSettings(db);
  // Owner-only parts (people, label-photo settings, backups, the Bambu account connection) are
  // hidden from household members, who get "Ask <owner>" text instead; the actions and routes
  // check requireOwner as well.
  const isOwner = isOwnerActor(session.actor);
  const memberId = actorMemberId(session.actor);
  const member = memberId === null ? undefined : getActiveMember(db, memberId);
  const ownerName = getOwnerDisplayName(db);
  const askOwner = (what?: string) => askOwnerText(ownerName, what);
  // Same source as GET /api/auth/passkeys (the caller's own); rendered on the server so the list shows at once.
  const passkeys = listPasskeys(db, memberId);
  const hasPassword = isOwner || Boolean(member?.passwordHash);
  const labels = getLabelSettings(db);
  const barcodeCounts = barcodeCountsBySource(db);
  const catalogs = getCatalogStatus(db);
  const catalogRefreshing = isCatalogRefreshRunning();
  const now = syncClock();
  // A recovery (a link made on the server, /recover/<token>) is never silent: the owner sees when,
  // for RECOVERY_NOTICE_MS afterwards.
  const haTokenCount = isOwner ? listHaTokens(db).length : 0;
  const recovered = isOwner ? lastOwnerRecovery(db, { since: new Date(now - RECOVERY_NOTICE_MS) }) : null;
  const printerSync = getPrinterSyncStatus(db, { now });
  const labelPhotos = labelPhotoStatus(db, isLabelPhotoConfigured());
  const translations = translationStatus(db);
  const translateEnabled = getTranslateEnabled(db);
  const vapid = vapidStatus();
  const discord = getDiscordStatus(db);
  const sampleLoaded = sampleDataStatus(db).loaded;
  const canLoadSample = !sampleLoaded && canLoadSampleData(db);
  const members = isOwner ? listMembers(db) : [];
  const devices = listPushDevices(db, memberId);
  const colorCount = catalogs.reduce((sum, c) => sum + c.itemCount, 0);
  const catalogFailed = !catalogRefreshing && catalogs.some((c) => c.lastError && c.lastError !== AUTO_REFRESH_MARKER);
  const printerTrouble = phaseTone(printerSync.phase) === "hot";
  const photosPaused = labelPhotos.configured && labelPhotos.enabled && Boolean(labelPhotoBlock(labelPhotos));

  const index: IndexEntry[] = [
    isOwner
      ? { id: "settings-people", name: "People", state: peopleState(ownerName, members.map((m) => m.displayName)) }
      : { id: "settings-account", name: "Your account", state: member?.displayName },
    { id: "settings-general", name: "General", state: settings.currency },
    {
      id: "settings-printers",
      name: "Printers",
      state: printerTrouble && printerSync.account ? "Sign in again" : phaseLabel(printerSync.phase),
      hot: printerTrouble,
    },
    { id: "settings-alerts", name: "Alerts", state: vapid.ok ? countState(devices.length, "device") : "Not configured" },
    { id: "settings-drying", name: "Drying", state: countState(settings.drying_open_days.defaultDays, "day") },
    { id: "settings-labels", name: "Labels", state: `Avery ${getLabelTemplate(labels.templateId).sku}` },
    { id: "settings-barcodes", name: "Learned barcodes", state: barcodeCounts.total.toLocaleString("en-US") },
    { id: "settings-catalogs", name: "Catalogs", state: catalogFailed ? "Update failed" : countState(colorCount, "color"), hot: catalogFailed },
    {
      id: "settings-label-photos",
      name: "Label photos",
      state: !labelPhotos.configured ? "Not set up" : !labelPhotos.enabled ? "Off" : photosPaused ? "Paused" : "On",
      hot: photosPaused,
    },
    { id: "settings-data", name: "Your data" },
    { id: "settings-export", name: "Export", state: "CSV" },
    ...(isOwner
      ? [
          { id: "settings-sample", name: "Sample data", state: sampleLoaded ? "Loaded" : undefined },
          { id: "settings-restore", name: "Restore from backup" },
        ]
      : []),
    { id: "settings-passkeys", name: "Passkeys", state: countState(passkeys.length, "passkey") },
    { id: "settings-password", name: "Password", state: hasPassword ? "Set" : "Not set" },
    { id: "settings-later", name: "Coming later" },
  ];

  return (
    <div className="settings-layout">
      <HashLanding />
      <nav aria-label="Settings sections" className="settings-index">
        <ul className="rows rows-closed">
          {index.map((entry) => (
            <li key={entry.id}>
              <a href={`#${entry.id}`} className="settings-index-row">
                <span className="settings-index-name">{entry.name}</span>
                <span className="settings-index-end">
                  {entry.state ? (
                    <span className="settings-index-state" data-hot={entry.hot || undefined}>
                      {entry.state}
                    </span>
                  ) : null}
                  <ChevronDown className="row-chevron" aria-hidden="true" />
                </span>
              </a>
            </li>
          ))}
        </ul>
      </nav>
      <div className="settings-sections">
      {params["owner-only"] === "1" && !isOwner ? (
        <p className="notice-error" role="alert" data-testid="owner-only-notice">
          <ShieldAlert className="size-[1.125rem] shrink-0" aria-hidden="true" />
          That page is for the owner. {askOwner("help with it")}
        </p>
      ) : null}

      {isOwner ? (
        <Section
          id="settings-people"
          title="People"
          description="Give the people you live with their own sign-in. They can do everything except these admin settings."
        >
          <div className="settings-parts">
            <PeopleSettings ownerName={ownerName} members={members} invites={listPendingInvites(db)} />
            <TvSettings tvs={listTvs(db, now)} pendingCodes={countPendingPairings(db, now)} />
            <div data-testid="settings-ha">
              <h3 className="settings-sub">Home Assistant</h3>
              <p className="settings-note mt-1 mb-2">
                Read-only sensors for spool levels, low stock, prints and maintenance, with a token you can revoke.
              </p>
              <Rows closed>
                <Row
                  href="/settings/home-assistant"
                  title={haTokenCount === 0 ? "Set up Home Assistant" : `Home Assistant tokens (${haTokenCount})`}
                />
              </Rows>
            </div>
          </div>
        </Section>
      ) : (
        <Section id="settings-account" title="Your account">
          <p className="text-sm text-fg-2" data-testid="member-account">
            Signed in as <span className="font-medium text-fg">{member?.displayName}</span>
            {member ? (
              <>
                {" "}
                (sign-in name <span className="mono">{member.loginName}</span>)
              </>
            ) : null}
            . {askOwner("invite or remove people")}
          </p>
          <p className="mt-2 text-sm text-fg-2" data-testid="member-tvs">
            TVs: {askOwner("pair a TV")}
          </p>
          <p className="mt-2 text-sm text-fg-2" data-testid="member-ha">
            Home Assistant: {askOwner("make a Home Assistant token")}
          </p>
        </Section>
      )}

      <Section id="settings-general" title="General">
        <div className="flex flex-col gap-6">
          <GeneralForm currency={settings.currency} defaultVendor={settings.default_vendor} />
          <Rows closed>
            <li className="settings-pad">
              <StudioSwitch />
            </li>
          </Rows>
        </div>
      </Section>

      <Section
        id="settings-printers"
        title="Printers"
        description="Connect your Bambu account so SPOOLROOM sees what's in each AMS slot and books the grams each print uses."
      >
        <PrinterSyncSection status={printerSync} now={now} viewer={bannerViewer(session.actor, ownerName)} />
      </Section>

      <Section
        id="settings-alerts"
        title="Alerts"
        description="When a staple runs out of sealed spools, a spare part runs low or printer sync has a problem, SPOOLROOM adds a badge on Shopping and can notify your phones and a Discord channel. It can also tell you when a print finishes or fails, when a staple goes on sale, and send a short summary once a week."
      >
        <AlertSettings
          push={{ configured: vapid.ok, publicKey: vapid.ok ? vapid.config.publicKey : null, message: vapid.ok ? null : vapid.message }}
          devices={devices}
          printPushOn={printPushOnFor(db, memberId)}
          weeklyPushOn={weeklyPushOnFor(db, memberId)}
          salePushOn={salePushOnFor(db, memberId)}
          weekly={{
            ...settings.weekly_summary,
            text: scheduleText(settings.weekly_summary),
            next: nextSlot(settings.weekly_summary, now).toLocaleString("en-US", { weekday: "long", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }),
          }}
          isOwner={isOwner}
          askOwner={askOwner("change Discord alerts and the alert switches")}
          discord={{ masked: discord.masked, lastTestAt: discord.lastTestAt, lastResult: discord.lastResult }}
          routes={settings.alert_routes}
        />
      </Section>

      <Section
        id="settings-drying"
        title="Drying"
        description="When an open spool counts as open too long without drying. Flagged spools show on their cards and under Needs drying in the drying log."
      >
        <DryingSettings
          value={settings.drying_open_days}
          types={listFilamentTypes(db)}
          canEdit={isOwner}
          readOnlyNote={askOwner("change these")}
        />
      </Section>

      <Section
        id="settings-labels"
        title="Labels"
        description="The sheet you print spool QR labels on, and a nudge for printers that feed a little off."
      >
        <LabelSettings templateId={labels.templateId} nudge={labels.nudgeMm} nextCell={labels.nextCell} />
      </Section>

      <Section
        id="settings-barcodes"
        title="Learned barcodes"
        description="Box barcodes SPOOLROOM remembers, so a known box adds a spool in one tap."
      >
        <p className="settings-note mb-2" data-testid="barcode-counts">
          {describeBarcodeCounts(barcodeCounts)}
        </p>
        <Rows closed>
          <Row href="/settings/barcodes" title={barcodeCounts.total > 0 ? "Review and fix barcodes" : "Open learned barcodes"} />
        </Rows>
      </Section>

      <Section
        id="settings-catalogs"
        title="Catalogs"
        description="Filament brands, lines and colors from open sources, kept on this server so a scan or a pick can fill in the details."
      >
        <CatalogSources statuses={catalogs} refreshing={catalogRefreshing} />
      </Section>

      <Section
        id="settings-label-photos"
        title="Label photos"
        description="Photograph a filament box or spool label, or import an order confirmation, and SPOOLROOM reads it with Claude, then lets you check every field before anything is saved. One switch and one monthly limit cover both."
      >
        <div className="settings-parts">
          <LabelPhotoSettings status={labelPhotos} canEdit={isOwner} readOnlyNote={askOwner("change label-photo settings")} />
          <TranslateSettings
            enabled={translateEnabled}
            translated={translations.translated}
            waiting={translations.waiting}
            canEdit={isOwner}
            readOnlyNote={askOwner("change translation settings")}
          />
        </div>
      </Section>

      <Section
        id="settings-data"
        title="Your data"
        description={
          isOwner
            ? "Download everything as a JSON backup."
            : "Backups are kept by the owner."
        }
      >
        {/* Plain <a>: these are file downloads from route handlers, not app pages. */}
        {isOwner ? (
          <Rows closed>
            <li>
              <div className="row">
                <a href="/api/backup" download className="row-main">
                  <span className="row-text">
                    <span className="row-title">Download backup (JSON)</span>
                  </span>
                  <Download className="row-chevron" aria-hidden="true" />
                </a>
              </div>
            </li>
          </Rows>
        ) : null}
        <p className="settings-note mt-3" data-testid="backup-note">
          {isOwner
            ? "Sign-in details are never included in a download. Keep server backups too: see the self-hosting guide."
            : `Backups and restores: ${askOwner("download or restore a backup")}`}
        </p>
      </Section>

      <Section
        id="settings-export"
        title="Export"
        description="Spreadsheets of your spools, orders, prints and weigh-ins. Opens in Excel, Numbers or Google Sheets. Money and grams are plain numbers. This is for looking at your data, not a backup."
      >
        {/* Plain <a>: file downloads from route handlers, not app pages. */}
        <ul className="rows rows-closed" data-testid="export-links">
          {(
            [
              ["spools", "Spools"],
              ["purchases", "Purchases"],
              ["prints", "Print history"],
              ["usage", "Usage events"],
            ] as const
          ).map(([kind, label]) => (
            <li key={kind}>
              <div className="row">
                <a href={`/api/export/${kind}`} download data-testid={`export-${kind}`} className="row-main">
                  <span className="row-text">
                    <span className="row-title">{label} (CSV)</span>
                  </span>
                  <Download className="row-chevron" aria-hidden="true" />
                </a>
              </div>
            </li>
          ))}
        </ul>
      </Section>

      {isOwner ? (
        <Section
          id="settings-sample"
          title="Sample data"
          description="A made-up household of spools, orders, printers and history, to try every screen before you add your own."
        >
          {sampleLoaded ? (
            <div className="flex flex-col gap-3" data-testid="sample-settings-loaded">
              <p className="text-sm text-fg-2">
                Sample data is loaded. Removing it deletes exactly those rows and nothing you added. If something you added uses a sample
                spool, product or place, SPOOLROOM tells you what and removes nothing.
              </p>
              <RemoveSampleForm />
            </div>
          ) : canLoadSample ? (
            <div className="flex flex-col items-start gap-3" data-testid="sample-settings-offer">
              <p className="text-sm text-fg-2">Available because nothing has been added yet. You can remove it again in one step.</p>
              <LoadSampleForm />
            </div>
          ) : (
            <p className="muted text-sm" data-testid="sample-settings-unavailable">
              Sample data can only be loaded into an empty SPOOLROOM, so it never mixes with your own spools.
            </p>
          )}
        </Section>
      ) : null}

      {isOwner ? (
        <Section id="settings-restore" title="Restore from backup">
          <RestoreForm />
        </Section>
      ) : null}

      <Section
        id="settings-passkeys"
        title="Passkeys"
        description="Sign in with Face ID, Touch ID or Windows Hello. Add one for each device you use."
      >
        <Passkeys initial={passkeys} hasPassword={hasPassword} />
      </Section>

      <Section
        id="settings-password"
        title="Password"
        description={hasPassword ? "Your fallback when a passkey isn't handy." : "You sign in with passkeys only. Add a password as a fallback."}
      >
        {recovered ? (
          <p className="settings-note mb-4 flex gap-2" data-testid="owner-recovered-notice">
            <ShieldAlert className="mt-0.5 size-4 shrink-0 text-hot" aria-hidden="true" />
            <span>
              Account recovered on {formatCatalogTime(recovered.usedAt.getTime())} with a link made on the server
              {recovered.passkeysRemoved > 0
                ? `; ${recovered.passkeysRemoved === 1 ? "1 passkey was" : `${recovered.passkeysRemoved} passkeys were`} removed`
                : ""}
              . Alert notifications were turned off on every device then: turn them on again in Settings › Alerts on each one you use. If that wasn&apos;t you, someone has access to the server: change this password and check who can sign in to it.
            </span>
          </p>
        ) : null}
        <PasswordForm hasPassword={hasPassword} loginName={member?.loginName ?? "spoolroom"} />
      </Section>

      <Section id="settings-later" title="Coming later">
        <ul className="muted list-disc space-y-1 pl-5 text-sm">
          {COMING_LATER.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </Section>
      </div>
    </div>
  );
}

function ExternalA({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={`link inline-flex items-center gap-1 ${className ?? ""}`}>
      {children}
      <ExternalLink className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

/** Settings > Catalogs: one row per source, the Update now form and the credit lines. */
function CatalogSources({ statuses, refreshing }: { statuses: readonly CatalogSourceStatus[]; refreshing: boolean }) {
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-fg-2" data-testid="catalog-state">
        {describeCatalogState(statuses)}
      </p>
      <ul className="rows rows-closed" aria-label="Catalog sources">
        {statuses.map((s) => {
          const version = shortCatalogVersion(s.version);
          return (
            <li key={s.source} className="flex flex-col gap-1 py-3" data-testid={`catalog-source-${s.source}`}>
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <ExternalA href={s.url} className="text-sm font-medium">
                  {s.label}
                </ExternalA>
                <span className="text-xs text-fg-muted">License: {s.license}</span>
              </div>
              <p className="settings-note">{describeCatalogCounts(s.itemCount, s.gtinCount)}</p>
              <p className="muted text-xs leading-relaxed">
                Updated {formatCatalogTime(s.importedAt)} · Checked {formatCatalogTime(s.checkedAt)}
                {version ? (
                  <>
                    {" · Version "}
                    <span className="mono">{version}</span>
                  </>
                ) : null}
              </p>
              {refreshing && (!s.lastError || s.lastError === AUTO_REFRESH_MARKER) ? (
                <p className="muted text-xs">Updating now…</p>
              ) : s.lastError ? (
                <p role="alert" className="notice-error mt-1 text-xs">
                  Last update failed: {s.lastError}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>

      <CatalogRefreshForm refreshing={refreshing} />

      <section aria-labelledby="catalog-credits">
        <h3 id="catalog-credits" className="settings-sub">
          Credits
        </h3>
        <ul className="mt-2 flex flex-col gap-2 text-sm leading-relaxed text-fg-2">
          <li>
            Filament data from the <ExternalA href="https://openfilamentdatabase.org">Open Filament Database</ExternalA>.
            Copyright © 2025 SimplyPrint ApS and the Open Filament Database contributors, MIT license. Missing or wrong
            filament? Add it there.
          </li>
          <li>
            Community filament data from <ExternalA href="https://github.com/Donkie/SpoolmanDB">SpoolmanDB</ExternalA>,
            Copyright (c) 2024 Donkie, MIT license. Its colors may be sampled from product photos.
          </li>
          <li>
            Bambu Lab lines, color names, color codes and store hexes from the{" "}
            <ExternalA href="https://github.com/bambulab/BambuStudio">BambuStudio</ExternalA> filament color table
            (AGPL-3.0). Only these facts are used; the file is downloaded by this server and not redistributed. The store
            hex is not the AMS reading.
          </li>
        </ul>
        <details className="group mt-3">
          <summary className="link inline-flex min-h-11 cursor-pointer items-center text-sm lg:min-h-6">
            License notices
          </summary>
          <div className="mt-2 flex flex-col gap-2 text-xs leading-relaxed text-fg-muted">
            {statuses.map((s) => (
              <p key={s.source}>
                <span className="font-medium text-fg-2">{s.label}</span> ({s.license}): {s.attribution}
              </p>
            ))}
            <p>The full license texts are in THIRD_PARTY_NOTICES.md in the SPOOLROOM source.</p>
          </div>
        </details>
      </section>
    </div>
  );
}

type IndexEntry = { id: string; name: string; state?: string; hot?: boolean };

function Section({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <PageSection id={id} title={title} description={description} className="settings-section">
      {children}
    </PageSection>
  );
}
