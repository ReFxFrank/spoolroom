import { ChevronRight } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense, type ReactNode } from "react";
import { getDb } from "@/db/client";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { KeyValueList, type KeyValueItem } from "@/components/ui/key-value";
import { PageHeader } from "@/components/ui/page-header";
import { Pill } from "@/components/ui/status-pill";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { LiveRefresh } from "@/components/printer-sync/live-refresh";
import {
  bannerViewer,
  formatAgo,
  formatClock,
  formatDay,
  isoTime,
  phaseLabel,
  phaseTone,
  RECONNECT_HREF,
  syncBanners,
} from "@/components/printer-sync/printer-sync-logic";
import { RefreshFromPrinterButton } from "@/components/printer-sync/refresh-from-printer-button";
import { SyncBanners } from "@/components/printer-sync/sync-banners";
import { askOwnerText, isOwnerActor } from "@/lib/auth/actor";
import { requireSession } from "@/lib/auth/session";
import { getOwnerDisplayName } from "@/lib/inventory/settings";
import { secretsKeyMessage, secretsKeyProblem } from "@/lib/printer-sync/crypto";
import { getPrinterSyncStatus, getSyncLog, type PrinterSyncPrinterStatus, type PrinterSyncStatus, type SyncLogEntry } from "@/lib/printer-sync/status";
import { syncClock } from "@/lib/printer-sync/view";
import { ConnectPanel } from "./connect-panel";
import { StatusRequestSwitch } from "./status-request-switch";
import { LOG_KIND_LABEL } from "./sync-log-labels";

export const metadata: Metadata = { title: "Printers · Settings" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default function PrinterSettingsPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <>
      <PageHeader
        title="Printers"
        description="Bambu account, status requests and the sync log."
        actions={<LiveRefresh scope="log" />}
      />
      <Suspense fallback={<PageSkeleton />}>
        <PrinterSettingsData searchParams={searchParams} />
      </Suspense>
    </>
  );
}

const RECONNECT_PHASES = new Set(["token_rejected", "token_expired", "token_unreadable"]);

async function PrinterSettingsData({ searchParams }: { searchParams: SearchParams }) {
  const session = await requireSession();
  await connection();
  // ?reconnect=1 (the banners' "Reconnect" link) opens the email-code form at once.
  const wantsReconnect = (await searchParams).reconnect === "1";
  const db = getDb();
  const now = syncClock();
  // The Bambu account connection (connect, reconnect, disconnect, refresh printers, the status
  // request switch) is owner-only; members see the status, the sync log and "Ask <owner> to ...".
  // The actions check requireOwner() as well.
  const isOwner = isOwnerActor(session.actor);
  const ownerName = getOwnerDisplayName(db);
  const askOwner = (what: string) => askOwnerText(ownerName, what);
  const status = getPrinterSyncStatus(db, { now });
  const banners = syncBanners(status, now, bannerViewer(session.actor, ownerName));
  const keyProblem = secretsKeyProblem(process.env);
  const account = status.account;
  const needsReconnect = Boolean(account && (account.rejected || account.expired || RECONNECT_PHASES.has(status.phase)));
  const accountLog = getSyncLog(db, { serial: null, limit: 60 });

  return (
    <div className="flex max-w-3xl flex-col gap-4 lg:gap-5">
      <SyncBanners banners={banners} reconnectHref={isOwner ? RECONNECT_HREF : undefined} />

      <Section
        id="printers-account"
        title="Bambu account"
        description="SPOOLROOM reads what your Bambu printers report through Bambu Cloud: which spool is in each AMS slot and how much each print used."
        aside={<PhaseChip status={status} />}
      >
        {status.message && status.phase !== "connected" ? (
          <p className="muted mb-4 text-sm leading-relaxed" data-testid="sync-phase-message">
            {status.message}
          </p>
        ) : null}
        {isOwner ? (
          <ConnectPanel
            key={wantsReconnect ? "reconnect" : "panel"}
            startReconnecting={wantsReconnect}
            account={
              account
                ? {
                    email: account.email,
                    obtainedAt: account.obtainedAt,
                    expiresAt: account.expiresAt,
                    daysLeft: account.daysLeft,
                    expired: account.expired,
                    rejected: account.rejected,
                    expiringSoon: account.expiringSoon,
                  }
                : null
            }
            needsReconnect={needsReconnect}
            keyMessage={keyProblem ? secretsKeyMessage(keyProblem) : null}
            printerCount={status.printers.length}
          />
        ) : (
          <MemberAccountSummary
            account={account}
            printerCount={status.printers.length}
            note={
              !account
                ? askOwner("connect the Bambu account")
                : needsReconnect
                  ? askOwner("reconnect the Bambu account")
                  : askOwner("reconnect, disconnect or refresh the printer list")
            }
          />
        )}
      </Section>

      <Section id="printers-status-requests" title="Status requests">
        {isOwner ? (
          <StatusRequestSwitch
            enabled={status.statusRequestsEnabled}
            paused={status.statusRequestPause ? { untilText: formatClock(status.statusRequestPause.until, now), reason: status.statusRequestPause.reason } : null}
          />
        ) : (
          <p className="text-sm leading-relaxed text-fg-2" data-testid="status-requests-readonly">
            {status.statusRequestsEnabled
              ? "On: SPOOLROOM asks each printer for its full status after it connects and when someone taps “Refresh from printer”."
              : "Off: SPOOLROOM only listens to what the printers report."}{" "}
            {askOwner("change this")}
          </p>
        )}
      </Section>

      <Section
        id="printers-sync-log"
        title="Sync log"
        description="What SPOOLROOM hears from Bambu Cloud and each printer. Times only: no sign-in details or RFID ids are kept."
      >
        <ConnectionFacts status={status} now={now} />
        {status.printers.length > 0 ? (
          <div className="mt-5 flex flex-col gap-5">
            {status.printers.map((p) => (
              <PrinterDiagnostics
                key={p.serial}
                printer={p}
                now={now}
                statusRequestsEnabled={status.statusRequestsEnabled}
                log={getSyncLog(db, { serial: p.serial, limit: 60 })}
              />
            ))}
          </div>
        ) : (
          <p className="muted mt-4 text-sm">No printers yet. They appear here once your Bambu account is connected.</p>
        )}
        <LogDetails title="Account and connection history" entries={accountLog} now={now} />
      </Section>

      <Link href="/printers" className="link inline-flex min-h-11 items-center gap-0.5 self-start text-sm lg:min-h-0">
        Open the Printers screen (AMS slots)
        <ChevronRight className="size-4" aria-hidden="true" />
      </Link>
    </div>
  );
}

