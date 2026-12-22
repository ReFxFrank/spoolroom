import { CircleAlert, Clock, ShieldAlert } from "lucide-react";
import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { SyncBanner } from "./printer-sync-logic";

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
            className="printers-banner"
            data-tone={b.tone}
            data-banner={b.key}
          >
            <Icon className={b.tone === "danger" ? "text-hot" : undefined} aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="row-title">{b.title}</p>
              <p className="row-sub max-w-2xl">{b.body}</p>
              {b.reconnect && reconnectHref ? (
                <Link href={reconnectHref} className={buttonVariants({ size: "sm", className: "mt-3" })}>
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
