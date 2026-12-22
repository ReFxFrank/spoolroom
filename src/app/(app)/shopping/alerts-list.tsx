"use client";

import { X } from "lucide-react";
import Link from "next/link";
import { useEffect, useTransition } from "react";
import { requestBadgeRefresh } from "@/components/shell/alert-badge-store";
import { Rows } from "@/components/ui/rows";
import { Section } from "@/components/ui/section";
import { useToast } from "@/components/ui/toast";
import { deliveryLabel, type AlertView } from "@/lib/alerts/logic";
import { dismissAlertAction, markAlertsReadAction } from "./actions";

function when(ms: number): string {
  return new Date(ms).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** Where sending it went wrong, else nothing: that it arrived is no news. */
function sendingTrouble(a: AlertView): string | null {
  const failed = ([["Push", a.push], ["Discord", a.discord]] as const).filter(([, d]) => d.status === "failed");
  return failed.length ? failed.map(([channel, d]) => `${channel}: ${deliveryLabel(d)}`).join(" · ") : null;
}

/** Open alerts, the ones not seen yet first; seeing them clears the badge. Nothing when there are none. */
export function AlertsList({ alerts }: { alerts: readonly AlertView[] }) {
  const { toast } = useToast();
  const [pending, startTransition] = useTransition();
  const unread = alerts.some((a) => !a.read);

  useEffect(() => {
    if (!unread) return;
    void markAlertsReadAction().then(() => requestBadgeRefresh());
  }, [unread]);

  if (alerts.length === 0) return null;
  return (
    <Section title="Alerts" className="shopping-alerts" data-testid="alerts-list">
      <Rows>
        {[...alerts]
          .sort((a, b) => Number(a.read) - Number(b.read))
          .map((a) => {
            const trouble = sendingTrouble(a);
            return (
              <li key={a.id} className="shopping-alert" data-testid={`alert-${a.id}`}>
                <div className="row-text">
                  <p className="row-title">
                    {!a.read ? <span className="shopping-new" aria-hidden="true" /> : null}
                    {a.href !== "/shopping" ? (
                      <Link href={a.href} className="link">
                        {a.title}
                      </Link>
                    ) : (
                      a.title
                    )}
                    {!a.read ? <span className="sr-only"> (new)</span> : null}
                  </p>
                  {a.body ? (
                    <p className="row-sub" data-hot={a.severity === "error" || undefined}>
                      {a.body}
                    </p>
                  ) : null}
                  <p className="caption muted mt-0.5">
                    <time dateTime={new Date(a.openedAt).toISOString()} suppressHydrationWarning>
                      {when(a.openedAt)}
                    </time>
                  </p>
                  {trouble ? (
                    <p className="row-sub" data-hot>
                      {trouble}
                    </p>
                  ) : null}
                </div>
                <button
                  type="button"
                  className="shopping-x"
                  aria-label={`Dismiss: ${a.title}`}
                  disabled={pending}
                  onClick={() =>
                    startTransition(async () => {
                      const r = await dismissAlertAction({ id: a.id });
                      if (!r.ok) toast(r.message ?? "Couldn't dismiss it", { tone: "error" });
                      requestBadgeRefresh();
                    })
                  }
                >
                  <X className="size-4" aria-hidden="true" />
                </button>
              </li>
            );
          })}
      </Rows>
    </Section>
  );
}