/** Settings > Printers > Bambu account for a household member: the facts, no controls. */
function MemberAccountSummary({
  account,
  printerCount,
  note,
}: {
  account: PrinterSyncStatus["account"];
  printerCount: number;
  note: string;
}) {
  return (
    <div className="flex flex-col gap-3" id="connect" data-testid="bambu-account-readonly">
      {account ? (
        <KeyValueList
          columns={2}
          items={[
            { label: "Bambu account", value: account.email },
            { label: "Printers", value: printerCount === 1 ? "1 printer" : `${printerCount} printers` },
            { label: "Sign-in valid until", value: formatDay(account.expiresAt) },
          ]}
        />
      ) : (
        <p className="text-sm text-fg-2">No Bambu account connected.</p>
      )}
      <p className="muted text-sm" data-testid="printer-sync-ask-owner">
        {note}
      </p>
    </div>
  );
}

function PhaseChip({ status }: { status: PrinterSyncStatus }) {
  return (
    <Pill tone={phaseTone(status.phase)} className="shrink-0">
      <span className="pill-dot" aria-hidden="true" />
      <span data-testid="sync-phase">{phaseLabel(status.phase)}</span>
    </Pill>
  );
}

function When({ at, now, empty = "Never" }: { at: number | null; now: number; empty?: string }) {
  if (at === null) return <span className="text-fg-muted">{empty}</span>;
  return (
    <time dateTime={isoTime(at)} title={new Date(at).toISOString()}>
      {formatClock(at, now)} <span className="text-fg-muted">({formatAgo(at, now)})</span>
    </time>
  );
}

function ConnectionFacts({ status, now }: { status: PrinterSyncStatus; now: number }) {
  const c = status.connection;
  const cd = status.cloud.cooldown;
  const items: KeyValueItem[] = [
    {
      label: "Bambu Cloud connection",
      value: c.connected ? (
        <>
          Connected since <When at={c.since} now={now} />
        </>
      ) : status.disabledByEnv ? (
        "Off on this server"
      ) : (
        "Not connected"
      ),
    },
    { label: "Last connect attempt", value: <When at={c.lastConnectAttemptAt} now={now} /> },
    ...(c.nextRetryAt && !c.connected ? [{ label: "Next attempt", value: <When at={c.nextRetryAt} now={now} /> }] : []),
    ...(c.lastDisconnectAt ? [{ label: "Last disconnect", value: <When at={c.lastDisconnectAt} now={now} /> }] : []),
    ...(c.lastError ? [{ label: "Last error", value: c.lastError, wide: true }] : []),
    { label: "Bambu Cloud calls", value: `${status.cloud.callsLastHour} in the last hour (limit ${status.cloud.hourlyCap})` },
    ...(cd && cd.until > now ? [{ label: "Paused until", value: <When at={cd.until} now={now} />, wide: false }] : []),
  ];
  return <KeyValueList items={items} columns={2} />;
}

function onlineTone(online: boolean | null): "green" | "zinc" | "muted" {
  return online === true ? "green" : online === false ? "zinc" : "muted";
}

