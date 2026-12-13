"use server";

import type { ActionState } from "@/components/forms/action-state";
import { STATUS_LABEL } from "@/components/ui/status-pill";
import { getDb } from "@/db/client";
import { actorMemberId } from "@/lib/auth/actor";
import { requireSession } from "@/lib/auth/session";
import { formatGrams } from "@/lib/format";
import { InventoryError } from "@/lib/inventory/errors";
import { getLocation } from "@/lib/inventory/locations";
import { clearLabelPrinted } from "@/lib/labels/data";
import { markOrderedSpoolsReceived } from "@/lib/scan/receive";
import { spoolStatusSchema } from "@/lib/inventory/schemas";
import {
  changeSpoolStatus,
  getSpool,
  markDried,
  moveSpool,
  recordWeighIn,
  setRemainingManually,
} from "@/lib/inventory/spools";
import { failureState, formId, formString, refreshInventoryViews } from "../_lib/action-helpers";

export type WeighInActionState = ActionState & { warnings?: string[] };

function requireSpoolId(formData: FormData): number {
  const id = formId(formData, "spoolId");
  if (id === null) throw new InventoryError("not_found", "That spool doesn't exist.");
  return id;
}

/** Scale reading -> remaining grams. Optionally remembers the empty spool weight for the product or brand. */
export async function weighInAction(_prev: WeighInActionState, formData: FormData): Promise<WeighInActionState> {
  const session = await requireSession();
  try {
    const save = formString(formData, "saveEmptySpoolWeightTo");
    const result = recordWeighIn(getDb(), {
      spoolId: requireSpoolId(formData),
      grossG: formString(formData, "grossG"),
      emptySpoolG: formString(formData, "emptySpoolG"),
      saveEmptySpoolWeightTo: save === "product" || save === "brand" ? save : null,
      note: formString(formData, "note"),
    }, new Date(), actorMemberId(session.actor));
    refreshInventoryViews();
    return {
      ok: true,
      message: `Weigh-in saved: ${formatGrams(result.remainingG)} left`,
      warnings: result.warnings,
    };
  } catch (error) {
    return failureState(error, formData);
  }
}

/** One step along the status flow (the submit button carries `to`). */
export async function changeStatusAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requireSession();
  try {
    const parsed = spoolStatusSchema.safeParse(formString(formData, "to"));
    if (!parsed.success) throw new InventoryError("invalid", "Unknown status.", "status");
    const spool = changeSpoolStatus(getDb(), requireSpoolId(formData), parsed.data, new Date(), actorMemberId(session.actor));
    refreshInventoryViews();
    return { ok: true, message: `${spool.code} is now ${STATUS_LABEL[spool.status].toLowerCase()}` };
  } catch (error) {
    return failureState(error);
  }
}

/** Moves a spool to a location ("" = no location). Slots mark it loaded; leaving a slot marks it open. */
export async function moveSpoolAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  try {
    const db = getDb();
    const spoolId = requireSpoolId(formData);
    const raw = formString(formData, "locationId");
    const locationId = raw === "" ? null : formId(formData, "locationId");
    if (raw !== "" && locationId === null) throw new InventoryError("invalid", "Pick a location.", "locationId");
    const before = getSpool(db, spoolId);
    const spool = moveSpool(db, spoolId, locationId);
    refreshInventoryViews();

    const loc = locationId ? getLocation(db, locationId) : null;
    const parts = [loc ? `Moved to ${loc.name}` : "Location cleared"];
    if (before && before.status !== spool.status) parts.push(`marked ${STATUS_LABEL[spool.status].toLowerCase()}`);
    // moveSpool refuses an occupied printer slot, so there is never a second spool to mention.
    return { ok: true, message: parts.join(", ") };
  } catch (error) {
    return failureState(error, formData);
  }
}

export async function markDriedAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requireSession();
  try {
    const spool = markDried(getDb(), requireSpoolId(formData), new Date(), actorMemberId(session.actor));
    refreshInventoryViews();
    return { ok: true, message: `${spool.code} marked dried today` };
  } catch (error) {
    return failureState(error);
  }
}

/** "About 200 g left": sets remaining by hand and logs it. */
export async function setRemainingAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requireSession();
  try {
    const result = setRemainingManually(getDb(), {
      spoolId: requireSpoolId(formData),
      remainingG: formString(formData, "remainingG"),
      note: formString(formData, "note"),
    }, new Date(), actorMemberId(session.actor));
    refreshInventoryViews();
    return { ok: true, message: `Remaining set to ${formatGrams(result.remainingG)}` };
  } catch (error) {
    return failureState(error, formData);
  }
}

/** "Mark received" for an ordered spool (label quick actions): ordered -> sealed, received today. */
export async function markReceivedAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  try {
    const [spool] = markOrderedSpoolsReceived(getDb(), { spoolIds: [requireSpoolId(formData)] });
    refreshInventoryViews({ receivedProductIds: [spool.productId] });
    return { ok: true, message: `${spool.code} received and sealed` };
  } catch (error) {
    return failureState(error);
  }
}

/** Puts the spool back on the unlabeled list (the sticker got lost or misprinted). */
export async function clearLabelPrintedAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  try {
    clearLabelPrinted(getDb(), requireSpoolId(formData));
    refreshInventoryViews();
    return { ok: true, message: "Label cleared. The spool is back on the Print labels list." };
  } catch (error) {
    return failureState(error);
  }
}
