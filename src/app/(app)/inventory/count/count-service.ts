// Count mode's add, shared by the Server Action (actions.ts) and the offline write queue
// (src/lib/offline/server.ts). Not a "use server" module: it takes the db and checked input.
import "server-only";
import { eq } from "drizzle-orm";
import { products } from "@/db/schema/inventory";
import { getBrand } from "@/lib/inventory/brands";
import type { DbLike } from "@/lib/inventory/db";
import { isInventoryError } from "@/lib/inventory/errors";
import { getLocation } from "@/lib/inventory/locations";
import { locationPathMap } from "@/lib/inventory/queries";
import { rememberStickyDefaults } from "@/lib/inventory/settings";
import { createSpools, spoolsInLocation } from "@/lib/inventory/spools";
import type { FillLevel } from "@/lib/inventory/weights";
import { countStatus, shortProductLabel, type CountEntry } from "./count-logic";

export type CountAddResult = { ok: true; entry: CountEntry } | { ok: false; message: string; field?: string };

export interface CountAddInput {
  productId: number;
  quantity: number;
  fill: FillLevel;
  locationId: number | null;
}

/**
 * Adds counted spools: a printer slot takes one spool and only when empty; a full spool is sealed,
 * anything less open, a slot loaded. `now` is when the spools were counted (an offline add keeps
 * its own time). Domain refusals come back as { ok: false }; anything else throws.
 */
export function addCountedSpoolsCore(db: DbLike, input: CountAddInput, now: Date, actorMemberId: number | null): CountAddResult {
  const { productId, quantity, fill, locationId } = input;
  try {
    const location = locationId === null ? null : getLocation(db, locationId);
    if (locationId !== null && !location) {
      return { ok: false, message: "That location doesn't exist anymore.", field: "locationId" };
    }
    const inSlot = location?.amsUnitId != null;
    if (inSlot && location) {
      if (quantity > 1) {
        return { ok: false, message: `${location.name} holds one spool. Set the quantity to 1.`, field: "quantity" };
      }
      const occupant = spoolsInLocation(db, location.id)[0];
      if (occupant) {
        return { ok: false, message: `${occupant.code} is already in ${location.name}.`, field: "locationId" };
      }
    }

    const status = countStatus(fill, inSlot);
    // Starting inventory: the real received date and price are unknown, so neither is stored.
    const created = createSpools(db, { productId, quantity, status, fill, locationId }, now, actorMemberId);
    // The storage location is sticky between counting sessions ("No location" clears it); printer
    // slots are not, since each holds one spool.
    if (!inSlot) rememberStickyDefaults(db, { locationId: location?.id ?? null });

    const first = created[0];
    const product = db.select().from(products).where(eq(products.id, productId)).get();
    const brand = product ? getBrand(db, product.brandId) : null;
    const locationLabel = location ? (locationPathMap(db).get(location.id)?.label ?? location.name) : null;
    return {
      ok: true,
      entry: {
        key: String(first.id),
        spoolIds: created.map((s) => s.id),
        codes: created.map((s) => s.code),
        productId,
        shortLabel: product ? shortProductLabel(product) : "",
        brandName: brand?.name ?? "",
        colorName: product?.colorName ?? "",
        storeHex: product?.storeHex ?? null,
        colorHexes: product?.colorHexes ?? [],
        fill,
        status,
        locationLabel,
        createdAt: first.createdAt.getTime(),
      },
    };
  } catch (e) {
    if (isInventoryError(e)) return { ok: false, message: e.message, field: e.field };
    throw e;
  }
}
