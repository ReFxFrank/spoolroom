"use server";

import { eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { spools } from "@/db/schema/inventory";
import { actionFail, actionOk, type ActionState } from "@/components/forms/action-state";
import { getDb } from "@/db/client";
import { actorMemberId } from "@/lib/auth/actor";
import { requireSession } from "@/lib/auth/session";
import { InventoryError } from "@/lib/inventory/errors";
import {
  attachSpools,
  createPurchase,
  deletePurchaseIfEmpty,
  detachSpool,
  getPurchase,
  receivePurchase,
  updatePurchase,
} from "@/lib/inventory/purchases";
import { formDataToObject } from "@/lib/inventory/schemas";
import { rememberStickyDefaults } from "@/lib/inventory/settings";
import { getSpool } from "@/lib/inventory/spools";
import { failure, idFrom, refreshEverything } from "../locations/_lib/action-helpers";

const PURCHASE_FIELDS = [
  "vendor",
  "orderNumber",
  "orderedAt",
  "receivedAt",
  "subtotalCents",
  "shippingCents",
  "taxCents",
  "discountCents",
  "totalCents",
  "currency",
  "notes",
] as const;

/** The purchase fields from the form; blank strings clear optional values. */
function purchaseFields(formData: FormData): Record<(typeof PURCHASE_FIELDS)[number], string> {
  const raw = formDataToObject(formData);
  const out = {} as Record<(typeof PURCHASE_FIELDS)[number], string>;
  for (const key of PURCHASE_FIELDS) {
    const v = raw[key];
    out[key] = typeof v === "string" ? v : "";
  }
  return out;
}

export async function createPurchaseAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requireSession();
  let id: number;
  try {
    const db = getDb();
    const fields = purchaseFields(formData);
    id = db.transaction((tx) => {
      const purchase = createPurchase(tx, { ...fields, currency: fields.currency || undefined }, actorMemberId(session.actor));
      rememberStickyDefaults(tx, { vendor: purchase.vendor });
      return purchase.id;
    });
  } catch (e) {
    return failure(e, formData);
  }
  refreshEverything();
  redirect(`/purchases/${id}`);
}

export async function updatePurchaseAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = idFrom(formData, "id");
  if (!id) return actionFail("That purchase doesn't exist.");
  try {
    const fields = purchaseFields(formData);
    updatePurchase(getDb(), id, { ...fields, currency: fields.currency || undefined });
  } catch (e) {
    return failure(e, formData);
  }
  refreshEverything();
  redirect(`/purchases/${id}`);
}

export async function receivePurchaseAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = idFrom(formData, "id");
  if (!id) return actionFail("That purchase doesn't exist.");
  try {
    const n = receivePurchase(getDb(), id);
    const productIds = getDb().select({ productId: spools.productId }).from(spools).where(eq(spools.purchaseId, id)).all();
    refreshEverything({ receivedProductIds: n > 0 ? productIds.map((r) => r.productId) : [] });
    return actionOk(
      n === 0 ? "Marked received." : `Received ${n === 1 ? "1 spool" : `${n} spools`}. ${n === 1 ? "It's" : "They're"} now sealed.`,
    );
  } catch (e) {
    return failure(e);
  }
}

export async function attachSpoolsAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = idFrom(formData, "purchaseId");
  if (!id) return actionFail("That purchase doesn't exist.");
  const spoolIds = formData
    .getAll("spoolIds")
    .map((v) => (typeof v === "string" && /^\d{1,9}$/.test(v) ? Number(v) : NaN))
    .filter((n) => Number.isSafeInteger(n) && n > 0);
  if (spoolIds.length === 0) return actionFail("Pick at least one spool.");
  if (spoolIds.length > 500) return actionFail("Pick at most 500 spools at a time.");
  try {
    const n = attachSpools(getDb(), id, spoolIds);
    refreshEverything();
    return actionOk(`Added ${n === 1 ? "1 spool" : `${n} spools`} to this order.`);
  } catch (e) {
    return failure(e);
  }
}

export async function detachSpoolAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const purchaseId = idFrom(formData, "purchaseId");
  const spoolId = idFrom(formData, "spoolId");
  if (!purchaseId || !spoolId) return actionFail("That spool isn't on this order.");
  try {
    const db = getDb();
    const spool = getSpool(db, spoolId);
    if (!spool || spool.purchaseId !== purchaseId) throw new InventoryError("not_found", "That spool isn't on this order.");
    detachSpool(db, spoolId);
    refreshEverything();
    return actionOk(`${spool.code} removed from this order.`);
  } catch (e) {
    return failure(e);
  }
}

export async function deletePurchaseAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = idFrom(formData, "id");
  if (!id) return actionFail("That purchase doesn't exist.");
  try {
    const db = getDb();
    if (!getPurchase(db, id)) throw new InventoryError("not_found", "That purchase doesn't exist.");
    deletePurchaseIfEmpty(db, id);
  } catch (e) {
    return failure(e);
  }
  refreshEverything();
  redirect("/purchases");
}
