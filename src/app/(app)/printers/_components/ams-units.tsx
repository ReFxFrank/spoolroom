"use client";

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { RollingNumber } from "@/components/motion/rolling-number";
import { filamentScene } from "@/components/pictures/specs";
import { AmsPicture, SWAP_MS } from "@/components/printer-sync/ams-picture";
import { amsScene, BAYS, type AmsPictureSlot } from "@/components/printer-sync/ams-scene";
import { PutBackButton } from "@/components/printer-sync/put-back-button";
import { sceneText } from "@/components/studio/scene";
import { StudioView } from "@/components/studio/studio-view";
import { cleanHexes, SwatchDisc, SwatchHex } from "@/components/swatch";
import { Button, buttonVariants } from "@/components/ui/button";
import { Rows } from "@/components/ui/rows";
import { formatGrams } from "@/lib/format";
import type { RunoutWarningView, SlotView, UnitView } from "@/lib/printer-sync/view";
import { useOpenSlotSheet } from "./slot-sheet";
import { bayText, isTray, slotNotes, slotWords, type SlotNote } from "./slot-text";

/**
 * One printer's AMS units, each as it stands next to the printer, with a column of text under every
 * bay; a unit with one place is a spool on its holder. A bay and its text are one button: it opens
 * the slot's sheet.
 */
export function AmsUnits({ printerName, units, warnings }: { printerName: string; units: readonly UnitView[]; warnings: readonly RunoutWarningView[] }) {
  const trays = units.filter(isTray).length;
  return units.map((unit) => {
    const Unit = isTray(unit) ? Tray : Holder;
    return (
      <section key={unit.unit} aria-label={`${printerName} ${unit.label}`} data-testid={`ams-unit-${unit.unit}`} className="printers-unit">
        <Unit unit={unit} warnings={warnings} oneTray={trays === 1} />
      </section>
    );
  });
}

type UnitProps = { unit: UnitView; warnings: readonly RunoutWarningView[]; oneTray: boolean };

function Tray({ unit, warnings, oneTray }: UnitProps) {
  const next = unit.slots.map((s): AmsPictureSlot => ({ drawing: s.drawing, active: s.active }));
  const bays = useOnceSeen(next, sceneText(amsScene(next)));
  const atRisk = (slot: SlotView) => warnings.some((w) => w.slotKey === slot.key);
  return (
    <>
      <h3 className={oneTray ? "sr-only" : "section-title mb-2"}>
        {unit.label}
        {unit.label.startsWith(unit.kindLabel) ? null : <span className="printers-aside">, {unit.kindLabel}</span>}
      </h3>
      <AmsPicture slots={bays} below={<Notes notes={slotNotes(unit, warnings, oneTray)} oneTray={oneTray} />}>
        {unit.slots.map((slot) => (
          <li key={slot.key}>
            <SlotButton slot={slot} className="printers-bay">
              <span className="printers-lamp" aria-hidden="true" data-on={slot.active || undefined} data-loaded={(slot.loaded && !slot.active) || undefined}>
                {slot.tray + 1}
              </span>
              <SlotText slot={slot} atRisk={atRisk(slot)} />
            </SlotButton>
          </li>
        ))}
      </AmsPicture>
    </>
  );
}

function Holder({ unit, warnings }: UnitProps) {
  return (
    <>
      <h3 className="sr-only">{unit.kindLabel}</h3>
      {unit.slots.map((slot) => (
        <HolderSlot key={slot.key} slot={slot} atRisk={warnings.some((w) => w.slotKey === slot.key)} />
      ))}
      <Notes notes={slotNotes(unit, warnings, false)} oneTray={false} />
    </>
  );
}

function HolderSlot({ slot, atRisk }: { slot: SlotView; atRisk: boolean }) {
  const scene = slot.drawing?.kind === "filament" ? filamentScene(slot.drawing) : null;
  const shown = useOnceSeen(scene, scene ? sceneText(scene) : "");
  return (
    <SlotButton slot={slot} className="printers-holder">
      {shown ? <StudioView scene={shown} ms={SWAP_MS} className="printers-holder-scene" /> : null}
      <span className="printers-holder-text">
        <span className="printers-holder-name" aria-hidden="true">
          {slot.shortLabel}
          {slot.active ? ", printing" : slot.loaded ? ", in the toolhead" : ""}
        </span>
        <SlotText slot={slot} atRisk={atRisk} />
      </span>
      {slot.locationId === null ? null : <ChevronRight className="row-chevron" aria-hidden="true" />}
    </SlotButton>
  );
}

