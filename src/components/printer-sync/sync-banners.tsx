import { CircleAlert, Clock, ShieldAlert } from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import type { SyncBanner } from "./printer-sync-logic";

const TONE_CLASS: Record<SyncBanner["tone"], string> = {
  danger: "border-danger/40 bg-danger/10",
  warning: "border-warning/40 bg-warning/10",
  info: "border-line bg-sunken",
};

const ICON = { reconnect: CircleAlert, expiring: Clock, blocked: ShieldAlert, secrets_key: CircleAlert } as const;

/**
 * The printer sync banners (reconnect, 7-day expiry, Bambu Cloud block, missing secrets key).
 * `reconnectHref` points at the connect form (Settings > Printers); omit it to show no link.
 */
export function SyncBanners({ banners, reconnectHref, className }: { banners: readonly SyncBanner[]; reconnectHref?: string; className?: string }) {
  if (banners.length === 0) return null;
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      {banners.map((b) => {
        const Icon = ICON[b.key];
        return (
          <div
            key={b.key}
            role={b.tone === "danger" ? "alert" : "status"}
            className={cn("flex gap-3 rounded-[var(--radius-control)] border px-3 py-3", TONE_CLASS[b.tone])}
            data-banner={b.key}
          >
            <Icon className={cn("mt-0.5 size-4 shrink-0", b.tone === "danger" ? "text-danger" : "text-warning")} aria-hidden="true" />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <p className="text-sm font-semibold text-fg">{b.title}</p>
              <p className="text-sm leading-relaxed text-fg-2">{b.body}</p>
              {b.reconnect && reconnectHref ? (
                <Link href={reconnectHref} className="link inline-flex min-h-11 items-center text-sm font-medium lg:min-h-0">
                  Reconnect
                </Link>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}
