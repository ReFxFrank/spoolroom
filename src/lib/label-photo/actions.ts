"use server";

/*
 * Label photo Server Actions (Phase 4): the status for Settings and the photo button, and the
 * Settings form. Every action checks the session first; changing the settings (on/off and the
 * monthly cap) is owner-only (requireOwner), while household members may read labels and see the status. Reading a photo is not an action: it is
 * POST /api/label-photo (src/app/api/label-photo/route.ts), because Next runs a page's Server
 * Actions one at a time and a slow read would block the page (see src/lib/label-photo/upload.ts).
 */

import { revalidatePath } from "next/cache";
import { actionFail, actionOk, formValues, type ActionState } from "@/components/forms/action-state";
import { getDb } from "@/db/client";
import { requireOwner, requireSession } from "@/lib/auth/session";
import { isInventoryError, logUnexpectedError } from "@/lib/inventory/errors";
import { setLabelPhotoSettings } from "@/lib/inventory/settings";
import { isLabelPhotoConfigured } from "./client";
import { labelPhotoStatus } from "./service";
import type { LabelPhotoStatus } from "./types";

/** Plain JSON copy for the client. */
function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Configured / on / cap / month-to-date spend, for Settings and the photo button. */
export async function labelPhotoStatusAction(): Promise<LabelPhotoStatus> {
  await requireSession();
  return plain(labelPhotoStatus(getDb(), isLabelPhotoConfigured()));
}

/** Settings form: "enabled" (checkbox) and "capDollars" (1 to 500). Owner only. */
export async function updateLabelPhotoSettingsAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireOwner();
  try {
    const enabled = formData.get("enabled");
    const capDollars = formData.get("capDollars");
    setLabelPhotoSettings(getDb(), {
      enabled: typeof enabled === "string" ? enabled : "",
      capDollars: typeof capDollars === "string" ? capDollars : "",
    });
  } catch (e) {
    if (isInventoryError(e)) return actionFail(e.message, e.fieldErrors, formValues(formData));
    logUnexpectedError("label-photo", e);
    return actionFail("Something went wrong and nothing was saved. Try again.", undefined, formValues(formData));
  }
  revalidatePath("/settings");
  return actionOk("Label photo settings saved");
}
