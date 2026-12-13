// Labels for location types. Plain module: used by server pages and client forms.
import type { LocationType } from "@/db/schema/inventory";
import { MANUAL_LOCATION_TYPES } from "@/lib/inventory/schemas";

export const LOCATION_TYPE_LABEL: Readonly<Record<LocationType, string>> = {
  shelf: "Shelf",
  dry_box: "Dry box",
  ams_slot: "AMS slot",
  external_holder: "Spool holder",
  other: "Other",
};

/** Types the owner can pick by hand (AMS slots are created with their AMS unit). */
export const LOCATION_TYPE_OPTIONS = MANUAL_LOCATION_TYPES.map((t) => ({ value: t, label: LOCATION_TYPE_LABEL[t] }));
