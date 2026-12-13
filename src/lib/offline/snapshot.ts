// Builds the offline snapshot (see snapshot-types.ts). Server-only.
import "server-only";
import { eq } from "drizzle-orm";
import { brands, products, SPOOL_STATUSES } from "@/db/schema/inventory";
import type { Actor } from "@/lib/auth/actor";
import type { DbLike } from "@/lib/inventory/db";
import { locationOptions } from "@/lib/inventory/locations";
import { getOwnerDisplayName } from "@/lib/inventory/settings";
import { listSpools } from "@/lib/inventory/spools";
import { emptySpoolWeightSource } from "@/lib/inventory/weights";
import { offlineActorOf } from "./server";
import { userKeyOf, type OfflineSnapshot } from "./snapshot-types";

export function buildOfflineSnapshot(db: DbLike, actor: Actor, now: number): OfflineSnapshot {
  const empties = new Map<number, { grams: number | null; source: "product" | "brand" | null }>();
  for (const row of db
    .select({
      id: products.id,
      format: products.format,
      emptySpoolWeightG: products.emptySpoolWeightG,
      defaultEmptySpoolWeightG: brands.defaultEmptySpoolWeightG,
    })
    .from(products)
    .innerJoin(brands, eq(brands.id, products.brandId))
    .all()) {
    const source = emptySpoolWeightSource(
      { emptySpoolWeightG: row.emptySpoolWeightG, format: row.format },
      { defaultEmptySpoolWeightG: row.defaultEmptySpoolWeightG },
    );
    empties.set(row.id, {
      source,
      grams: source === "product" ? row.emptySpoolWeightG : source === "brand" ? row.defaultEmptySpoolWeightG : null,
    });
  }
  const spools = listSpools(db, { status: [...SPOOL_STATUSES] }).map((s) => {
    const empty = empties.get(s.productId) ?? { grams: null, source: null };
    return {
      id: s.id,
      code: s.code,
      status: s.status,
      brandName: s.brandName,
      productLabel: s.productLabel,
      colorName: s.colorName,
      storeHex: s.storeHex,
      colorHexes: s.colorHexes,
      remainingG: s.remainingG,
      initialNetG: s.initialNetG,
      locationId: s.locationId,
      locationLabel: s.locationLabel,
      emptySpoolG: empty.grams,
      emptySpoolSource: empty.source,
    };
  });
  const offlineActor = offlineActorOf(actor);
  return {
    version: 1,
    userKey: userKeyOf(offlineActor),
    actor: offlineActor,
    displayName: actor.kind === "member" ? actor.displayName : getOwnerDisplayName(db),
    at: now,
    spools,
    locations: locationOptions(db).map((l) => ({ id: l.id, label: l.label, printerId: l.printerId })),
  };
}
