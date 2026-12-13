"use server";

/*
 * Settings › Drying: the "open too long" thresholds (SPOOLROOM's default for every type plus
 * per-type overrides). App-wide configuration, so owner-only (requireOwner, listed in
 * EXPECTED_OWNER_ONLY); household members see the values read-only.
 */

import { revalidatePath } from "next/cache";
import { actionFail, actionOk, formValues, type ActionState } from "@/components/forms/action-state";
import { getDb } from "@/db/client";
import { requireOwner } from "@/lib/auth/session";
import { isInventoryError, logUnexpectedError } from "@/lib/inventory/errors";
import { DRYING_DAYS_MAX, DRYING_DAYS_MIN, setDryingOpenDays } from "@/lib/inventory/settings";

const DAYS_MESSAGE = `Use whole days from ${DRYING_DAYS_MIN} to ${DRYING_DAYS_MAX}.`;

function days(raw: FormDataEntryValue | null): number | null {
  const t = typeof raw === "string" ? raw.trim() : "";
  if (!/^\d{1,3}$/.test(t)) return null;
  const n = Number(t);
  return n >= DRYING_DAYS_MIN && n <= DRYING_DAYS_MAX ? n : null;
}

/** Form: defaultDays, then repeated typeName / typeDays pairs (blank rows are skipped). */
export async function saveDryingSettingsAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireOwner();
  const values = formValues(formData);
  const defaultDays = days(formData.get("defaultDays"));
  if (defaultDays === null) return actionFail(DAYS_MESSAGE, { defaultDays: DAYS_MESSAGE }, values);
  const names = formData.getAll("typeName");
  const counts = formData.getAll("typeDays");
  const byType: Record<string, number> = {};
  for (let i = 0; i < names.length; i++) {
    const name = typeof names[i] === "string" ? (names[i] as string).trim() : "";
    const rawDays = counts[i] ?? null;
    if (!name && (typeof rawDays !== "string" || rawDays.trim() === "")) continue;
    if (!name) return actionFail("Pick a filament type for each row, or remove the row.", undefined, values);
    const n = days(rawDays);
    if (n === null) return actionFail(`${name}: ${DAYS_MESSAGE}`, undefined, values);
    byType[name.slice(0, 80)] = n;
  }
  try {
    setDryingOpenDays(getDb(), { defaultDays, byType });
  } catch (e) {
    if (isInventoryError(e)) return actionFail(e.message, e.fieldErrors, values);
    logUnexpectedError("drying-settings", e);
    return actionFail("Something went wrong and nothing was saved. Try again.", undefined, values);
  }
  revalidatePath("/", "layout");
  return actionOk("Drying settings saved");
}
