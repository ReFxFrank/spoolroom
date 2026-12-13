import type { UsageEvent, UsageEventKind } from "@/db/schema/inventory";
import { attributionName, type AttributionNames } from "@/lib/auth/household";
import { formatGrams } from "@/lib/format";
import { MARKED_EMPTY_NOTE } from "@/lib/inventory/spools";
import { formatDelta } from "../_lib/weigh-preview";

const KIND_LABEL: Record<UsageEventKind, string> = {
  initial: "Added",
  weigh_in: "Weigh-in",
  manual: "Set by hand",
  ams_sync: "AMS sync",
};

const dateTime = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

/**
 * Every change in remaining weight, newest first (the service already orders them). Events printer
 * sync wrote on its own (by_printer: a print booked from Bambu Cloud, a spool the printer reported
 * back, the AMS reading taken at the RFID link or followed) say "from the printer". With `names`
 * (once the household has members) every other change says who made it, "Use AMS value" included
 * (a person chose it; null = the owner).
 */
export function UsageHistory({ events, names }: { events: readonly UsageEvent[]; names?: AttributionNames }) {
  if (events.length === 0) return <p className="muted text-sm">No changes recorded yet.</p>;
  return (
    <ol className="flex flex-col">
      {events.map((e) => {
        const delta = e.kind === "initial" ? "" : formatDelta(e.gramsDelta, formatGrams);
        return (
          <li key={e.id} className="flex items-start justify-between gap-3 border-b border-line py-2.5 first:pt-0 last:border-b-0 last:pb-0">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm font-medium text-fg">
                {e.kind === "manual" && e.note === MARKED_EMPTY_NOTE ? MARKED_EMPTY_NOTE : e.printTaskId ? "Print (estimate)" : KIND_LABEL[e.kind]}
              </span>
              <span className="text-xs text-fg-muted">
                <time dateTime={e.occurredAt.toISOString()}>{dateTime.format(e.occurredAt)}</time>
                {e.byPrinter ? (
                  <span data-testid="usage-source"> · from the printer</span>
                ) : names?.show ? (
                  <span data-testid="usage-by"> · by {attributionName(names, e.createdByMemberId)}</span>
                ) : null}
              </span>
              {e.kind === "weigh_in" && e.grossG !== null ? (
                <span className="text-xs text-fg-muted tabular">Scale read {formatGrams(e.grossG)}</span>
              ) : null}
              {e.kind === "ams_sync" && e.amsPercent !== null ? (
                <span className="text-xs text-fg-muted tabular">AMS reported {e.amsPercent}%</span>
              ) : null}
              {e.note && !(e.kind === "manual" && e.note === MARKED_EMPTY_NOTE) ? (
                <span className="text-sm break-words whitespace-pre-line text-fg-2">{e.note}</span>
              ) : null}
            </div>
            <div className="flex shrink-0 flex-col items-end gap-0.5 text-right">
              <span className="text-sm font-medium text-fg tabular">
                {e.remainingG !== null ? formatGrams(e.remainingG) : "—"}
              </span>
              {delta ? <span className="text-xs text-fg-muted tabular">{delta}</span> : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
