/**
 * What is loaded in a printer, as it stands there: its AMS units with the spools a print would use
 * standing a little higher. The text under each bay names every spool with its hex and grams.
 * Laid out like the unit on the Printers screen (printers.css, ams-scene.ts). Server-safe.
 */
import type { CSSProperties } from "react";
import { filamentDrawing, spoolScene, spoolSwatchHex } from "@/components/pictures/specs";
import { AMS_LAYOUT, amsScene, BAYS } from "@/components/printer-sync/ams-scene";
import type { AmsScene } from "@/components/studio/scene";
import { StudioView } from "@/components/studio/studio-view";
import { SwatchHex } from "@/components/swatch";
import { formatGrams } from "@/lib/format";
import type { AmsUnitView } from "@/lib/inventory/locations";
import { cn } from "@/lib/utils";

const LAYOUT = Object.fromEntries(Object.entries(AMS_LAYOUT).map(([key, value]) => [`--ams-${key}`, `${value}cqi`])) as CSSProperties;
const LIFT = 0.28;
const RISE_MS = 1000;

export function FitUnits({ units, used, rise }: { units: readonly AmsUnitView[]; used: ReadonlySet<number>; rise: boolean }) {
  const trays = units.filter((u) => u.slots.length > 1);
  // One place on its own is worth a look only when there is a spool on it.
  const holders = units.filter((u) => u.slots.length === 1 && u.slots[0].spool);
  return (
    <>
      {trays.map((u) => (
        <Tray key={u.id} unit={u} used={used} rise={rise} named={trays.length > 1} />
      ))}
      {holders.map((u) => {
        const spool = u.slots[0].spool!;
        return (
          <div key={u.id} className="prints-holder">
            <StudioView scene={spoolScene(spool, { zoom: 3.5 })} className="size-20 shrink-0" />
            <p className="min-w-0">
              <span className="row-title">{spool.colorName}</span>
              <SwatchHex name={spool.colorName} hex={spoolSwatchHex(spool)} />
              <span className="row-sub">
                {u.displayName} · {formatGrams(spool.remainingG)}
              </span>
            </p>
          </div>
        );
      })}
    </>
  );
}

function Tray({ unit, used, rise, named }: { unit: AmsUnitView; used: ReadonlySet<number>; rise: boolean; named: boolean }) {
  const slots = unit.slots.slice(0, BAYS);
  const flat = amsScene(Array.from({ length: BAYS }, (_, i) => ({ drawing: slots[i]?.spool ? filamentDrawing(slots[i].spool) : null })));
  const lifted: AmsScene = { ...flat, slots: flat.slots.map((s, i) => (s && slots[i]?.spool && used.has(slots[i].spool.id) ? { ...s, lift: LIFT } : s)) };
  return (
    <div>
      <h3 className={named ? "section-title mb-2" : "sr-only"}>{unit.displayName}</h3>
      <div className="printers-ams" style={LAYOUT}>
        <div className="printers-ams-in">
          <StudioView scene={lifted} opening={rise ? flat : undefined} openingMs={RISE_MS} className="prints-ams-scene" />
          <ul className="printers-bays">
            {slots.map((slot, i) => {
              const spool = slot.spool;
              const on = spool !== null && used.has(spool.id);
              return (
                <li key={slot.location.id}>
                  <div className={cn("printers-bay prints-bay")} data-other={!on || undefined}>
                    <span className="sr-only">Slot {slot.trayIndex + 1}: </span>
                    <span className="printers-lamp" aria-hidden="true" data-on={on || undefined}>
                      {i + 1}
                    </span>
                    {spool ? (
                      <>
                        <span className="printers-grams">{formatGrams(spool.remainingG)} </span>
                        <span className="printers-color">{spool.colorName} </span>
                        <SwatchHex name={spool.colorName} hex={spoolSwatchHex(spool)} />
                      </>
                    ) : (
                      <span className="printers-color" data-quiet="">
                        Empty
                      </span>
                    )}
                    {on ? <span className="sr-only">, for this print</span> : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </div>
  );
}
