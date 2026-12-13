// Maps service results to the plain view types the Locations client components take.
import "server-only";
import { AMS_KIND_LABEL, type PrinterView } from "@/lib/inventory/locations";
import { filamentDrawing } from "@/components/pictures/specs";
import { foldText } from "@/lib/inventory/product-search";
import { productPictures } from "@/lib/pictures/service";
import type { PictureRef } from "@/lib/pictures/types";
import type { DbLike } from "@/lib/inventory/db";
import type { SpoolListItem } from "@/lib/inventory/spools";
import type { AmsUnitItem, SlotCandidate, SlotSpool } from "../_components/types";

/** Swatch fill: every hex for multi-color filament, else the store hex. */
export function swatchHexOf(s: { storeHex: string | null; colorHexes: readonly string[] }): string | readonly string[] | null {
  if (s.colorHexes.length > 1) return s.colorHexes;
  return s.storeHex ?? s.colorHexes[0] ?? null;
}

export function toSlotSpool(s: SpoolListItem): SlotSpool {
  return {
    id: s.id,
    code: s.code,
    status: s.status,
    colorName: s.colorName,
    swatchHex: swatchHexOf(s),
    productLabel: s.productLabel,
    remainingG: s.remainingG,
    initialNetG: s.initialNetG,
  };
}

const CANDIDATE_ORDER: Record<string, number> = { open: 0, sealed: 1, loaded: 2 };

/** Spools that can go into a slot: sealed, open, or loaded elsewhere. Open first, then sealed. */
export function toSlotCandidates(items: SpoolListItem[]): SlotCandidate[] {
  return items
    .filter((s) => s.status === "sealed" || s.status === "open" || s.status === "loaded")
    .sort((a, b) => (CANDIDATE_ORDER[a.status] ?? 9) - (CANDIDATE_ORDER[b.status] ?? 9) || a.seq - b.seq)
    .map((s) => ({
      ...toSlotSpool(s),
      locationId: s.locationId,
      locationLabel: s.locationLabel,
      inSlot: s.printerId !== null,
      searchText: foldText(
        [s.code, s.code.replace("-", ""), s.productLabel, s.colorName, s.bambuColorCode ?? "", s.storeHex ?? "", s.locationLabel ?? ""].join(
          " ",
        ),
      ),
    }));
}

/** Pictures for every spool in these printers' slots, in one query (pass the map to toUnitItems). */
export function slotPictures(db: DbLike, printers: readonly PrinterView[]): Map<number, PictureRef> {
  const ids = printers.flatMap((p) => p.units.flatMap((u) => u.slots.flatMap((s) => (s.spool ? [s.spool.productId] : []))));
  return ids.length ? productPictures(db, ids) : new Map();
}

export function toUnitItems(printer: PrinterView, pictures: ReadonlyMap<number, PictureRef> = new Map()): AmsUnitItem[] {
  return printer.units.map((u) => ({
    id: u.id,
    displayName: u.displayName,
    kindLabel: AMS_KIND_LABEL[u.kind],
    trayCount: u.trayCount,
    slots: u.slots.map((slot) => ({
      locationId: slot.location.id,
      name: slot.location.name,
      shortName: u.trayCount > 1 ? `Slot ${slot.trayIndex + 1}` : u.displayName,
      trayIndex: slot.trayIndex,
      spool: slot.spool ? toSlotSpool(slot.spool) : null,
      extraCount: Math.max(0, slot.spools.length - 1),
      picture: slot.spool ? (pictures.get(slot.spool.productId) ?? null) : null,
      drawing: slot.spool ? filamentDrawing(slot.spool) : null,
    })),
  }));
}
