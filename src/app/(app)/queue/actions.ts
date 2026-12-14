"use server";

/*
 * Print queue (/queue) and "Add to queue" on the Prints screens. Everyday actions, open to every
 * household member (requireSession); a new item records who added it (actorMemberId), and so do the
 * Shopping list items "Add missing to Shopping list" files. Nothing here is owner-only.
 */
import { refresh } from "next/cache";
import { actionFail, actionOk, formValues, type ActionState } from "@/components/forms/action-state";
import { getDb } from "@/db/client";
import { actorMemberId } from "@/lib/auth/actor";
import { requireSession } from "@/lib/auth/session";
import { isInventoryError, logUnexpectedError } from "@/lib/inventory/errors";
import { formDataToObject } from "@/lib/inventory/schemas";
import { leftText, shoppingResultText } from "@/lib/print-queue/logic";
import {
  addMissingToShopping,
  addToQueue,
  clearPrintedItems,
  markQueueItemPrinted,
  moveQueueItem,
  printQueueItemAgain,
  removeQueueItem,
  updateQueueItem,
} from "@/lib/print-queue/service";

function failure(e: unknown, formData?: FormData): ActionState {
  const values = formData ? formValues(formData) : undefined;
  if (isInventoryError(e)) return actionFail(e.message, e.fieldErrors, values);
  logUnexpectedError("print queue", e);
  return actionFail("Something went wrong and nothing was saved. Try again.", undefined, values);
}

/** "Add to queue" for a model (its print-history key). */
export async function addToQueueAction(input: { key: string }): Promise<ActionState> {
  const session = await requireSession();
  try {
    const r = addToQueue(getDb(), { key: typeof input?.key === "string" ? input.key : "" }, actorMemberId(session.actor));
    refresh();
    return actionOk(r.merged ? `Already in the queue: ${r.item.name}, now ${leftText(r.left)}` : `Added to the queue: ${r.item.name}`);
  } catch (e) {
    return failure(e);
  }
}

/** The "Add a model" form on /queue: model, times to print, note. */
export async function addQueueModelAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requireSession();
  try {
    const f = formDataToObject(formData);
    const r = addToQueue(getDb(), { key: f.key ?? "", times: f.times, note: f.note }, actorMemberId(session.actor));
    refresh();
    return actionOk(r.merged ? `Already in the queue: ${r.item.name}, now ${leftText(r.left)}` : `Added to the queue: ${r.item.name}`);
  } catch (e) {
    return failure(e, formData);
  }
}

/** The item's edit form: times left to print, note, automatic counting. */
export async function updateQueueItemAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  try {
    const f = formDataToObject(formData);
    updateQueueItem(getDb(), f.id, { left: f.left, note: f.note ?? null, autoCount: formData.get("autoCount") === "on" });
    refresh();
    return actionOk("Saved");
  } catch (e) {
    return failure(e, formData);
  }
}

export async function markQueuePrintedAction(input: { id: number }): Promise<ActionState> {
  await requireSession();
  try {
    const r = markQueueItemPrinted(getDb(), input?.id);
    refresh();
    return actionOk(r.left === 0 ? `Printed: ${r.item.name}` : `${r.item.name}: ${leftText(r.left)}`);
  } catch (e) {
    return failure(e);
  }
}

export async function printQueueAgainAction(input: { id: number }): Promise<ActionState> {
  await requireSession();
  try {
    const item = printQueueItemAgain(getDb(), input?.id);
    refresh();
    return actionOk(`Back in the queue: ${item.name}`);
  } catch (e) {
    return failure(e);
  }
}

export async function moveQueueItemAction(input: { id: number; direction: "up" | "down" }): Promise<ActionState> {
  await requireSession();
  try {
    moveQueueItem(getDb(), input?.id, input?.direction === "up" ? "up" : "down");
    refresh();
    return actionOk();
  } catch (e) {
    return failure(e);
  }
}

export async function removeQueueItemAction(input: { id: number }): Promise<ActionState> {
  await requireSession();
  try {
    const row = removeQueueItem(getDb(), input?.id);
    refresh();
    return actionOk(`Removed from the queue: ${row.name}`);
  } catch (e) {
    return failure(e);
  }
}

export async function clearPrintedQueueAction(): Promise<ActionState> {
  await requireSession();
  try {
    const n = clearPrintedItems(getDb());
    refresh();
    return actionOk(n === 0 ? "Nothing printed to clear." : `Cleared ${n} printed item${n === 1 ? "" : "s"}`);
  } catch (e) {
    return failure(e);
  }
}

/** "Add missing to Shopping list": says what was added and what was already there. */
export async function addMissingToShoppingAction(): Promise<ActionState> {
  const session = await requireSession();
  try {
    const r = addMissingToShopping(getDb(), actorMemberId(session.actor));
    refresh();
    return actionOk(shoppingResultText(r));
  } catch (e) {
    return failure(e);
  }
}
