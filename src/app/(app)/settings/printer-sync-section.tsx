import { Printer } from "lucide-react";
import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { Pill } from "@/components/ui/status-pill";
import { formatDay, phaseLabel, phaseTone, RECONNECT_HREF, syncBanners, type BannerViewer } from "@/components/printer-sync/printer-sync-logic";
import { SyncBanners } from "@/components/printer-sync/sync-banners";
import { askOwnerText } from "@/lib/auth/actor";
import type { PrinterSyncStatus } from "@/lib/printer-sync/status";

/**
 * Settings > Printers summary on the main Settings page; everything else is on /settings/printers.
 * The Bambu account connection is owner-only: a household member sees the status and "Ask <owner>
 * to connect ..." (`viewer`), and the link opens the read-only status and sync log.
 */
export function PrinterSyncSection({ status, now, viewer }: { status: PrinterSyncStatus; now: number; viewer: BannerViewer }) {
  const a = status.account;
  const owner = viewer.kind === "owner";
  return (
    <div className="flex flex-col gap-3" data-testid="settings-printer-sync">
      <SyncBanners banners={syncBanners(status, now, viewer)} reconnectHref={owner ? RECONNECT_HREF : undefined} />
      <p className="flex flex-wrap items-center gap-2 text-sm text-fg-2">
        <Pill tone={phaseTone(status.phase)}>
          <span className="pill-dot" aria-hidden="true" />
          {phaseLabel(status.phase)}
        </Pill>
        {a ? (
          <span>
            {a.email} · {status.printers.length === 1 ? "1 printer" : `${status.printers.length} printers`} · sign-in valid until{" "}
            {formatDay(a.expiresAt)}
          </span>
        ) : (
          <span>
            No Bambu account connected.
            {viewer.kind === "member" ? ` ${askOwnerText(viewer.ownerName, "connect it")}` : null}
          </span>
        )}
      </p>
      {a ? (
        <p className="muted text-sm">
          Status requests are {status.statusRequestsEnabled ? "on" : "off (SPOOLROOM only listens)"}.
        </p>
      ) : null}
      <Link href="/settings/printers" className={`${buttonVariants({ variant: "secondary" })} self-start`}>
        <Printer className="size-4" aria-hidden="true" />
        {a || !owner ? "Printer sync and sync log" : "Connect your Bambu account"}
      </Link>
    </div>
  );
}
