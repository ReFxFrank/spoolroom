// Shared plumbing for the Locations and Purchases Server Actions.
import "server-only";
import { revalidatePath } from "next/cache";
import { afterStockChange } from "@/lib/alerts/hooks";
import { unstable_rethrow } from "next/navigation";
import { actionFail, formValues, type ActionState } from "@/components/forms/action-state";
import { isInventoryError, logUnexpectedError } from "@/lib/inventory/errors";

/**
 * Maps a thrown error to ActionState. InventoryError messages are written for the owner and shown
 * as-is (with field errors); anything else is logged and replaced by a generic message. Next's
 * redirect / notFound signals are re-thrown untouched.
 */
export function failure(e: unknown, formData?: FormData): ActionState {
  unstable_rethrow(e);
  const values = formData ? formValues(formData) : undefined;
  if (isInventoryError(e)) return actionFail(e.message, e.fieldErrors, values);
  logUnexpectedError("locations", e);
  return actionFail("Something went wrong and nothing was changed. Try again.", undefined, values);
}

/** A positive integer id from a form field, or null. Services still check the row exists. */
export function idFrom(formData: FormData, key: string): number | null {
  const v = formData.get(key);
  if (typeof v !== "string") return null;
  const t = v.trim();
  if (!/^\d{1,9}$/.test(t)) return null;
  const n = Number(t);
  return n > 0 ? n : null;
}

/**
 * Nothing in SPOOLROOM is cached on the server, so invalidating every path is cheap. It updates the
 * page the action ran on and makes every other screen (inventory, spool detail, home) refetch
 * when visited, since a move or a receive changes several of them at once. Also brings the shopping
 * list and alerts up to date (Phase 6).
 */
export function refreshEverything(options: { receivedProductIds?: readonly number[] } = {}): void {
  afterStockChange(options);
  revalidatePath("/", "layout");
}
