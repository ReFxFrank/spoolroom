"use client";

// The table and the chosen spool beside it (wide windows). A click on a row's free area chooses it,
// and so do the arrow keys from a row; the panel is only there where the CSS gives it room.

import { Droplets, MapPin, Printer, Scale } from "lucide-react";
import Link from "next/link";
import { createContext, useContext, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { RollingNumber } from "@/components/motion/rolling-number";
import type { Finish } from "@/components/studio/scene";
import { StudioView } from "@/components/studio/studio-view";
import { SwatchHex, cleanHexes } from "@/components/swatch";
import { buttonVariants } from "@/components/ui/button";
import { KeyValueList } from "@/components/ui/key-value";
import { STATUS_LABEL } from "@/components/ui/status-pill";
import { TileLink, Tiles } from "@/components/ui/tile";
import { isDryable } from "@/lib/drying/logic";
import { formatGrams } from "@/lib/format";
import { useSpoolsInView } from "./selection";

/** What the panel says about a spool beyond what the selection knows of it (selection.tsx). */
export interface PanelFacts {
  id: number;
  /** "PLA Matte, Bambu Lab" */
  product: string;
  fill: number;
  finish?: Finish;
  bare?: boolean;
  remainingG: number;
  initialNetG: number;
  low: boolean;
  place: string | null;
  /** In a running drying session. */
  drying: boolean;
  /** "Open 34 days, not dried" */
  tooLong: string | null;
  /** Where the grams come from: "Weighed, Dec 3, 2026". */
  source: string;
  /** The person's own photo of it. */
  photo: string | null;
}

const ChosenContext = createContext<number | null>(null);
const ROW = "tr[data-id]";

export function SpoolRow({ id, children }: { id: number; children: ReactNode }) {
  const chosen = useContext(ChosenContext) === id;
  return (
    <tr data-id={id} data-chosen={chosen || undefined} tabIndex={-1} className="data-row-interactive">
      {children}
    </tr>
  );
}

export function SpoolDesk({ facts, children }: { facts: readonly PanelFacts[]; children: ReactNode }) {
  const [picked, setPicked] = useState<number | null>(null);
  const panel = useRef<HTMLElement>(null);
  const byId = useMemo(() => new Map(facts.map((f) => [f.id, f])), [facts]);
  // A filter that hides the chosen spool moves on to the first one it shows.
  const chosen = (picked === null ? undefined : byId.get(picked)) ?? facts[0];
  const shown = () => (panel.current?.getClientRects().length ?? 0) > 0;

  function handleClick(event: MouseEvent) {
    const target = event.target as Element;
    if (target.closest("a, button, input, label") || !shown()) return;
    const row = target.closest<HTMLElement>(ROW);
    if (row) setPicked(Number(row.dataset.id));
  }

  function handleKeyDown(event: KeyboardEvent) {
    if ((event.key !== "ArrowDown" && event.key !== "ArrowUp") || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !shown()) return;
    const from = event.target as HTMLElement;
    const row = from.closest<HTMLElement>(ROW);
    if (!row) return;
    event.preventDefault();
    const next = event.key === "ArrowDown" ? row.nextElementSibling : row.previousElementSibling;
    if (!(next instanceof HTMLElement)) return;
    const link = from === row ? null : next.querySelector<HTMLElement>(from instanceof HTMLInputElement ? "input" : "a");
    (link ?? next).focus({ preventScroll: true });
    next.scrollIntoView({ block: "nearest" });
    setPicked(Number(next.dataset.id));
  }

  return (
    <div className="inventory-desk wide" data-panel={chosen ? "" : undefined}>
      <div className="inventory-main" onClick={handleClick} onKeyDown={handleKeyDown}>
        <ChosenContext.Provider value={chosen?.id ?? null}>{children}</ChosenContext.Provider>
      </div>
      {chosen ? (
        <aside ref={panel} className="inventory-panel" aria-label="Chosen spool">
          <PanelBody facts={chosen} />
        </aside>
      ) : null}
    </div>
  );
}

function PanelBody({ facts: f }: { facts: PanelFacts }) {
  const spool = useSpoolsInView().get(f.id);
  if (!spool) return null;
  const href = `/inventory/${encodeURIComponent(spool.code)}`;
  const grams = formatGrams(f.remainingG).replace(/ g$/, "");
  const weighable = spool.status !== "ordered" && spool.status !== "archived";
  return (
    <div className="inventory-panel-body">
      <div className="inventory-panel-top">
        <span className="font-semibold">{spool.code}</span>
        <Link href={href} className={buttonVariants({ size: "sm" })} aria-label={`Open ${spool.code}`}>
          Open
        </Link>
      </div>
      <div className="inventory-panel-spool" data-picture={f.photo ? "own" : "drawn"}>
        {f.photo ? (
          // eslint-disable-next-line @next/next/no-img-element -- as in ItemPicture: signed-in route, already small
          <img src={f.photo} alt="" />
        ) : (
          <StudioView
            scene={{ kind: "spool", hexes: cleanHexes(spool.hex), fill: f.fill, finish: f.finish, bare: f.bare, yaw: 0.72, zoom: 3.2 }}
            turn="drag"
            className="h-full"
          />
        )}
      </div>
      <div key={f.id} className="inventory-panel-name">
        <h2 className="inventory-panel-title">{spool.colorName}</h2>
        <SwatchHex name={spool.colorName} hex={spool.hex} />
        <p className="caption">{f.product}</p>
      </div>
      <p className="inventory-panel-grams" data-hot={f.low || undefined}>
        <span className="figure">
          <RollingNumber value={grams} unit="g" label={`${grams} g left`} wide />
        </span>
        <span className="caption">of {formatGrams(f.initialNetG)}</span>
      </p>
      <KeyValueList
        items={[
          { label: "Place", value: f.place ?? "—" },
          {
            label: "Status",
            value: (
              <>
                {STATUS_LABEL[spool.status]}
                {f.drying ? ", drying" : null}
                {f.tooLong ? <span className="inventory-note" data-hot="">{f.tooLong}</span> : null}
              </>
            ),
          },
          { label: "Grams", value: f.source },
        ]}
      />
      <Tiles>
        {weighable ? (
          <TileLink icon={Scale} href={`${href}?do=weigh`}>
            Weigh
          </TileLink>
        ) : null}
        <TileLink icon={MapPin} href={`${href}?do=move`}>
          Move
        </TileLink>
        {isDryable(spool.status) ? (
          <TileLink icon={Droplets} href={`${href}?do=dry`}>
            Dry
          </TileLink>
        ) : null}
        <TileLink icon={Printer} href={`/labels?ids=${f.id}`}>
          Label
        </TileLink>
      </Tiles>
    </div>
  );
}
