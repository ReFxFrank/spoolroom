/**
 * Build plate / hotend catalog: shapes and labels shared by the server and the picker (pure,
 * client-safe).
 */
import type { AccessoryKind, NozzleMaterial, PlateType } from "@/db/schema/accessories";
import type { PlateSurface } from "@/db/schema/pictures";

/** Shape of a catalog ref ("bambu-lab:textured-pei-plate:p1-series"). */
export const CATALOG_REF_PATTERN = /^[a-z0-9:.-]{3,160}$/;

/** One catalog row as the picker and the pages see it. */
export interface AccessoryCatalogPick {
  ref: string;
  kind: AccessoryKind;
  brand: string;
  line: string;
  variant: string | null;
  plateSurface: PlateSurface | null;
  plateType: PlateType | null;
  nozzleDiameterMm: number | null;
  nozzleMaterial: NozzleMaterial | null;
  highFlow: boolean;
  fitsModels: string[];
  sizeLabel: string | null;
  sourceUrl: string;
  /** Cached official picture (file key), when the picture pipeline has it. */
  pictureKey: string | null;
}

export const PLATE_SURFACE_LABEL: Readonly<Record<PlateSurface, string>> = {
  textured_pei: "Textured PEI",
  dual_texture_pei: "Dual-texture PEI",
  textured_smooth_pei: "Textured PEI / smooth PEI",
  smooth_pei: "Smooth PEI",
  cool_plate: "Cool plate",
  supertack: "Cool Plate SuperTack",
  cryogrip: "CryoGrip (low temperature)",
  engineering: "Engineering",
  pex: "PEX",
  carbon_fiber: "Carbon fiber",
  other: "Other surface",
};

/** The drawing's surface for a plate without a catalog row. */
export function surfaceForPlateType(t: PlateType | null): PlateSurface {
  switch (t) {
    case "textured_pei":
      return "textured_pei";
    case "smooth_pei":
      return "smooth_pei";
    case "cool_plate":
      return "cool_plate";
    case "engineering_plate":
      return "engineering";
    default:
      return "other";
  }
}

/** "Bambu Lab Textured PEI Plate · P1 Series". */
export function catalogTitle(p: Pick<AccessoryCatalogPick, "brand" | "line" | "variant">): string {
  return `${p.brand} ${p.line}${p.variant ? ` · ${p.variant}` : ""}`;
}
