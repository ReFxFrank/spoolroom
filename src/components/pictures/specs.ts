/**
 * Which drawing an item gets (pure, client-safe).
 */
import type { AccessoryKind, NozzleMaterial, PlateType } from "@/db/schema/accessories";
import type { SpoolStatus } from "@/db/schema/inventory";
import type { PlateSurface } from "@/db/schema/pictures";
import { surfaceForPlateType } from "@/lib/accessories/catalog-shared";
import { fillOf, finishFromName, type SpoolScene } from "@/components/studio/scene";
import type { DrawingSpec, FilamentSpec } from "./drawn";

export interface FilamentLike {
  storeHex: string | null;
  colorHexes: readonly string[] | null;
  format: "spool" | "refill" | "bulk";
  /** The more is known, the truer the picture: the finish by its name, how much is left on it. */
  line?: string | null;
  material?: string | null;
  modifiers?: readonly string[] | null;
  remainingG?: number | null;
  initialNetG?: number | null;
  status?: SpoolStatus;
}

/**
 * A filament product or one spool of it: its hexes (several for multi-color), else the store hex.
 * With grams it is as full as the spool is; a product without them is drawn full. A refill is a
 * bare coil until it is opened: to be used it has to be on a spool.
 */
export function filamentDrawing(p: FilamentLike): FilamentSpec {
  const hexes = p.colorHexes && p.colorHexes.length > 1 ? p.colorHexes : p.storeHex ? [p.storeHex] : (p.colorHexes ?? []);
  const spec: FilamentSpec = { kind: "filament", hexes, format: p.format };
  if (typeof p.remainingG === "number") spec.fill = fillOf(p.remainingG, p.initialNetG);
  if (p.line || p.material) spec.finish = finishFromName(p.line, p.material, ...(p.modifiers ?? []));
  if (p.format === "refill" && p.status && p.status !== "ordered" && p.status !== "sealed") spec.onSpool = true;
  return spec;
}

/** The same as a scene for StudioView, seen as `pose` says. */
export function filamentScene(spec: FilamentSpec, pose?: Pick<SpoolScene, "yaw" | "pitch" | "zoom" | "ty" | "ground">): SpoolScene {
  return { kind: "spool", hexes: spec.hexes, fill: spec.fill ?? 1, finish: spec.finish, bare: spec.format === "refill" && !spec.onSpool, ...pose };
}

/** A spool or product straight to its scene. */
export const spoolScene = (p: FilamentLike, pose?: Parameters<typeof filamentScene>[1]): SpoolScene => filamentScene(filamentDrawing(p), pose);

/** A hotend or plate; the catalog row's exact surface and high-flow flag win when there is one. */
export function accessoryDrawing(
  a: { kind: AccessoryKind; plateType: PlateType | null; nozzleDiameterMm: number | null; nozzleMaterial: NozzleMaterial | null },
  catalog?: { plateSurface: PlateSurface | null; highFlow: boolean } | null,
): DrawingSpec {
  if (a.kind === "hotend") return { kind: "hotend", diameterMm: a.nozzleDiameterMm, material: a.nozzleMaterial, highFlow: catalog?.highFlow ?? false };
  return { kind: "plate", surface: catalog?.plateSurface ?? surfaceForPlateType(a.plateType) };
}

/** Hexes to paint: every color for multi-color filaments, else the store hex. */
export function spoolSwatchHex(p: { storeHex: string | null; colorHexes: readonly string[] | null }): string | readonly string[] | null {
  const hexes = p.colorHexes ?? [];
  if (hexes.length > 1) return hexes;
  return p.storeHex ?? hexes[0] ?? null;
}
