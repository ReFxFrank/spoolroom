/**
 * Pictures and catalog names for a set of hotends / plates, in two queries (server-only).
 */
import "server-only";
import type { DbLike } from "@/lib/inventory/db";
import { accessoryPictures } from "@/lib/pictures/service";
import type { PictureRef } from "@/lib/pictures/types";
import { accessoryCatalogItemsByRef } from "./catalog";
import type { AccessoryCatalogPick } from "./catalog-shared";

export interface AccessoryVisuals {
  pictures: ReadonlyMap<number, PictureRef>;
  catalog: ReadonlyMap<string, AccessoryCatalogPick>;
}

export function accessoryVisuals(db: DbLike, items: readonly ({ id: number; catalogRef: string | null } | null | undefined)[]): AccessoryVisuals {
  const list = items.filter((i): i is { id: number; catalogRef: string | null } => !!i);
  return {
    pictures: accessoryPictures(db, list),
    catalog: accessoryCatalogItemsByRef(db, list.map((i) => i.catalogRef).filter((r): r is string => !!r)),
  };
}
