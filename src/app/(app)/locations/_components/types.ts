// Serializable view types handed from the Locations server pages to their client components.
import type { DrawingSpec } from "@/components/pictures/drawn";
import type { SpoolStatus } from "@/db/schema/inventory";
import type { PictureRef } from "@/lib/pictures/types";

/** The spool shown in an AMS slot (or picked to load into one). */
export interface SlotSpool {
  id: number;
  code: string;
  status: SpoolStatus;
  colorName: string;
  /** One hex, several for multi-color filament, or null when unknown. */
  swatchHex: string | readonly string[] | null;
  productLabel: string;
  remainingG: number;
  initialNetG: number;
}

/** A spool that can be loaded into a slot. */
export interface SlotCandidate extends SlotSpool {
  locationId: number | null;
  locationLabel: string | null;
  /** True when it already sits in a printer slot (loading moves it). */
  inSlot: boolean;
  /** Folded text for client-side search. */
  searchText: string;
}

export interface AmsSlotItem {
  locationId: number;
  /** Full slot name, e.g. "P1S · AMS 1 · Slot 2". */
  name: string;
  /** "Slot 2", or the unit name for single-tray units. */
  shortName: string;
  trayIndex: number;
  spool: SlotSpool | null;
  /** More than one spool on record in the slot (shouldn't happen; shown so it can be fixed). */
  extraCount: number;
  /** The spool's product picture (own, else official), from one query per page; null: the drawing. */
  picture: PictureRef | null;
  /** The drawn spool in the filament's colors; null for an empty slot. */
  drawing: DrawingSpec | null;
}

export interface AmsUnitItem {
  id: number;
  displayName: string;
  kindLabel: string;
  trayCount: number;
  slots: AmsSlotItem[];
}
