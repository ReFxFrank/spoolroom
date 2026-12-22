"use client";

import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, useTransition, type ReactNode } from "react";
import { CatalogPickerSheet } from "@/components/catalog-picker/catalog-picker-sheet";
import { ItemPicture } from "@/components/pictures/item-picture";
import { remainingSourceText, type SpoolOption } from "@/components/printer-sync/printer-sync-logic";
import { SwatchHex } from "@/components/swatch";
import { Button, buttonVariants } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { KeyValueList, type KeyValueItem } from "@/components/ui/key-value";
import { useToast } from "@/components/ui/toast";
import { formatGrams, formatPercent } from "@/lib/format";
import type { SlotView } from "@/lib/printer-sync/view";
import { addSpoolToSlotAction, assignSlotAction, clearSlotAction } from "../actions";
import { amsSays, bayText, slotFromQuery, SLOT_PARAM } from "./slot-text";
import { withoutColor } from "./spool-look";
import { SpoolPickerSheet } from "./spool-picker-sheet";

/** A slot SPOOLROOM can put spools in. */
export interface SlotPlace {
  printerName: string;
  slot: SlotView;
  /** What the running print still needs from it, when that is known. */
  neededG: number | null;
}

const SlotSheetContext = createContext<(locationId: number) => void>(() => {});

/** Opens the sheet of a slot from anywhere under SlotSheetProvider. */
export const useOpenSlotSheet = () => useContext(SlotSheetContext);

/**
 * One "What's in this slot?" sheet for the whole Printers screen: what is in there now with
 * everything that doesn't fit under a bay, then pick another spool (matching material and color
 * first), add one from the catalog right into the slot, or empty it. Works for any brand, with or
 * without RFID. `?slot=<location id>` opens it on arrival.
 */
export function SlotSheetProvider({ options, places, children }: { options: readonly SpoolOption[]; places: readonly SlotPlace[]; children: ReactNode }) {
  const [slotId, setSlotId] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState<{ locationId: number; title: string } | null>(null);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const { toast } = useToast();
  const place = places.find((p) => p.slot.locationId === slotId) ?? null;

  const openSheet = useCallback(
    (locationId: number) => {
      if (!places.some((p) => p.slot.locationId === locationId)) return;
      setSlotId(locationId);
      setOpen(true);
    },
    [places],
  );
  useArrival(openSheet);

  const slot = place?.slot ?? null;
  const reading = slot?.reading?.occupied ? slot.reading : null;
  const type = reading?.type ?? null;
  const hex = reading?.hex ?? null;
  const rankBy = useMemo(() => ({ type, hex, locationId: slotId }), [type, hex, slotId]);
  const title = place ? `${place.printerName} · ${place.slot.label}` : "";

  function clear() {
    if (slotId === null) return;
    startTransition(async () => {
      const r = await clearSlotAction({ locationId: slotId });
      toast(r.message ?? (r.ok ? "Slot emptied" : "Couldn't empty the slot"), { tone: r.ok ? "success" : "error" });
      if (r.ok) setOpen(false);
    });
  }

  function putBack() {
    if (slotId === null || !slot?.markedEmpty) return;
    const spoolId = slot.markedEmpty.id;
    startTransition(async () => {
      const r = await assignSlotAction({ locationId: slotId, spoolId });
      toast(r.message ?? (r.ok ? "Back in use" : "Couldn't put it back"), { tone: r.ok ? "success" : "error" });
      if (r.ok) setOpen(false);
    });
  }

  return (
    <SlotSheetContext.Provider value={openSheet}>
      {children}
      <SpoolPickerSheet
        open={open && place !== null}
        onOpenChange={setOpen}
        title={place ? `What's in ${title}?` : "Slot"}
        options={options}
        rankBy={rankBy}
        excludeId={slot?.spool?.id ?? null}
        neededG={place?.neededG}
        onPick={(spoolId) => assignSlotAction({ locationId: slotId!, spoolId })}
        top={slot ? <InTheSlot slot={slot} pending={pending} onPutBack={putBack} onClear={clear} /> : null}
        listTitle={slot?.spool ? "Put another spool in" : reading ? "Which spool is it?" : "Put a spool in"}
        listHint={
          reading?.rfid
            ? "The spool you pick is linked to this RFID tag, so it's recognized by itself next time."
            : "It stays in this slot until the AMS reports a different material or color there."
        }
        footer={
          place ? (
            <div>
              <h3 className="section-title">Not in SPOOLROOM yet?</h3>
              <Button
                className="mt-3"
                onClick={() => {
                  setAdding({ locationId: slotId!, title });
                  setOpen(false);
                  setCatalogOpen(true);
                }}
              >
                Find it in the catalog
              </Button>
            </div>
          ) : null
        }
      />
      <CatalogPickerSheet
        open={catalogOpen}
        onOpenChange={setCatalogOpen}
        title={adding ? `Add a spool to ${adding.title}` : "Find in catalog"}
        description="Pick the brand, line and color. SPOOLROOM adds one spool at its full net weight, in this slot."
        onPicked={({ productId }) => {
          if (!adding) return;
          startTransition(async () => {
            const r = await addSpoolToSlotAction({ locationId: adding.locationId, productId });
            toast(r.message ?? (r.ok ? "Spool added" : "Couldn't add the spool"), { tone: r.ok ? "success" : "error" });
            if (r.ok) setCatalogOpen(false);
          });
        }}
      />
    </SlotSheetContext.Provider>
  );
}

