"use client";

import { Droplets, Nfc, Thermometer, TriangleAlert } from "lucide-react";
import { Swatch } from "@/components/swatch";
import { amsRemainText, humidityText, remainingSourceText, signedGrams, trayMaterial } from "@/components/printer-sync/printer-sync-logic";
import type { SlotView, UnitView } from "@/lib/printer-sync/view";
import { SlotPicture } from "@/components/printer-sync/slot-picture";
import { formatGrams } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useOpenSlotSheet } from "./slot-sheet";

/**
 * One printer's AMS units with their slots (Printers screen). A slot with a spool, or a tray SPOOLROOM
 * doesn't know, leads with its picture (SlotPicture: own photo > official > drawn spool; the AMS color
 * for an unknown tray). Every slot shows a swatch with its hex
 * and name, the spool code and grams SPOOLROOM has with where they come from (weighed, AMS estimate,
 * estimate, set by hand), what the AMS reports (remaining %, RFID), the
 * slot printing right now (or the one loaded in the toolhead while idle) and a drift badge. Tapping a
 * slot of a set-up printer opens "What's in this slot?". The tile's visible text is its accessible
 * name, so screen readers hear the same warnings and questions.
 */
export function AmsUnits({ printerName, units, setUp }: { printerName: string; units: readonly UnitView[]; setUp: boolean }) {
  const openSlot = useOpenSlotSheet();
  return (
    <div className="flex flex-col gap-4">
      {units.map((unit) => {
        const humidity = humidityText(unit.humidityLevel, unit.humidityPct);
        return (
          <section key={unit.unit} aria-label={`${printerName} ${unit.label}`} data-testid={`ams-unit-${unit.unit}`}>
            <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <h3 className="text-sm font-semibold text-fg">{unit.label}</h3>
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted">
                {unit.label !== unit.kindLabel && unit.kind !== "external" ? <span>{unit.kindLabel}</span> : null}
                {humidity ? (
                  <span className="inline-flex items-center gap-1">
                    <Droplets className="size-3.5" aria-hidden="true" />
                    {humidity}
                  </span>
                ) : null}
                {unit.tempC !== null && unit.tempC > 0 ? (
                  <span className="inline-flex items-center gap-1 tabular">
                    <Thermometer className="size-3.5" aria-hidden="true" />
                    {Math.round(unit.tempC)} °C
                  </span>
                ) : null}
              </span>
            </div>
            <ul className={cn("grid gap-2", unit.slots.length > 1 ? "grid-cols-2 md:grid-cols-4" : "grid-cols-1 sm:max-w-[50%] md:max-w-[25%]")}>
              {unit.slots.map((slot) => (
                <li key={slot.key} className="flex min-w-0">
                  {slot.locationId !== null ? (
                    <button
                      type="button"
                      onClick={() =>
                        openSlot({
                          locationId: slot.locationId!,
                          title: `${printerName} · ${slot.label}`,
                          type: slot.reading?.occupied ? slot.reading.type : null,
                          hex: slot.reading?.occupied ? slot.reading.hex : null,
                          colorName: slot.reading?.catalogColorName ?? null,
                          rfid: Boolean(slot.reading?.occupied && slot.reading.rfid),
                          current: slot.spool ? { id: slot.spool.id, code: slot.spool.code } : null,
                          markedEmpty: slot.markedEmpty ? { id: slot.markedEmpty.id, code: slot.markedEmpty.code } : null,
                        })
                      }
                      className={tileClass(slot, true)}
                      data-testid={`slot-${slot.unit}-${slot.tray}`}
                      data-active={slot.active || undefined}
                      data-loaded={slot.loaded || undefined}
                    >
                      <span className="sr-only">{slot.label}: </span>
                      <SlotTile slot={slot} />
                      <span className="sr-only">. Change what&rsquo;s in this slot</span>
                    </button>
                  ) : (
                    <div className={tileClass(slot, false)} data-testid={`slot-${slot.unit}-${slot.tray}`} data-active={slot.active || undefined}>
                      <SlotTile slot={slot} />
                      {!setUp ? <span className="muted text-xs">Set up this printer to track spools here</span> : null}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function tileClass(slot: SlotView, interactive: boolean): string {
  const empty = !slot.spool && slot.reading?.occupied === false;
  return cn(
    "relative flex min-h-[8.5rem] w-full min-w-0 flex-col gap-2 rounded-[var(--radius-control)] p-3 text-left",
    empty ? "border border-dashed border-line-strong" : "surface-raised",
    slot.active && "ring-2 ring-hotend ring-offset-2 ring-offset-surface",
    interactive && "transition-colors duration-150 ease-out hover:bg-hover active:bg-press",
  );
}

/** 44 px on phones (two tiles per row), the 72 px card size from md up where tiles have room. */
const PICTURE_DESKTOP = "md:size-[4.5rem] md:rounded-[0.625rem]";

function SlotTile({ slot }: { slot: SlotView }) {
  const r = slot.reading;
  const occupied = r?.occupied === true;
  const ams = occupied ? amsRemainText(r) : null;
  return (
    <>
      <span className="flex items-center justify-between gap-2 text-xs text-fg-muted">
        <span className="truncate">{slot.shortLabel}</span>
        <span className="flex shrink-0 items-center gap-1.5">
          {slot.active ? (
            <span className="font-medium text-hotend-text">Printing</span>
          ) : slot.loaded ? (
            <span className="text-fg-muted">In the toolhead</span>
          ) : null}
          {occupied && r?.rfid ? (
            <span className="pill" data-tone="blue" title={slot.spoolRfidLinked ? "RFID spool, linked" : "RFID spool"}>
              <Nfc className="size-3" aria-hidden="true" />
              RFID
            </span>
          ) : null}
        </span>
      </span>

      {slot.spool ? (
        <>
          {/* Picture beside the code and grams; the swatch keeps the full width below it. */}
          <span className="flex min-w-0 items-center gap-2.5">
            <SlotPicture picture={slot.picture} drawing={slot.drawing} size="sm" className={PICTURE_DESKTOP} />
            <span className="flex min-w-0 flex-col gap-0.5 text-xs text-fg-muted">
              <span className="mono truncate">{slot.spool.code}</span>
              <span className="tabular text-fg-2">
                {/* On a narrow tile it wraps between the grams and the percent, never inside "1,000 g". */}
                <span className="whitespace-nowrap">{formatGrams(slot.spool.remainingG)}</span>
                <span className="whitespace-nowrap"> · {slot.spool.percent}%</span>
              </span>
            </span>
          </span>
          <Swatch name={slot.spool.colorName} hex={slot.spool.swatchHex} size="md" />
          <span className="text-xs text-fg-muted tabular" data-testid="remaining-source">
            {remainingSourceText(slot.spool.remainingSource)}
            {ams ? ` · AMS ${ams}` : null}
          </span>
          {slot.drift?.drifting ? (
            <span className="pill self-start" data-tone="amber" title={`The AMS reports ${Math.round(slot.drift.amsG)} g`}>
              <TriangleAlert className="size-3" aria-hidden="true" />
              AMS {signedGrams(slot.drift.driftG)}: weigh it?
            </span>
          ) : null}
          {r?.occupied === false ? <span className="text-xs text-warning">The AMS reports this slot empty</span> : null}
        </>
      ) : occupied ? (
        <>
          <span className="flex min-w-0 items-center gap-2.5">
            <SlotPicture picture={null} drawing={slot.drawing} size="sm" className={PICTURE_DESKTOP} />
            <span className="flex min-w-0 flex-col gap-0.5 text-xs">
              <span className="text-fg-2">
                {trayMaterial(r) ?? "Unknown filament"}
                {r?.colorCode ? <span className="mono"> · {r.colorCode}</span> : null}
              </span>
              {ams ? <span className="text-fg-muted tabular">AMS {ams}</span> : null}
            </span>
          </span>
          <Swatch name={r?.catalogColorName ?? "AMS color"} hex={r?.hex ?? null} size="md" />
          <span className="text-xs font-medium text-hotend-text" data-testid={slot.markedEmpty ? "slot-marked-empty-text" : undefined}>
            {slot.markedEmpty
              ? `${slot.markedEmpty.code} · marked empty. Tap to put it back in use`
              : slot.promptKind === "claim"
                ? "Is this one of your spools?" : r && !r.settled ? "Reading the spool…" : "Which spool is this?"}
          </span>
        </>
      ) : r?.occupied === false ? (
        <span className="flex flex-1 flex-col justify-center gap-1">
          <span className="text-sm text-fg-2">Empty</span>
        </span>
      ) : (
        <span className="flex flex-1 flex-col justify-center gap-1">
          <span className="text-sm text-fg-2">Not reported yet</span>
          <span className="text-xs text-fg-muted">Waiting for the printer</span>
        </span>
      )}
    </>
  );
}
