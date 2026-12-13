/**
 * Which drawing an item gets (pure, client-safe).
 */
import type { AccessoryKind, NozzleMaterial, PlateType } from "@/db/schema/accessories";
import type { PlateSurface } from "@/db/schema/pictures";
import { surfaceForPlateType } from "@/lib/accessories/catalog-shared";
import type { DrawingSpec } from "./drawn";

/** A filament product: its hexes (several for multi-color), else the store hex. */
export function filamentDrawing(p: { storeHex: string | null; colorHexes: readonly string[] | null; format: "spool" | "refill" | "bulk" }): DrawingSpec {
  const hexes = p.colorHexes && p.colorHexes.length > 1 ? p.colorHexes : p.storeHex ? [p.storeHex] : (p.colorHexes ?? []);
  return { kind: "filament", hexes, format: p.format };
}

/** A hotend or plate; the catalog row's exact surface and high-flow flag win when there is one. */
export function accessoryDrawing(
  a: { kind: AccessoryKind; plateType: PlateType | null; nozzleDiameterMm: number | null; nozzleMaterial: NozzleMaterial | null },
  catalog?: { plateSurface: PlateSurface | null; highFlow: boolean } | null,
): DrawingSpec {
  if (a.kind === "hotend") return { kind: "hotend", diameterMm: a.nozzleDiameterMm, material: a.nozzleMaterial, highFlow: catalog?.highFlow ?? false };
  return { kind: "plate", surface: catalog?.plateSurface ?? surfaceForPlateType(a.plateType) };
}