/** Opens the slot named in the address and drops it from there at once, without a new history entry. */
function useArrival(open: (locationId: number) => void) {
  const wanted = slotFromQuery(useSearchParams().get(SLOT_PARAM));
  useEffect(() => {
    if (wanted === null) return;
    // A moment later: the sheet's own dialog has to be there first.
    const timer = setTimeout(() => {
      open(wanted);
      const url = new URL(window.location.href);
      url.searchParams.delete(SLOT_PARAM);
      window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    }, 0);
    return () => clearTimeout(timer);
  }, [wanted, open]);
}

/** What is in the slot now, with what there is no room for under its bay. */
function InTheSlot({ slot, pending, onPutBack, onClear }: { slot: SlotView; pending: boolean; onPutBack: () => void; onClear: () => void }) {
  const text = bayText(slot);
  const s = slot.spool;
  const says = amsSays(slot);
  const reading = slot.reading;
  if (!text.color) return <p className="caption">{reading?.occupied === false ? "The printer reports it empty." : "The printer hasn't reported this slot yet."}</p>;
  const facts: KeyValueItem[] = [];
  if (s) {
    facts.push({
      label: "Left",
      value: (
        <>
          {formatGrams(s.remainingG)}, {formatPercent(s.percent)}
          <span className="row-sub" data-testid="remaining-source">
            {remainingSourceText(s.remainingSource)}
          </span>
        </>
      ),
    });
  }
  if (says) facts.push({ label: "The AMS says", value: says });
  if (s && reading?.occupied === false) facts.push({ label: "The AMS says", value: "This slot is empty" });
  if (reading?.occupied) facts.push({ label: "Tag", value: reading.rfid ? (s && slot.spoolRfidLinked ? "RFID, linked to this spool" : "RFID") : "No RFID tag" });
  if (slot.active || slot.loaded) facts.push({ label: "Now", value: slot.active ? "Printing" : "In the toolhead" });
  if (slot.extraSpools > 0) {
    facts.push({
      label: "Also on record here",
      value: (
        <Link href={`/inventory?location=${slot.locationId}`} className="link">
          {slot.extraSpools} more {slot.extraSpools === 1 ? "spool" : "spools"}
        </Link>
      ),
    });
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="printers-sheet-spool">
        {slot.drawing ? <ItemPicture picture={slot.picture} drawing={slot.drawing} alt="" size="md" decorative /> : null}
        <div>
          <p className="headline [overflow-wrap:anywhere]">{s ? s.colorName : slot.markedEmpty ? slot.markedEmpty.colorName : text.color.name}</p>
          <SwatchHex name={text.color.name} hex={text.color.hex} className="mt-0.5 text-[0.8125rem]" />
          <p className="caption">{s ? `${s.code}, ${withoutColor(s.productLabel, s.colorName)}` : text.note}</p>
        </div>
      </div>
      {facts.length > 0 ? <KeyValueList items={facts} /> : null}
      {slot.markedEmpty ? (
        <div className="flex flex-col items-start gap-3" data-testid="slot-marked-empty">
          <p className="caption">
            The AMS reads <span className="mono">{slot.markedEmpty.code}</span> here, which is marked empty in SPOOLROOM.
          </p>
          <Button variant="primary" disabled={pending} onClick={onPutBack}>
            Put {slot.markedEmpty.code} back in use
          </Button>
        </div>
      ) : null}
      {s ? (
        <div className="-ml-4 flex flex-wrap gap-1 lg:-ml-3.5">
          <Link href={`/inventory/${s.code}`} className={buttonVariants({ variant: "ghost", size: "sm" })}>
            Open {s.code}
          </Link>
          <Link href={`/inventory/${s.code}?do=weigh`} className={buttonVariants({ variant: "ghost", size: "sm" })}>
            Weigh it
          </Link>
          <ConfirmButton
            variant="ghost"
            size="sm"
            // As short as "Empty this slot", so it stays under the finger.
            confirmLabel={
              <>
                Tap again<span className="sr-only"> to empty the slot</span>
              </>
            }
            disabled={pending}
            onConfirm={onClear}
          >
            Empty this slot
          </ConfirmButton>
        </div>
      ) : null}
    </div>
  );
}
