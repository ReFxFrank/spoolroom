"use server";

import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { InventoryError } from "@/lib/inventory/errors";
import { formDataToObject } from "@/lib/inventory/schemas";
import { updateSpool } from "@/lib/inventory/spools";
import { failureState, formId, refreshInventoryViews, type NavigatingActionState } from "../../_lib/action-helpers";

const EDITABLE = [
  "productId",
  "pricePaidCents",
  "purchaseId",
  "batchNumber",
  "notes",
  "orderedAt",
  "receivedAt",
  "openedAt",
  "emptiedAt",
  "driedAt",
] as const;

/** Saves the edit form: only fields present in the form change; a blank field clears its value. */
export async function updateSpoolAction(
  _prev: NavigatingActionState,
  formData: FormData,
): Promise<NavigatingActionState> {
  await requireSession();
  try {
    const id = formId(formData, "spoolId");
    if (id === null) throw new InventoryError("not_found", "That spool doesn't exist.");
    const raw = formDataToObject(formData);
    const input: Record<string, string> = {};
    for (const key of EDITABLE) {
      const v = raw[key];
      if (typeof v === "string") input[key] = v;
    }
    const spool = updateSpool(getDb(), id, input);
    refreshInventoryViews();
    return { ok: true, message: `Saved ${spool.code}`, redirectTo: `/inventory/${spool.code}` };
  } catch (error) {
    return failureState(error, formData);
  }
}
