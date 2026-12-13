"use client";

import { ExternalLink, Library } from "lucide-react";
import Link from "next/link";
import { createContext, useCallback, useContext, useMemo, useState, useTransition, type ReactNode } from "react";
import { CatalogPickerSheet } from "@/components/catalog-picker/catalog-picker-sheet";
import { Swatch } from "@/components/swatch";
import { Button, buttonVariants } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { useToast } from "@/components/ui/toast";
import type { SpoolOption } from "@/components/printer-sync/printer-sync-logic";
import { addSpoolToSlotAction, assignSlotAction, clearSlotAction } from "../actions";
import { SpoolPickerSheet } from "./spool-picker-sheet";

/** A printer slot the owner tapped. */
export interface SlotTarget {
  locationId: number;
  /** "P1S · AMS 1 slot 2". */
  title: string;
  /** What the AMS reports there (for ranking and the header). */
  type: string | null;
  hex: string | null;
  colorName: string | null;
  /** The tray has an RFID tag: the picked spool is linked to it. */
  rfid: boolean;
  current: { id: number; code: string } | null;
  /** The AMS reads an RFID spool SPOOLROOM has marked empty: offer to put it back in use. */
  markedEmpty?: { id: number; code: string } | null;
}

const SlotSheetContext = createContext<((target: SlotTarget) => void) | null>(null);

/** Opens the slot sheet from any slot tile or question card under SlotSheetProvider. */
export function useOpenSlotSheet(): (target: SlotTarget) => void {
  const open = useContext(SlotSheetContext);
  return open ?? (() => {});
}

/**
 * One "This slot holds ..." sheet for the whole Printers screen: pick a spool (matching material and
 * color first), add a spool from the catalog right into the slot, or empty the slot. Works for any
 * brand, with or without RFID, and with printer sync off.
 */
export function SlotSheetProvider({ options, children }: { options: readonly SpoolOption[]; children: ReactNode }) {
  const [target, setTarget] = useState<SlotTarget | null>(null);
  const [open, setOpen] = useState(false);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [catalogTarget, setCatalogTarget] = useState<SlotTarget | null>(null);
  const [pending, startTransition] = useTransition();
  const { toast } = useToast();

  const openSheet = useCallback((t: SlotTarget) => {
    setTarget(t);
    setOpen(true);
  }, []);

  const rankBy = useMemo(() => ({ type: target?.type ?? null, hex: target?.hex ?? null, locationId: target?.locationId ?? null }), [target]);

  function clear() {
    if (!target) return;
    const locationId = target.locationId;
    startTransition(async () => {
      const r = await clearSlotAction({ locationId });
      if (r.ok) {
        toast(r.message ?? "Slot emptied", { tone: "success" });
        setOpen(false);
      } else {
        toast(r.message ?? "Couldn't empty the slot", { tone: "error" });
      }
    });
  }

  function putBack() {
    const t = target;
    if (!t?.markedEmpty) return;
    const { id: spoolId } = t.markedEmpty;
    startTransition(async () => {
      const r = await assignSlotAction({ locationId: t.locationId, spoolId });
      if (r.ok) {
        toast(r.message ?? "Back in use", { tone: "success" });
        setOpen(false);
      } else {
        toast(r.message ?? "Couldn't put it back", { tone: "error" });
      }
    });
  }

  function openCatalog() {
    setCatalogTarget(target);
    setOpen(false);
    setCatalogOpen(true);
  }

  return (
    <SlotSheetContext.Provider value={openSheet}>
      {children}
      <SpoolPickerSheet
        open={open && target !== null}
        onOpenChange={setOpen}
        title={target ? `What's in ${target.title}?` : "Slot"}
        description={
          target?.rfid
            ? "This is an RFID spool. The spool you pick is linked to its tag, so it's recognized by itself next time."
            : "Pick the spool in this slot. It stays assigned until the AMS reports a different material or color there."
        }
        options={options}
        rankBy={rankBy}
        excludeId={target?.current?.id ?? null}
        onPick={(spoolId) => assignSlotAction({ locationId: target!.locationId, spoolId })}
        footer={
          target ? (
            <>
              {target.markedEmpty ? (
                <div className="flex flex-col gap-2 rounded-[var(--radius-control)] border border-line p-3" data-testid="slot-marked-empty">
                  <p className="text-sm text-fg-2">
                    The AMS reads <span className="mono">{target.markedEmpty.code}</span> here, which is marked empty in SPOOLROOM.
                  </p>
                  <Button variant="primary" disabled={pending} onClick={putBack}>
                    Put {target.markedEmpty.code} back in use
                  </Button>
                </div>
              ) : null}
              {target.hex || target.type ? (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-2">
                  <span className="text-fg-muted">The AMS reports</span>
                  <Swatch name={target.colorName ?? "AMS color"} hex={target.hex} size="sm" layout="inline" />
                  {target.type ? <span>{target.type}</span> : null}
                </div>
              ) : null}
              <Button variant="secondary" onClick={openCatalog}>
                <Library className="size-4" aria-hidden="true" />
                Not in SPOOLROOM yet? Find it in the catalog
              </Button>
              {target.current ? (
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Link href={`/inventory/${target.current.code}`} className={buttonVariants({ variant: "ghost" })}>
                    <ExternalLink className="size-4" aria-hidden="true" />
                    Open {target.current.code}
                  </Link>
                  <ConfirmButton variant="ghost" confirmLabel="Tap again to empty the slot" disabled={pending} onConfirm={clear}>
                    Empty this slot
                  </ConfirmButton>
                </div>
              ) : null}
            </>
          ) : null
        }
      />
      <CatalogPickerSheet
        open={catalogOpen}
        onOpenChange={setCatalogOpen}
        title={catalogTarget ? `Add a spool to ${catalogTarget.title}` : "Find in catalog"}
        description="Pick the brand, line and color. SPOOLROOM adds one spool at its full net weight, in this slot."
        onPicked={({ productId }) => {
          const t = catalogTarget;
          if (!t) return;
          startTransition(async () => {
            const r = await addSpoolToSlotAction({ locationId: t.locationId, productId });
            if (r.ok) {
              toast(r.message ?? "Spool added", { tone: "success" });
              setCatalogOpen(false);
            } else {
              toast(r.message ?? "Couldn't add the spool", { tone: "error" });
            }
          });
        }}
      />
    </SlotSheetContext.Provider>
  );
}
