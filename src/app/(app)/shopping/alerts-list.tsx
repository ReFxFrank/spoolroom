"use client";

import { CircleAlert, Info, TriangleAlert, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useTransition } from "react";
import { Card, CardTitle } from "@/components/ui/card";
import { useToast } from "@/components/ui/toast";
import { requestBadgeRefresh } from "@/components/shell/alert-badge-store";
import { deliveryLabel, type AlertView } from "@/lib/alerts/logic";
import { cn } from "@/lib/utils";
import { dismissAlertAction, markAlertsReadAction } from "./actions";

const ICON = { info: Info, warning: TriangleAlert, error: CircleAlert } as const;
const TONE = { info: "text-fg-muted", warning: "text-warning", error: "text-danger" } as const;

function when(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** Open alerts at the top of the Shopping screen; seeing them clears the badge. Quiet when empty. */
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
    <Card aria-labelledby="shopping-alerts" data-testid="alerts-list">
      <CardTitle id="shopping-alerts">Alerts</CardTitle>
      <ul className="mt-2 flex flex-col divide-y divide-line">
        {alerts.map((a) => {
          const Icon = ICON[a.severity];
          return (
            <li key={a.id} className="flex items-start gap-3 py-3" data-testid={`alert-${a.id}`}>
              <Icon className={cn("mt-0.5 size-[1.125rem] shrink-0", TONE[a.severity])} aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-fg">
                  {a.href !== "/shopping" ? (
                    <Link href={a.href} className="link">
                      {a.title}
                    </Link>
                  ) : (
                    a.title
                  )}
                  {!a.read ? <span className="sr-only"> (new)</span> : null}
                </p>
                {a.body ? <p className="muted mt-0.5 text-sm leading-relaxed">{a.body}</p> : null}
                <p className="muted mt-1 text-xs">
                  {when(a.openedAt)} · Push: {deliveryLabel(a.push)} · Discord: {deliveryLabel(a.discord)}
                </p>
              </div>
              <button
                type="button"
                className="-mr-2 grid size-11 shrink-0 place-items-center rounded-md text-fg-muted hover:bg-hover hover:text-fg"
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
      </ul>
    </Card>
  );
}
