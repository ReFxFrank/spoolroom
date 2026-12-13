// Shared plumbing for the inventory Server Actions (not itself a "use server" module).
import "server-only";
import { revalidatePath } from "next/cache";
import { actionFail, formValues, type ActionState } from "@/components/forms/action-state";
import { afterStockChange } from "@/lib/alerts/hooks";
import { isInventoryError, logUnexpectedError } from "@/lib/inventory/errors";

/** ActionState plus a destination the client navigates to after showing its toast. */
export type NavigatingActionState = ActionState & { redirectTo?: string };

/** Maps a thrown error to ActionState: InventoryError messages are written for the owner; anything else is a bug. */
export function failureState(error: unknown, formData?: FormData): ActionState {
  const values = formData ? formValues(formData) : undefined;
  if (isInventoryError(error)) return actionFail(error.message, error.fieldErrors, values);
  // No form values or SQL parameters in the log: they may hold notes the owner typed.
  logUnexpectedError("inventory", error);
  return actionFail("Something went wrong and nothing was saved. Try again.", undefined, values);
}

/**
 * Re-renders the current route with fresh data and drops every other page from the client
 * router cache (home summary, catalog stock counts and the list all change with a spool).
 * Nothing in the app caches inventory data, so this only affects rendered pages.
 */
export function refreshInventoryViews(options: { receivedProductIds?: readonly number[] } = {}): void {
  // Shopping list and alerts follow every stock change in the same request (Phase 6).
  afterStockChange(options);
  revalidatePath("/", "layout");
}

/** String value of a form field, trimmed; "" when missing. */
export function formString(formData: FormData, key: string): string {
  const v = formData.get(key);
  return typeof v === "string" ? v.trim() : "";
}

/** Positive integer id from a form field, or null. The services still check the row exists. */
export function formId(formData: FormData, key: string): number | null {
  const v = formString(formData, key);
  if (!/^\d{1,9}$/.test(v)) return null;
  const n = Number(v);
  return n > 0 ? n : null;
}
