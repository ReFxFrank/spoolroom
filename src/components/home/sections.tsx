import { ClipboardList, Plus, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { DryingProgress } from "@/components/drying/drying-progress";
import { spoolSwatchHex } from "@/components/pictures/specs";
import { PrintEnglish } from "@/components/print-english";
import { RECONNECT_HREF, type SyncBanner } from "@/components/printer-sync/printer-sync-logic";
import { cleanHexes, SwatchDisc } from "@/components/swatch";
import { Row, Rows } from "@/components/ui/rows";
import { MoreLink, Section } from "@/components/ui/section";
import type { DryingSessionView } from "@/lib/drying/service";
import { leftText } from "@/lib/print-queue/logic";
import type { UpNext as UpNextItems } from "@/lib/print-queue/service";

/** The printers stop reporting soon, or already have: one line above everything else. */
export function SyncNotice({ banners }: { banners: readonly SyncBanner[] }) {
  const urgent = banners.find((b) => b.key === "reconnect" || b.key === "expiring");
  if (!urgent) return null;
  return (
    <Link href={urgent.reconnect ? RECONNECT_HREF : "/settings/printers#connect"} className="home-notice press">
      <TriangleAlert className="size-[1.125rem] flex-none" aria-hidden="true" />
      <span>{urgent.title}</span>
    </Link>
  );
}

/** What is in the dryer now. */
export function DryingNow({ sessions, now }: { sessions: readonly DryingSessionView[]; now: number }) {
  if (sessions.length === 0) return null;
  return (
    <Section title="Drying now" data-testid="home-drying" action={<MoreLink href="/drying">Drying log</MoreLink>}>
      <ul className="home-sessions">
        {sessions.map((session) => (
          <li key={session.id}>
            <DryingProgress startedAt={session.startedAt} plannedMinutes={session.plannedMinutes} serverNow={now} className="home-strong" />
            <Rows>
              {session.spools.map((sp) => (
                <Row
                  key={sp.id}
                  href={`/inventory/${sp.code}`}
                  leading={<SwatchDisc name={sp.colorName} hex={spoolSwatchHex(sp)} size="md" />}
                  title={sp.colorName}
                  sub={cleanHexes(spoolSwatchHex(sp)).join(" / ") || "No hex"}
                  value={sp.code}
                />
              ))}
            </Rows>
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** The print queue's first items; nothing when the queue is empty. */
export function UpNext({ upNext }: { upNext: UpNextItems | null }) {
  if (!upNext) return null;
  const more = upNext.open - upNext.items.length;
  return (
    <Section title="Up next" data-testid="home-up-next" action={<MoreLink href="/queue">Print queue</MoreLink>}>
      <ol className="rows">
        {upNext.items.map((item) => (
          <Row
            key={item.id}
            title={
              <>
                {item.name}
                <PrintEnglish english={item.englishName} className="font-normal" />
              </>
            }
            value={leftText(item.left)}
          />
        ))}
      </ol>
      {more > 0 ? <p className="caption mt-1">and {more} more</p> : null}
    </Section>
  );
}

/** The two ways to put spools in, for the end of the page. */
export function AddRows() {
  return (
    <Rows closed>
      <Row href="/inventory/count" leading={<ClipboardList className="size-5" aria-hidden="true" />} title="Count spools you already own" />
      <Row href="/inventory/new" leading={<Plus className="size-5" aria-hidden="true" />} title="Add spools" />
    </Rows>
  );
}
