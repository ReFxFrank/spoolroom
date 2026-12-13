"use server";

/*
 * "Try it with sample data": load a sample household into an empty SPOOLROOM and remove it again.
 * App-wide, so owner-only (requireOwner, listed in EXPECTED_OWNER_ONLY); members see a note.
 */

import { revalidatePath } from "next/cache";
import { actionFail, actionOk, type ActionState } from "@/components/forms/action-state";
import { getDb } from "@/db/client";
import { afterStockChange } from "@/lib/alerts/hooks";
import { requireOwner } from "@/lib/auth/session";
import { isInventoryError, logUnexpectedError } from "@/lib/inventory/errors";
import { loadSampleData, removeSampleData } from "@/lib/sample-data/service";

export async function loadSampleDataAction(): Promise<ActionState> {
  await requireOwner();
  try {
    const result = loadSampleData(getDb());
    // Staples and spare parts below their minimum get their shopping items now.
    if (result.status === "loaded") afterStockChange();
    revalidatePath("/", "layout");
    return actionOk(result.status === "loaded" ? "Sample data loaded." : "Sample data is already loaded.");
  } catch (e) {
    if (isInventoryError(e)) return actionFail(e.message);
    logUnexpectedError("sample-data-load", e);
    return actionFail("Something went wrong and nothing was loaded. Try again.");
  }
}

export async function removeSampleDataAction(): Promise<ActionState> {
  await requireOwner();
  try {
    const result = removeSampleData(getDb());
    if (result.status === "removed") afterStockChange();
    revalidatePath("/", "layout");
    return actionOk(result.status === "removed" ? "Sample data removed." : "There is no sample data to remove.");
  } catch (e) {
    if (isInventoryError(e)) return actionFail(e.message);
    logUnexpectedError("sample-data-remove", e);
    return actionFail("Something went wrong and nothing was removed. Try again.");
  }
}
