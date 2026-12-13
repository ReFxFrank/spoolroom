"use server";

// Hotends and build plates. Everyday actions, open to every household member (requireSession);
// writers record who did it (actorMemberId). Nothing here is owner-only.
import { redirect } from "next/navigation";
import { actionFail, actionOk, type ActionState } from "@/components/forms/action-state";
import { getDb } from "@/db/client";
import { actorMemberId } from "@/lib/auth/actor";
import { requireSession } from "@/lib/auth/session";
import { dismissNozzleCheck } from "@/lib/accessories/nozzle";
import {
  archiveAccessory,
  createAccessories,
  installAccessory,
  removeAccessory,
  setPrinterStartHours,
  setStockRule,
  unarchiveAccessory,
  updateAccessory,
} from "@/lib/accessories/service";
import { formDataToObject } from "@/lib/inventory/schemas";
import { failure, idFrom, refreshEverything } from "../locations/_lib/action-helpers";

/** Where a form may send the owner back to (never an arbitrary URL). */
function returnPath(formData: FormData, fallback: string): string {
  const v = formData.get("returnTo");
  return v === "/printers" || v === "/accessories" || v === "/maintenance" ? v : fallback;
}

export async function createAccessoryAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requireSession();
  const raw = formDataToObject(formData, ["fitsModels"]);
  try {
    createAccessories(getDb(), raw, actorMemberId(session.actor));
  } catch (e) {
    return failure(e, formData);
  }
  refreshEverything();
  redirect(returnPath(formData, "/accessories"));
}

export async function updateAccessoryAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = idFrom(formData, "id");
  if (!id) return actionFail("That hotend or plate doesn't exist.");
  const raw = formDataToObject(formData, ["fitsModels"]);
  // An unchecked checkbox group sends nothing: no key means "fits every model".
  const input = { ...raw, fitsModels: raw.fitsModels ?? [] };
  delete (input as Record<string, unknown>).id;
  try {
    updateAccessory(getDb(), id, input);
  } catch (e) {
    return failure(e, formData);
  }
  refreshEverything();
  redirect(`/accessories/${id}`);
}

export async function installAccessoryAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requireSession();
  const raw = formDataToObject(formData);
  let message: string;
  try {
    const r = installAccessory(getDb(), raw, actorMemberId(session.actor));
    message = `${r.installed.title} is on ${r.installed.installedPrinterName ?? "the printer"}.${r.replaced ? ` ${r.replaced.title} went back to ${r.replaced.locationName ?? "stock"}.` : ""}`;
  } catch (e) {
    return failure(e, formData);
  }
  refreshEverything();
  if (formData.get("returnTo")) redirect(returnPath(formData, "/accessories"));
  return actionOk(message);
}

export async function removeAccessoryAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requireSession();
  try {
    const a = removeAccessory(getDb(), formDataToObject(formData), actorMemberId(session.actor));
    refreshEverything();
    return actionOk(`${a.title} is off the printer${a.locationName ? `, in ${a.locationName}` : ""}.`);
  } catch (e) {
    return failure(e, formData);
  }
}

export async function archiveAccessoryAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = idFrom(formData, "id");
  if (!id) return actionFail("That hotend or plate doesn't exist.");
  try {
    const a = archiveAccessory(getDb(), id);
    refreshEverything();
    return actionOk(`${a.title} archived. It's kept on record with its hours.`);
  } catch (e) {
    return failure(e);
  }
}

export async function unarchiveAccessoryAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = idFrom(formData, "id");
  if (!id) return actionFail("That hotend or plate doesn't exist.");
  try {
    const a = unarchiveAccessory(getDb(), id);
    refreshEverything();
    return actionOk(`${a.title} is back in stock.`);
  } catch (e) {
    return failure(e);
  }
}

export async function setStockRuleAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  try {
    const r = setStockRule(getDb(), formDataToObject(formData));
    refreshEverything();
    return actionOk(r.minInStock === null ? "Reorder alert turned off." : `You'll see an alert below ${r.minInStock} in stock.`);
  } catch (e) {
    return failure(e, formData);
  }
}

export async function setPrinterStartHoursAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  try {
    const h = setPrinterStartHours(getDb(), formDataToObject(formData));
    refreshEverything();
    return actionOk(`Hours before SPOOLROOM set to ${h} h.`);
  } catch (e) {
    return failure(e, formData);
  }
}

export async function dismissNozzleCheckAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const printerId = idFrom(formData, "printerId");
  if (!printerId) return actionFail("That printer doesn't exist.");
  try {
    dismissNozzleCheck(getDb(), printerId);
    refreshEverything();
    return actionOk("Kept as is. SPOOLROOM asks again if the printer reports another nozzle.");
  } catch (e) {
    return failure(e);
  }
}
