/**
 * Drying sessions as lists (server-safe): a running session and the history.
 * Every spool shows its swatch with name and hex (the swatch rule), linked to its page.
 */
import Link from "next/link";
import { spoolSwatchHex } from "@/components/pictures/specs";
import { Swatch } from "@/components/swatch";
import { attributionName, type AttributionNames } from "@/lib/auth/household";
import { formatDate, formatReady, formatTime } from "@/lib/format";
import { formatDuration, formatPlanned } from "@/lib/drying/logic";
import type { DryingSessionView, DryingSpoolRef } from "@/lib/drying/service";
import { cn } from "@/lib/utils";
import { DryingBar, DryingProgress } from "./drying-progress";
import { SessionControls } from "./session-controls";

function SpoolChips({ spools, exceptId }: { spools: readonly DryingSpoolRef[]; exceptId?: number }) {
  const shown = exceptId === undefined ? spools : spools.filter((s) => s.id !== exceptId);
  if (shown.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1.5" aria-label="Spools">
      {shown.map((s) => (
        <li key={s.id} className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
          <Link href={`/inventory/${s.code}`} className="link mono shrink-0 text-sm">
            {s.code}
          </Link>
          <Swatch name={s.colorName} hex={spoolSwatchHex(s)} size="sm" layout="inline" wrap />
          <span className="caption hidden truncate sm:inline">
            {s.brandName} {s.line ?? s.material}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** "65 °C · Sunlu S4 · by Alex": the details line. */
function detailsText(session: DryingSessionView, names: AttributionNames, lead: readonly string[] = []): string {
  return [
    ...lead,
    session.temperatureC !== null ? `${session.temperatureC} °C` : null,
    session.method,
    names.show ? `by ${attributionName(names, session.startedByMemberId)}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** One running session: progress, details, spools, Done / Cancel. */
export function RunningSessionCard({
  session,
  names,
  now,
  exceptSpoolId,
  className,
}: {
  session: DryingSessionView;
  names: AttributionNames;
  now: number;
  /** On a spool page: that spool isn't listed again ("With S-0002"). */
  exceptSpoolId?: number;
  className?: string;
}) {
  const label = session.spools.length === 1 ? session.spools[0].code : `${session.spools.length} spools`;
  const others = exceptSpoolId === undefined ? session.spools : session.spools.filter((s) => s.id !== exceptSpoolId);
  const readyAt = session.plannedMinutes !== null ? session.startedAt + session.plannedMinutes * 60_000 : null;
  const details = detailsText(session, names);
  return (
    <div className={cn("flex flex-col gap-4", className)} data-testid="running-session">
      <div className="flex flex-col gap-2.5">
        <p className="headline">
          <DryingProgress startedAt={session.startedAt} plannedMinutes={session.plannedMinutes} serverNow={now} />
        </p>
        <DryingBar startedAt={session.startedAt} plannedMinutes={session.plannedMinutes} serverNow={now} />
        <p className="caption break-words">
          {details ? <span className="block">{details}</span> : null}
          Started {formatReady(session.startedAt, now)}
          {readyAt !== null && readyAt > now ? ` · ready ${formatReady(readyAt, now)}` : ""}
        </p>
      </div>
      {session.note ? <p className="text-sm whitespace-pre-line break-words text-fg-2">{session.note}</p> : null}
      {others.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          {exceptSpoolId !== undefined ? <p className="caption">With</p> : null}
          <SpoolChips spools={others} />
        </div>
      ) : null}
      <SessionControls sessionKey={session.key} label={label} />
    </div>
  );
}

/** History, newest first: each finished session with spools, temperature, duration, method and who. */
export function DryingHistory({
  sessions,
  names,
  exceptSpoolId,
  emptyText = "No drying logged yet.",
}: {
  sessions: readonly DryingSessionView[];
  names: AttributionNames;
  exceptSpoolId?: number;
  /** Shown when there is no history; null shows nothing. */
  emptyText?: string | null;
}) {
  if (sessions.length === 0) return emptyText ? <p className="muted text-sm">{emptyText}</p> : null;
  return (
    <ul className="rows" data-testid="drying-history">
      {sessions.map((s) => {
        const end = s.endedAt ?? s.startedAt;
        const day = formatDate(end);
        const from = formatDate(s.startedAt) === day ? formatTime(s.startedAt) : `${formatDate(s.startedAt)}, ${formatTime(s.startedAt)}`;
        const details = detailsText(s, names, s.quick ? [] : s.plannedMinutes !== null ? [`Planned ${formatPlanned(s.plannedMinutes)}`] : []);
        return (
          <li key={s.id} className="flex flex-col gap-2 py-3" data-testid="drying-history-item">
            <div>
              <p className="row-title">{s.quick ? "Marked dried" : `Dried ${formatDuration(end - s.startedAt)}`}</p>
              <p className="row-sub">{s.quick ? `${day}, ${formatTime(end)}` : from === formatTime(s.startedAt) ? `${day}, ${from} to ${formatTime(end)}` : `${from} to ${day}, ${formatTime(end)}`}</p>
              {details ? <p className="row-sub">{details}</p> : null}
              {s.note ? <p className="row-sub whitespace-pre-line">{s.note}</p> : null}
            </div>
            {exceptSpoolId !== undefined && s.spools.some((x) => x.id !== exceptSpoolId) ? <p className="caption">With</p> : null}
            <SpoolChips spools={s.spools} exceptId={exceptSpoolId} />
          </li>
        );
      })}
    </ul>
  );
}
