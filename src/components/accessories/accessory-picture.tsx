/**
 * A hotend's or build plate's picture: its own photo, else its catalog row's official picture,
 * else the drawing (surface / nozzle). Server-safe.
 */
import { ItemPicture, type ItemPictureSize } from "@/components/pictures/item-picture";
import { accessoryDrawing } from "@/components/pictures/specs";
import type { AccessoryKind, NozzleMaterial, PlateType } from "@/db/schema/accessories";
import { catalogTitle } from "@/lib/accessories/catalog-shared";
import type { AccessoryVisuals } from "@/lib/accessories/visuals";

export interface AccessoryLike {
  id: number;
  kind: AccessoryKind;
  title: string;
  plateType: PlateType | null;
  nozzleDiameterMm: number | null;
  nozzleMaterial: NozzleMaterial | null;
  catalogRef: string | null;
}

export function AccessoryPicture({ a, visuals, size = "sm", priority, className }: { a: AccessoryLike; visuals: AccessoryVisuals; size?: ItemPictureSize; priority?: boolean; className?: string }) {
  const catalog = a.catalogRef ? (visuals.catalog.get(a.catalogRef) ?? null) : null;
  return (
    <ItemPicture
      picture={visuals.pictures.get(a.id)}
      drawing={accessoryDrawing(a, catalog)}
      alt={catalog ? catalogTitle(catalog) : a.title}
      size={size}
      priority={priority}
      className={className}
    />
  );
}

/** "Bambu Lab Textured PEI Plate · P1 Series" for a catalog-linked item, else null. */
export function accessoryCatalogName(a: Pick<AccessoryLike, "catalogRef">, visuals: AccessoryVisuals): string | null {
  const c = a.catalogRef ? visuals.catalog.get(a.catalogRef) : undefined;
  return c ? catalogTitle(c) : null;
}
