"use server";

/*
 * Any-brand staples (staple groups): create, change and remove a rule per filament type + color.
 * Open to household members like product staples (session only). Every write re-runs the alert
 * evaluator (shopping list + alerts) and refreshes every route.
 */

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionFail, actionOk, formValues, type ActionState } from "@/components/forms/action-state";
import { getDb } from "@/db/client";
import { afterStockChange } from "@/lib/alerts/hooks";
import { requireSession } from "@/lib/auth/session";
import { isInventoryError, logUnexpectedError } from "@/lib/inventory/errors";
import { createStapleGroup, deleteStapleGroup, updateStapleGroup } from "@/lib/inventory/staple-groups";
import { parseStapleLimits } from "@/lib/shopping/logic";

const GENERIC_ERROR = "Something went wrong and nothing was saved. Try again.";

function positiveId(value: FormDataEntryValue | null): number | null {
  const s = typeof value === "string" ? value.trim() : "";
  if (!/^\d{1,9}$/.test(s)) return null;
  const n = Number(s);
  return n > 0 ? n : null;
}

function failure(error: unknown, formData: FormData): ActionState {
  if (isInventoryError(error)) return actionFail(error.message, error.fieldErrors, formValues(formData));
  logUnexpectedError("staple-groups", error);
  return actionFail(GENERIC_ERROR, undefined, formValues(formData));
}

function limitsFrom(formData: FormData): { limits: { minSealed: number; minGrams: number | null; minDays: number | null } } | { fail: ActionState } {
  const parsed = parseStapleLimits(
    String(formData.get("minSealed") ?? ""),
    String(formData.get("minGrams") ?? ""),
    String(formData.get("minDays") ?? ""),
  );
  if (parsed.ok) return { limits: { minSealed: parsed.minSealed, minGrams: parsed.minGrams, minDays: parsed.minDays } };
  const fields =
    parsed.field === "both" ? { minSealed: parsed.message, minGrams: parsed.message, minDays: parsed.message } : { [parsed.field]: parsed.message };
  return { fail: actionFail(parsed.message, fields, formValues(formData)) };
}

function refreshAll() {
  afterStockChange();
  revalidatePath("/", "layout");
}

/**
 * Creates a rule. From a product page: `productId` (its type + color). From the new-rule screen:
 * `choice` = "<typeKey>|<colorKey>" from the list of types and colors in use; that screen also
 * sends `next=group` to land on the new rule's page.
 */
export async function createStapleGroupAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const parsed = limitsFrom(formData);
  if ("fail" in parsed) return parsed.fail;
  const { limits } = parsed;
  const productId = positiveId(formData.get("productId"));
  const choice = String(formData.get("choice") ?? "");
  let from: { productId: number } | { typeKey: string; colorKey: string };
  if (productId) from = { productId };
  else {
    const [typeKey, colorKey] = choice.split("|");
    if (!typeKey || !colorKey || choice.length > 500) {
      const message = "Pick a filament type and color.";
      return actionFail(message, { choice: message }, formValues(formData));
    }
    from = { typeKey, colorKey };
  }
  let id: number;
  try {
    id = createStapleGroup(getDb(), from, limits).id;
  } catch (error) {
    return failure(error, formData);
  }
  refreshAll();
  if (formData.get("next") === "group") redirect(`/staples/${id}?saved=created`);
  return actionOk("Saved: any brand counts now");
}

export async function updateStapleGroupAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = positiveId(formData.get("groupId"));
  if (!id) return actionFail("That rule doesn't exist any more.");
  const parsed = limitsFrom(formData);
  if ("fail" in parsed) return parsed.fail;
  const { limits } = parsed;
  try {
    updateStapleGroup(getDb(), id, limits);
  } catch (error) {
    return failure(error, formData);
  }
  refreshAll();
  return actionOk("Rule saved");
}

/** Removes a rule. `next=home` (its own page) goes back Home afterwards; elsewhere it stays. */
export async function removeStapleGroupAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = positiveId(formData.get("groupId"));
  if (!id) return actionFail("That rule doesn't exist any more.");
  try {
    deleteStapleGroup(getDb(), id);
  } catch (error) {
    return failure(error, formData);
  }
  refreshAll();
  if (formData.get("next") === "home") redirect("/");
  return actionOk("Any-brand rule removed");
}