function PrinterDiagnostics({
  printer: p,
  now,
  statusRequestsEnabled,
  log,
}: {
  printer: PrinterSyncPrinterStatus;
  now: number;
  statusRequestsEnabled: boolean;
  log: SyncLogEntry[];
}) {
  const nextRequest = p.nextStatusRequestAt && p.nextStatusRequestAt > now ? p.nextStatusRequestAt : null;
  const items: KeyValueItem[] = [
    {
      label: "Last full status",
      value: p.lastFullAt ? (
        <When at={p.lastFullAt} now={now} />
      ) : p.lastFullLoggedAt ? (
        <>
          <When at={p.lastFullLoggedAt} now={now} /> <span className="text-fg-muted">· before the last restart</span>
        </>
      ) : (
        <span className="text-fg-muted">None yet</span>
      ),
    },
    { label: "Last update (delta)", value: <When at={p.lastDeltaAt} now={now} /> },
    { label: "Last message", value: <When at={p.lastMessageAt} now={now} /> },
    {
      label: "Messages since the server started",
      value: (
        <span className="tabular">
          {p.counts.full} full · {p.counts.delta} delta · {p.counts.event} events · {p.counts.other} other
          {p.counts.invalid ? ` · ${p.counts.invalid} unreadable` : ""}
        </span>
      ),
    },
    { label: "Last status request", value: <When at={p.lastStatusRequestAt} now={now} /> },
    ...(nextRequest ? [{ label: "Next request allowed", value: <When at={nextRequest} now={now} /> }] : []),
  ];

  return (
    <section className="surface-raised flex flex-col gap-3 p-3" aria-labelledby={`diag-${p.serial}`} data-testid={`sync-printer-${p.serial}`}>
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 id={`diag-${p.serial}`} className="text-sm font-semibold text-fg">
            {p.name}
          </h3>
          <p className="muted text-xs">
            {p.productName ?? "Bambu printer"} · <span className="mono">{p.serial}</span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Pill tone={onlineTone(p.online)}>
            <span className="pill-dot" aria-hidden="true" />
            {p.online === true ? "Online" : p.online === false ? "Offline" : "Online state unknown"}
          </Pill>
          <Pill tone={p.hasFullFrame ? "green" : "muted"}>{p.hasFullFrame ? "Full picture" : "Waiting for full status"}</Pill>
        </div>
      </header>
      <KeyValueList items={items} columns={2} />
      <div>
        <h4 className="label">Last tray changes</h4>
        {p.trayEvents.length === 0 ? (
          <p className="muted text-sm">None recorded yet.</p>
        ) : (
          <ul className="mt-1 flex flex-col gap-1 text-sm">
            {p.trayEvents.map((e, i) => (
              <li key={`${e.at}-${i}`} className="flex flex-wrap gap-x-2">
                <span className="tabular text-fg-muted">{formatClock(e.at, now)}</span>
                <span className="min-w-0 break-words text-fg-2">{e.detail ?? "Tray changed"}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex flex-col gap-1.5">
        <RefreshFromPrinterButton serial={p.serial} printerName={p.name} enabled={statusRequestsEnabled} className="self-start" />
        {!statusRequestsEnabled ? (
          <p className="muted text-xs">Turn on &ldquo;Ask printers for a full status&rdquo; above to use this.</p>
        ) : null}
      </div>
      <LogDetails title={`Full log for ${p.name}`} entries={log} now={now} />
    </section>
  );
}

function LogDetails({ title, entries, now }: { title: string; entries: SyncLogEntry[]; now: number }) {
  return (
    <details className="group mt-2">
      <summary className="link inline-flex min-h-11 cursor-pointer items-center text-sm lg:min-h-0">
        {title} ({entries.length === 60 ? "latest 60" : entries.length})
      </summary>
      {entries.length === 0 ? (
        <p className="muted mt-2 text-sm">Nothing yet.</p>
      ) : (
        <ol className="mt-2 flex flex-col divide-y divide-line text-sm">
          {entries.map((e) => (
            <li key={e.id} className="flex flex-col gap-0.5 py-2 sm:flex-row sm:gap-3">
              <time dateTime={isoTime(e.at)} className="shrink-0 text-xs text-fg-muted tabular sm:w-36 sm:text-sm">
                {formatClock(e.at, now)}
              </time>
              <span className="shrink-0 font-medium text-fg sm:w-32">{LOG_KIND_LABEL[e.kind] ?? e.kind}</span>
              <span className="min-w-0 break-words text-fg-2">{e.detail ?? ""}</span>
            </li>
          ))}
        </ol>
      )}
    </details>
  );
}

function Section({
  id,
  title,
  description,
  aside,
  children,
}: {
  id: string;
  title: string;
  description?: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card aria-labelledby={id}>
      <CardHeader className="mb-0 items-start">
        <CardTitle id={id}>{title}</CardTitle>
        {aside}
      </CardHeader>
      {description ? <p className="muted mt-1 text-sm leading-relaxed">{description}</p> : null}
      <div className="mt-4">{children}</div>
    </Card>
  );
}
