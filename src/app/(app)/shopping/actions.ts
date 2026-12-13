"use server";

/*
 * Shopping list and the in-app alerts list (Phase 6). Everyday actions, open to every household
 * member (requireSession); a manual item records who added it (actorMemberId). Nothing here is
 * owner-only.
 */
import { refresh } from "next/cache";
import { actionFail, actionOk, formValues, type ActionState } from "@/components/forms/action-state";
import { getDb } from "@/db/client";
import { dismissAlert, markAlertsRead } from "@/lib/alerts/service";
import { actorMemberId } from "@/lib/auth/actor";
import { requireSession } from "@/lib/auth/session";
import { isInventoryError, logUnexpectedError } from "@/lib/inventory/errors";
import { formDataToObject } from "@/lib/inventory/schemas";
import {
  addManualItem,
  clearCheckedItems,
  removeShoppingItem,
  setShoppingItemChecked,
  updateShoppingItem,
} from "@/lib/shopping/service";

function failure(e: unknown, formData?: FormData): ActionState {
  const values = formData ? formValues(formData) : undefined;
  if (isInventoryError(e)) return actionFail(e.message, e.fieldErrors, values);
  logUnexpectedError("shopping", e);
  return actionFail("Something went wrong and nothing was saved. Try again.", undefined, values);
}

function itemId(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d{1,9}$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

const GONE = "That item isn't on the list any more. Reload the page.";

/** "Add to list": free text and/or a product, quantity, optional store link and note. */
export async function addShoppingItemAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requireSession();
  try {
    const f = formDataToObject(formData);
    const item = addManualItem(
      getDb(),
      { title: f.title, productId: f.productId, quantity: f.quantity, storeUrl: f.storeUrl, note: f.note },
      actorMemberId(session.actor),
    );
    refresh();
    return actionOk(`Added ${item.title}`);
  } catch (e) {
    return failure(e, formData);
  }
}

/** Edit a manual item (name, quantity, link, note) or an automatic item's quantity / note. */
export async function updateShoppingItemAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = itemId(formData.get("id"));
  if (!id) return actionFail(GONE);
  try {
    const f = formDataToObject(formData);
    const input: Record<string, unknown> = {};
    for (const key of ["title", "quantity", "storeUrl", "note"] as const) if (formData.has(key)) input[key] = f[key];
    updateShoppingItem(getDb(), id, input);
    refresh();
    return actionOk("Saved");
  } catch (e) {
    return failure(e, formData);
  }
}

export async function setShoppingQuantityAction(input: { id: number; quantity: number }): Promise<ActionState> {
  await requireSession();
  const id = itemId(input?.id);
  if (!id) return actionFail(GONE);
  try {
    updateShoppingItem(getDb(), id, { quantity: input.quantity });
    refresh();
    return actionOk();
  } catch (e) {
    return failure(e);
  }
}

export async function setShoppingCheckedAction(input: { id: number; checked: boolean }): Promise<ActionState> {
  const session = await requireSession();
  const id = itemId(input?.id);
  if (!id) return actionFail(GONE);
  try {
    setShoppingItemChecked(getDb(), id, input.checked === true, actorMemberId(session.actor));
    refresh();
    return actionOk();
  } catch (e) {
    return failure(e);
  }
}

export async function removeShoppingItemAction(input: { id: number }): Promise<ActionState> {
  await requireSession();
  const id = itemId(input?.id);
  if (!id) return actionFail(GONE);
  try {
    removeShoppingItem(getDb(), id);
    refresh();
    return actionOk("Removed from the list");
  } catch (e) {
    return failure(e);
  }
}

export async function clearCheckedShoppingAction(): Promise<ActionState> {
  await requireSession();
  try {
    const n = clearCheckedItems(getDb());
    refresh();
    return actionOk(n === 0 ? "Nothing was ticked." : `Cleared ${n} ticked item${n === 1 ? "" : "s"}`);
  } catch (e) {
    return failure(e);
  }
}

/** Opening the Shopping screen marks the alerts as seen by this person (their badge goes away, nobody else's). */
export async function markAlertsReadAction(): Promise<{ ok: boolean; changed: number }> {
  const session = await requireSession();
  try {
    return { ok: true, changed: markAlertsRead(getDb(), actorMemberId(session.actor)) };
  } catch (e) {
    logUnexpectedError("alerts", e);
    return { ok: false, changed: 0 };
  }
}

export async function dismissAlertAction(input: { id: number }): Promise<ActionState> {
  await requireSession();
  const id = itemId(input?.id);
  if (!id) return actionFail("That alert is already gone. Reload the page.");
  try {
    dismissAlert(getDb(), id);
    refresh();
    return actionOk("Alert dismissed");
  } catch (e) {
    return failure(e);
  }
}
