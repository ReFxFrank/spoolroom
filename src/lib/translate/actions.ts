"use server";

/*
 * Translation switch (Settings > Label photos). Owner only (requireOwner); the label photo
 * switch, key and monthly cap also apply, this is just the separate on/off for print name
 * translation. Translating itself is not an action: the background worker does it.
 */

import { revalidatePath } from "next/cache";
import { actionFail, actionOk, formValues, type ActionState } from "@/components/forms/action-state";
import { getDb } from "@/db/client";
import { requireOwner } from "@/lib/auth/session";
import { logUnexpectedError } from "@/lib/inventory/errors";
import { setTranslateEnabled } from "@/lib/inventory/settings";

/** Settings form: "enabled" (checkbox). Owner only. */
export async function setTranslateEnabledAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireOwner();
  try {
    setTranslateEnabled(getDb(), formData.get("enabled") === "on");
  } catch (e) {
    logUnexpectedError("translate", e);
    return actionFail("Something went wrong and nothing was saved. Try again.", undefined, formValues(formData));
  }
  revalidatePath("/settings");
  revalidatePath("/prints");
  return actionOk("Translation setting saved");
}
