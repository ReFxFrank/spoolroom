import type { UsageEvent, UsageEventKind } from "@/db/schema/inventory";
import { Row } from "@/components/ui/rows";
import { attributionName, type AttributionNames } from "@/lib/auth/household";
import { formatGrams } from "@/lib/format";
import { MARKED_EMPTY_NOTE } from "@/lib/inventory/spools";
import { formatDelta } from "../_lib/weigh-preview";
import { ShowAll } from "./show-all";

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
  if (events.length === 0) return <p className="caption">No changes recorded yet.</p>;
  return (
    <ShowAll
      ordered
      rows={events.map((e) => {
        const delta = e.kind === "initial" ? "" : formatDelta(e.gramsDelta, formatGrams);
        const left = e.remainingG !== null ? formatGrams(e.remainingG) : "—";
        const emptied = e.kind === "manual" && e.note === MARKED_EMPTY_NOTE;
        return (
          <Row
            key={e.id}
            title={emptied ? MARKED_EMPTY_NOTE : e.printTaskId ? "Print (estimate)" : KIND_LABEL[e.kind]}
            sub={
              <>
                <time dateTime={e.occurredAt.toISOString()}>{dateTime.format(e.occurredAt)}</time>
                {e.byPrinter ? (
                  <span data-testid="usage-source"> · from the printer</span>
                ) : names?.show ? (
                  <span data-testid="usage-by"> · by {attributionName(names, e.createdByMemberId)}</span>
                ) : null}
                {e.kind === "weigh_in" && e.grossG !== null ? <span className="block">Scale read {formatGrams(e.grossG)}</span> : null}
                {e.kind === "ams_sync" && e.amsPercent !== null ? <span className="block">AMS reported {e.amsPercent}%</span> : null}
                {e.note && !emptied ? <span className="block whitespace-pre-line">{e.note}</span> : null}
              </>
            }
            value={delta || left}
            valueSub={delta ? `${left} left` : null}
          />
        );
      })}
    />
  );
}
