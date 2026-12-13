import { ChevronRight, CircleHelp, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { Swatch } from "@/components/swatch";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import type { HomeStripView, SlotView } from "@/lib/printer-sync/view";
import { formatGrams } from "@/lib/format";
import { cn } from "@/lib/utils";
import { LiveRefresh } from "./live-refresh";
import { PutBackButton } from "./put-back-button";
import { SlotPicture } from "./slot-picture";
import { RECONNECT_HREF, type SyncBanner } from "./printer-sync-logic";

/**
 * Home: the AMS strip. Each synced printer with its slots (picture, swatch, hex, name, code, grams), the active
 * slot ringed, plus how many questions and drift badges wait on the Printers screen. Live: it
 * re-renders when the printers report something (LiveRefresh, like the Printers screen).
 */
export function HomeAmsStrip({ strip, banners }: { strip: HomeStripView; banners: readonly SyncBanner[] }) {
  const urgent = banners.find((b) => b.key === "reconnect" || b.key === "expiring");
  return (
    <Card aria-labelledby="home-printers" data-testid="home-ams-strip">
      <CardHeader>
        <CardTitle id="home-printers">Printers</CardTitle>
        <LiveRefresh className="ml-auto mr-2" />
        <Link href="/printers" className="link inline-flex min-h-11 items-center gap-0.5 text-sm lg:min-h-0">
          All slots
          <ChevronRight className="size-4" aria-hidden="true" />
        </Link>
      </CardHeader>
      <div className="flex flex-col gap-3">
        {urgent ? (
          <Link
            href={urgent.reconnect ? RECONNECT_HREF : "/settings/printers#connect"}
            className={cn("flex min-h-11 items-center gap-2 rounded-[var(--radius-control)] border px-3 py-2 text-sm font-medium text-fg", urgent.tone === "danger" ? "border-danger/40 bg-danger/10" : "border-warning/40 bg-warning/10")}
          >
            <TriangleAlert className={cn("size-4 shrink-0", urgent.tone === "danger" ? "text-danger" : "text-warning")} aria-hidden="true" />
            {urgent.title}
          </Link>
        ) : null}
        {strip.openCount > 0 || strip.driftCount > 0 ? (
          <Link href="/printers" className="flex min-h-11 items-center gap-2 text-sm font-medium text-hotend-text hover:underline lg:min-h-0">
            <CircleHelp className="size-4 shrink-0" aria-hidden="true" />
            {[
              strip.openCount ? `${strip.openCount} ${strip.openCount === 1 ? "question" : "questions"} about your printers` : null,
              strip.driftCount ? `${strip.driftCount} AMS ${strip.driftCount === 1 ? "mismatch" : "mismatches"}` : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </Link>
        ) : null}
        {strip.printers.map((p) => (
          <section key={p.serial} aria-label={p.name} className="flex flex-col gap-2">
            <p className="flex items-center justify-between gap-2 text-sm">
              <span className="flex min-w-0 items-center gap-1.5 font-medium text-fg">
                <span
                  aria-hidden="true"
                  className={cn("size-2 shrink-0 rounded-full", p.online === true ? "bg-success" : "bg-fg-muted")}
                />
                <span className="truncate">{p.name}</span>
                <span className="sr-only">{p.online === true ? "(online)" : p.online === false ? "(offline)" : ""}</span>
              </span>
              {p.print?.active && p.print.percent !== null ? (
                <span className="shrink-0 text-xs text-fg-muted tabular">Printing · {p.print.percent}%</span>
              ) : null}
            </p>
            {p.units.length === 0 ? (
              <p className="muted text-xs">Waiting for the printer&rsquo;s first report.</p>
            ) : (
              <ul className="grid grid-cols-2 gap-2">
                {p.units.flatMap((u) =>
                  u.slots.map((s) => (
                    <li key={s.key}>
                      <MiniSlot slot={s} unitLabel={u.slots.length > 1 ? u.label : null} />
                    </li>
                  )),
                )}
              </ul>
            )}
          </section>
        ))}
      </div>
    </Card>
  );
}

function MiniSlot({ slot, unitLabel }: { slot: SlotView; unitLabel: string | null }) {
  const r = slot.reading;
  const label = unitLabel ? `${unitLabel} · ${slot.shortLabel}` : slot.shortLabel;
  return (
    <div
      className={cn(
        "flex h-full min-w-0 flex-col gap-1.5 rounded-[var(--radius-control)] p-2",
        !slot.spool && r?.occupied === false ? "border border-dashed border-line-strong" : "bg-sunken",
        slot.active && "ring-2 ring-hotend",
      )}
      data-active={slot.active || undefined}
    >
      <span className="truncate text-[0.6875rem] text-fg-muted">
        {label}
        {slot.active ? <span className="font-medium text-hotend-text"> · printing</span> : null}
      </span>
      {slot.spool ? (
        <>
          <span className="flex min-w-0 items-center gap-2">
            <SlotPicture picture={slot.picture} drawing={slot.drawing} size="xs" className="md:size-11 md:rounded-lg" />
            <span className="flex min-w-0 flex-col text-[0.6875rem] text-fg-muted">
              <span className="mono truncate">{slot.spool.code}</span>
              <span className="tabular">{formatGrams(slot.spool.remainingG)}</span>
            </span>
          </span>
          <Swatch name={slot.spool.colorName} hex={slot.spool.swatchHex} size="sm" />
        </>
      ) : r?.occupied ? (
        <>
          <span className="flex min-w-0 items-center gap-2">
            <SlotPicture picture={null} drawing={slot.drawing} size="xs" className="md:size-11 md:rounded-lg" />
            {slot.markedEmpty ? (
              <span className="flex min-w-0 flex-col text-[0.6875rem]" data-testid="home-slot-marked-empty">
                <span className="mono truncate text-fg-muted">{slot.markedEmpty.code}</span>
                <span className="font-medium text-hotend-text">Marked empty</span>
              </span>
            ) : (
              <span className="text-[0.6875rem] font-medium text-hotend-text">Not linked yet</span>
            )}
          </span>
          {slot.markedEmpty && slot.locationId !== null ? (
            <PutBackButton locationId={slot.locationId} spoolId={slot.markedEmpty.id} code={slot.markedEmpty.code} />
          ) : null}
          <Swatch name={r.catalogColorName ?? "AMS color"} hex={r.hex} size="sm" />
        </>
      ) : (
        <span className="text-xs text-fg-2">{r?.occupied === false ? "Empty" : "Not reported"}</span>
      )}
    </div>
  );
}
