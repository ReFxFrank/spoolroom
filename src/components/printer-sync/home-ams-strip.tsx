import Link from "next/link";
import { filamentScene } from "@/components/pictures/specs";
import { Shelf } from "@/components/spools/stand";
import { StudioView } from "@/components/studio/studio-view";
import { SwatchHex } from "@/components/swatch";
import { MoreLink, Section } from "@/components/ui/section";
import { formatGrams } from "@/lib/format";
import { slotHref } from "@/lib/home/print";
import { pictureUrl } from "@/lib/pictures/types";
import type { HomeStripView, SlotView } from "@/lib/printer-sync/view";
import { LiveRefresh } from "./live-refresh";
import { PutBackButton } from "./put-back-button";

/** A spool's feet on the board's front edge, as on every shelf. */
const STAND_ZOOM = 3.41;

/**
 * Home: what is loaded, one board per printer with its slots side by side, an empty slot an empty
 * place. Live: the page renders again when the printers report something (LiveRefresh, like the
 * Printers screen). `doing`: what each printer is doing, by serial ("Printing, 62%").
 */
export function HomeAmsStrip({ strip, doing }: { strip: HomeStripView; doing: ReadonlyMap<string, string> }) {
  return (
    <Section
      title="In your printers"
      data-testid="home-ams-strip"
      action={
        <span className="flex flex-wrap items-center justify-end gap-x-4">
          <LiveRefresh />
          <MoreLink href="/printers">All slots</MoreLink>
        </span>
      }
    >
      <div className="home-boards">
        {strip.printers.map((p) => (
          <section key={p.serial} aria-label={p.name} className="home-board">
            <h3 className="home-board-name">
              {p.name} <span>{doing.get(p.serial)}</span>
            </h3>
            {p.units.length === 0 ? (
              <p className="caption">Waiting for the printer&rsquo;s first report.</p>
            ) : (
              <Shelf>
                {p.units.flatMap((u) =>
                  u.slots.map((s) => (
                    <li key={s.key} data-active={s.active || undefined}>
                      <Slot slot={s} unitLabel={u.slots.length > 1 && p.units.filter((x) => x.slots.length > 1).length > 1 ? u.label : null} />
                    </li>
                  )),
                )}
              </Shelf>
            )}
          </section>
        ))}
      </div>
    </Section>
  );
}

function Slot({ slot, unitLabel }: { slot: SlotView; unitLabel: string | null }) {
  const { spool, reading: r, markedEmpty: marked } = slot;
  const own = spool && slot.picture?.source === "own" ? slot.picture : null;
  const drawing = slot.drawing?.kind === "filament" ? slot.drawing : null;
  const inside = (
    <>
      <span className="stand" data-picture={own ? "own" : drawing ? "drawn" : undefined}>
        {own ? (
          // eslint-disable-next-line @next/next/no-img-element -- as in SpoolStand: signed-in route, already small
          <img src={pictureUrl(own.key, "thumb")} alt="" width={88} height={88} loading="lazy" decoding="async" className="stand-photo" />
        ) : drawing ? (
          <span className="stand-spool">
            <StudioView scene={filamentScene(drawing, { zoom: STAND_ZOOM })} turn="row" className="h-full" />
          </span>
        ) : (
          <span className="home-place" />
        )}
      </span>
      <span className="stand-text">
        <span className="home-slot">
          {unitLabel ? `${unitLabel}, ${slot.shortLabel.toLowerCase()}` : slot.shortLabel}
          {slot.active ? <b>Printing</b> : null}
        </span>
        {spool ? (
          <>
            <span className="stand-name">{spool.colorName}</span>
            <SwatchHex name={spool.colorName} hex={spool.swatchHex} />
            <span className="stand-grams">
              {formatGrams(spool.remainingG)} <span className="stand-code">{spool.code}</span>
            </span>
          </>
        ) : r?.occupied ? (
          <>
            <span className="stand-name">{r.catalogColorName ?? "AMS color"}</span>
            <SwatchHex name={r.catalogColorName ?? "AMS color"} hex={r.hex} />
            {marked ? (
              <span data-testid="home-slot-marked-empty">
                <span className="stand-grams">Marked empty</span> {marked.code}
              </span>
            ) : (
              <span className="stand-grams">Not linked yet</span>
            )}
          </>
        ) : (
          <span className="stand-name">{r?.occupied === false ? "Empty" : "Not reported"}</span>
        )}
      </span>
    </>
  );
  if (marked && slot.locationId !== null) {
    return (
      <div className="stand-cell">
        {inside}
        <PutBackButton locationId={slot.locationId} spoolId={marked.id} code={marked.code} />
      </div>
    );
  }
  return (
    <Link href={spool ? `/inventory/${spool.code}` : slotHref(slot.locationId)} className="stand-cell">
      {inside}
    </Link>
  );
}
