"use server";

import { getDb } from "@/db/client";
import { actorMemberId } from "@/lib/auth/actor";
import { requireSession } from "@/lib/auth/session";
import { formDataToObject } from "@/lib/inventory/schemas";
import { failureState, formId, refreshInventoryViews, type NavigatingActionState } from "../_lib/action-helpers";
import { addSpoolsFromForm, type AddSpoolsFields } from "../_lib/add-spools";

/**
 * Adds 1-100 spools of one product (/inventory/new), optionally linked to an existing or new
 * purchase. On success the client shows the toast and navigates: back to the purchase when the
 * form was opened from it and the spools joined it, else one spool opens its detail page and
 * several go back to the list (newest first).
 */
export async function addSpoolsAction(
  _prev: NavigatingActionState,
  formData: FormData,
): Promise<NavigatingActionState> {
  const session = await requireSession();
  try {
    const created = addSpoolsFromForm(
      getDb(),
      formDataToObject(formData) as AddSpoolsFields,
      new Date(),
      actorMemberId(session.actor),
    );
    refreshInventoryViews();
    const n = created.length;
    const firstCode = created[0].code;
    const lastCode = created[n - 1].code;
    const returnPurchaseId = formId(formData, "returnPurchaseId");
    const backToPurchase = returnPurchaseId !== null && created[0].purchaseId === returnPurchaseId;
    return {
      ok: true,
      message: n === 1 ? `Added ${firstCode}` : `Added ${n} spools (${firstCode} to ${lastCode})`,
      redirectTo: backToPurchase
        ? `/purchases/${returnPurchaseId}`
        : n === 1
          ? `/inventory/${firstCode}`
          : "/inventory",
    };
  } catch (error) {
    return failureState(error, formData);
  }
}