/** The slot's text with the hooks and the name it goes by; a button where spools can be put in. */
function SlotButton({ slot, className, children }: { slot: SlotView; className: string; children: ReactNode }) {
  const openSlot = useOpenSlotSheet();
  const props = { className, "data-testid": `slot-${slot.unit}-${slot.tray}`, "data-active": slot.active || undefined, "data-loaded": slot.loaded || undefined };
  const inside = (
    <>
      <span className="sr-only">
        {slot.label}: {slot.active ? "Printing. " : slot.loaded ? "In the toolhead. " : ""}
      </span>
      {children}
    </>
  );
  if (slot.locationId === null) return <div {...props}>{inside}</div>;
  return (
    <button type="button" onClick={() => openSlot(slot.locationId!)} {...props}>
      {inside}
      <span className="sr-only">. Change what&rsquo;s in this slot</span>
    </button>
  );
}

function SlotText({ slot, atRisk }: { slot: SlotView; atRisk: boolean }) {
  const text = bayText(slot);
  return (
    <>
      {text.grams !== null ? (
        <span className="printers-grams" data-hot={atRisk || undefined}>
          <RollingNumber value={formatGrams(text.grams)} />{" "}
        </span>
      ) : null}
      <span className="printers-color" data-quiet={text.quiet || undefined}>
        {text.name}{" "}
      </span>
      <span className="printers-break" />
      {text.color ? <SlotColor {...text.color} /> : null}
      {text.note ? <span className="printers-code"> {text.note}</span> : null}
    </>
  );
}

/** The dot and its hex; several stand under each other, a column is one hex wide. */
function SlotColor({ name, hex }: { name: string; hex: string | readonly string[] | null }) {
  const hexes = cleanHexes(hex);
  if (hexes.length < 2) return <SwatchHex name={name} hex={hex} />;
  return (
    <span className="swatch-hex">
      <SwatchDisc name={name} hex={hexes} size="dot" />
      <span className="printers-hexes">
        {hexes.map((h, i) => (
          <span key={i}>{h} </span>
        ))}
      </span>
    </span>
  );
}

/** What is wrong with a slot, on the screen itself: a line that points at the slot's bay. */
function Notes({ notes, oneTray }: { notes: readonly SlotNote[]; oneTray: boolean }) {
  const list = (some: readonly SlotNote[]) => some.map((note) => <Note key={note.key} note={note} oneTray={oneTray} />);
  const runout = notes.filter((n) => n.act === "swap");
  const other = notes.filter((n) => n.act !== "swap");
  return (
    <>
      {runout.length > 0 ? (
        <Rows data-testid="runout-warning" aria-label="Run-out warning" className="printers-notes">
          {list(runout)}
        </Rows>
      ) : null}
      {other.length > 0 ? (
        <Rows aria-label="Slots to check" className="printers-notes">
          {list(other)}
        </Rows>
      ) : null}
    </>
  );
}

function Note({ note, oneTray }: { note: SlotNote; oneTray: boolean }) {
  const openSlot = useOpenSlotSheet();
  const { slot } = note;
  const where = slotWords(slot, oneTray);
  const action =
    note.act === "weigh" && slot.spool ? (
      <Link href={`/inventory/${slot.spool.code}?do=weigh`} className={buttonVariants({ size: "sm" })}>
        Weigh it
      </Link>
    ) : slot.locationId === null ? null : note.act === "put-back" && slot.markedEmpty ? (
      <PutBackButton locationId={slot.locationId} spoolId={slot.markedEmpty.id} code={slot.markedEmpty.code} />
    ) : (
      <Button size="sm" aria-label={`${note.act === "swap" ? "Swap" : "Change"} the spool in ${where}`} onClick={() => openSlot(slot.locationId!)}>
        {note.act === "swap" ? "Swap" : "Change"}
      </Button>
    );
  const points = slot.tray < BAYS && slot.unit < 100;
  return (
    <li className="printers-note" data-points={points || undefined} style={points ? ({ "--bay": slot.tray } as CSSProperties) : undefined}>
      <span className="row-text">
        <span className="row-title">{note.title}</span>{" "}
        <span className="row-sub" data-hot={note.hot || undefined}>
          {note.sub.split(/(S-\d+)/).map((part, i) =>
            i % 2 ? (
              <span key={i} className="whitespace-nowrap">
                {part}
              </span>
            ) : (
              part
            ),
          )}
        </span>
      </span>
      {action}
    </li>
  );
}

/** A sheet is off the screen this long after it closes (components/ui/sheet.tsx). */
const SHEET_GONE_MS = 260;

/**
 * The newest picture, but not while a sheet is over it: the spool goes into its bay once you can see
 * it. The text under the bays doesn't wait. `key` tells one picture from another.
 */
function useOnceSeen<T>(next: T, key: string): T {
  const [seen, setSeen] = useState({ key, value: next });
  useEffect(() => {
    if (key === seen.key) return;
    let timer: ReturnType<typeof setTimeout>;
    const look = (wasFree: boolean) => {
      const free = document.querySelector("dialog[open]") === null;
      if (free && wasFree) setSeen({ key, value: next });
      else timer = setTimeout(look, free ? SHEET_GONE_MS : 100, free);
    };
    look(false);
    return () => clearTimeout(timer);
  }, [key, next, seen.key]);
  return seen.value;
}
