/**
 * Drying sessions as lists (server-safe): a running session card and the history grouped by day.
 * Every spool shows its swatch with name and hex (the swatch rule), linked to its page.
 */
import { Droplets, Thermometer, Timer, User } from "lucide-react";
import Link from "next/link";
import { spoolSwatchHex } from "@/components/spool-card";
import { Swatch } from "@/components/swatch";
import { attributionName, type AttributionNames } from "@/lib/auth/household";
import { formatDuration, formatPlanned } from "@/lib/drying/logic";
import type { DryingSessionView, DryingSpoolRef } from "@/lib/drying/service";
import { cn } from "@/lib/utils";
import { DryingProgress } from "./drying-progress";
import { SessionControls } from "./session-controls";

const timeFormat = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const dayFormat = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
const dayKeyFormat = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" });

export function formatTime(ms: number): string {
  return timeFormat.format(new Date(ms));
}

/** Sessions grouped by the local day they ended (newest day first; order within kept). */
export function groupByDay(sessions: readonly DryingSessionView[]): { key: string; label: string; sessions: DryingSessionView[] }[] {
  const out: { key: string; label: string; sessions: DryingSessionView[] }[] = [];
  for (const s of sessions) {
    const at = s.endedAt ?? s.startedAt;
    const key = dayKeyFormat.format(new Date(at));
    const last = out[out.length - 1];
    if (last && last.key === key) last.sessions.push(s);
    else out.push({ key, label: dayFormat.format(new Date(at)), sessions: [s] });
  }
  return out;
}

function SpoolChips({ spools, exceptId }: { spools: readonly DryingSpoolRef[]; exceptId?: number }) {
  const shown = exceptId === undefined ? spools : spools.filter((s) => s.id !== exceptId);
  if (shown.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1.5" aria-label="Spools">
      {shown.map((s) => (
        <li key={s.id} className="flex min-w-0 items-center gap-2.5">
          <Link href={`/inventory/${s.code}`} className="link mono shrink-0 text-sm">
            {s.code}
          </Link>
          <Swatch name={s.colorName} hex={spoolSwatchHex(s)} size="sm" layout="inline" wrap />
          <span className="hidden truncate text-xs text-fg-muted sm:inline">
            {s.brandName} {s.line ?? s.material}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** "65 °C · Sunlu S4 · by Alex": the details line. */
function Details({ session, names, extra }: { session: DryingSessionView; names: AttributionNames; extra?: string }) {
  const parts: { icon: typeof Thermometer; text: string }[] = [];
  if (extra) parts.push({ icon: Timer, text: extra });
  if (session.temperatureC !== null) parts.push({ icon: Thermometer, text: `${session.temperatureC} °C` });
  if (session.method) parts.push({ icon: Droplets, text: session.method });
  if (names.show) parts.push({ icon: User, text: `by ${attributionName(names, session.startedByMemberId)}` });
  if (parts.length === 0) return null;
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-2">
      {parts.map(({ icon: Icon, text }) => (
        <span key={text} className="inline-flex min-w-0 items-center gap-1">
          <Icon className="size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
          <span className="truncate">{text}</span>
        </span>
      ))}
    </p>
  );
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
  return (
    <div className={cn("surface-raised flex flex-col gap-3 p-3", className)} data-testid="running-session">
      <div className="flex flex-col gap-0.5">
        <p className="flex items-center gap-2 font-semibold text-fg">
          <Droplets className="size-4 text-fg-muted" aria-hidden="true" />
          <DryingProgress startedAt={session.startedAt} plannedMinutes={session.plannedMinutes} serverNow={now} />
        </p>
        <p className="text-xs text-fg-muted">Started {formatTime(session.startedAt)}{session.plannedMinutes !== null ? ` · planned ${formatPlanned(session.plannedMinutes)}` : ""}</p>
      </div>
      <Details session={session} names={names} />
      {session.note ? <p className="text-sm whitespace-pre-line text-fg-2">{session.note}</p> : null}
      {others.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          {exceptSpoolId !== undefined ? <p className="text-xs text-fg-muted">With</p> : null}
          <SpoolChips spools={others} />
        </div>
      ) : null}
      <SessionControls sessionKey={session.key} label={label} />
    </div>
  );
}

/** History by day: each finished session with spools, temperature, duration, method and who. */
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
    <div className="flex flex-col gap-4" data-testid="drying-history">
      {groupByDay(sessions).map((day) => (
        <section key={day.key} aria-label={day.label} className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold tracking-wide text-fg-muted uppercase">{day.label}</h3>
          <ul className="flex flex-col divide-y divide-line rounded-md border border-line">
            {day.sessions.map((s) => (
              <li key={s.id} className="flex flex-col gap-2 p-3" data-testid="drying-history-item">
                <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
                  <span className="font-medium text-fg">
                    {s.quick
                      ? `Marked dried at ${formatTime(s.endedAt ?? s.startedAt)}`
                      : `Dried ${formatDuration((s.endedAt ?? s.startedAt) - s.startedAt)}, ${formatTime(s.startedAt)}–${formatTime(s.endedAt ?? s.startedAt)}`}
                  </span>
                  {!s.quick && s.plannedMinutes !== null ? <span className="text-xs text-fg-muted">planned {formatPlanned(s.plannedMinutes)}</span> : null}
                </p>
                <Details session={s} names={names} />
                {s.note ? <p className="text-sm whitespace-pre-line text-fg-2">{s.note}</p> : null}
                <SpoolChips spools={s.spools} exceptId={exceptSpoolId} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
