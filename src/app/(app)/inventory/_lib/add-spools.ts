// Core of the "Add spools" form (/inventory/new), kept apart from the Server Action so it can be
// tested against a real database. The inventory services do the validation and the writes.
import "server-only";
import type { Spool } from "@/db/schema/inventory";
import { InventoryError } from "@/lib/inventory/errors";
import type { DbLike } from "@/lib/inventory/db";
import { getLocation } from "@/lib/inventory/locations";
import { createPurchase, getPurchase, listPurchases } from "@/lib/inventory/purchases";
import { rememberStickyDefaults } from "@/lib/inventory/settings";
import { createSpools } from "@/lib/inventory/spools";

/** Raw form fields (strings as typed). */
export type AddSpoolsFields = Partial<
  Record<
    | "productId"
    | "quantity"
    | "status"
    | "pricePaidCents"
    | "purchaseId"
    | "vendor"
    | "orderNumber"
    | "locationId"
    | "orderedAt"
    | "receivedAt"
    | "openedAt"
    | "batchNumber"
    | "notes",
    string
  >
>;

function trimmed(v: string | undefined): string {
  return typeof v === "string" ? v.trim() : "";
}

function positiveId(v: string | undefined): number | null {
  const t = trimmed(v);
  if (!/^\d{1,9}$/.test(t)) return null;
  const n = Number(t);
  return n > 0 ? n : null;
}

/**
 * Adds 1-100 spools of one product in one transaction.
 * - purchaseId "" = no purchase; "new" = find the vendor + order number (case-insensitive) or
 *   create that purchase; otherwise an existing purchase id.
 * - A spool put straight into an AMS slot or printer holder is "loaded", matching moveSpool.
 * - Only the date for the chosen status is stored: ordered -> orderedAt; otherwise receivedAt,
 *   plus openedAt for open / loaded.
 * - Remembers the vendor and the shelf for next time (an AMS slot is never remembered).
 */
export function addSpoolsFromForm(
  db: DbLike,
  f: AddSpoolsFields,
  now: Date = new Date(),
  actorMemberId: number | null = null,
): Spool[] {
  let status = trimmed(f.status) || "sealed";
  const locationId = positiveId(f.locationId);
  const location = locationId ? getLocation(db, locationId) : null;
  if (location && location.amsUnitId !== null && (status === "sealed" || status === "open")) status = "loaded";
  const ordered = status === "ordered";
  const opened = status === "open" || status === "loaded";
  const choice = trimmed(f.purchaseId);
  let vendorUsed: string | undefined;

  const created = db.transaction(
    (tx) => {
      let purchaseId: number | string | null = null;
      if (choice === "new") {
        const vendor = trimmed(f.vendor);
        if (!vendor) throw new InventoryError("invalid", "Enter who you bought it from.", "vendor");
        const orderNumber = trimmed(f.orderNumber) || null;
        const existing = orderNumber
          ? listPurchases(tx).find(
              (p) =>
                p.vendor.toLowerCase() === vendor.toLowerCase() &&
                (p.orderNumber ?? "").toLowerCase() === orderNumber.toLowerCase(),
            )
          : undefined;
        const purchase =
          existing ??
          createPurchase(tx, {
            vendor,
            orderNumber,
            orderedAt: ordered ? f.orderedAt : null,
            receivedAt: ordered ? null : f.receivedAt,
          }, actorMemberId);
        purchaseId = purchase.id;
        vendorUsed = purchase.vendor;
      } else if (choice) {
        purchaseId = choice;
        const id = positiveId(choice);
        vendorUsed = id ? getPurchase(tx, id)?.vendor : undefined;
      }

      return createSpools(
        tx,
        {
          productId: f.productId,
          quantity: f.quantity,
          status,
          pricePaidCents: f.pricePaidCents,
          purchaseId,
          locationId: f.locationId,
          orderedAt: ordered ? f.orderedAt : undefined,
          receivedAt: ordered ? undefined : f.receivedAt,
          openedAt: opened ? f.openedAt : undefined,
          batchNumber: f.batchNumber,
          notes: f.notes,
        },
        now,
        actorMemberId,
      );
    },
    { behavior: "immediate" },
  );

  rememberStickyDefaults(db, {
    vendor: vendorUsed,
    locationId: location ? (location.amsUnitId === null ? location.id : undefined) : null,
  });
  return created;
}
