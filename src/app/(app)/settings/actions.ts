"use server";

import { refresh } from "next/cache";
import { getDb } from "@/db/client";
import { actionFail, actionOk, formValues, type ActionState } from "@/components/forms/action-state";
import { requireSession } from "@/lib/auth/session";
import { isInventoryError, logUnexpectedError } from "@/lib/inventory/errors";
import { resetLabelNextCell, updateSettings } from "@/lib/inventory/settings";
import { deleteBarcode, updateBarcode } from "@/lib/scan/barcodes";

/** InventoryError -> ActionState with field errors; anything else is logged (without values) and reported generically. */
function failure(e: unknown, formData?: FormData): ActionState {
  const values = formData ? formValues(formData) : undefined;
  if (isInventoryError(e)) {
    const fieldErrors = e.fieldErrors ?? (e.field ? { [e.field]: e.message } : undefined);
    return actionFail(e.message, fieldErrors, values);
  }
  logUnexpectedError("settings", e);
  return actionFail("Something went wrong and nothing was saved. Try again.", undefined, values);
}

function formText(formData: FormData, key: string): string | undefined {
  const v = formData.get(key);
  return typeof v === "string" ? v : undefined;
}

/** Positive integer id from a form field, or null (the services still check the row exists). */
function formId(formData: FormData, key: string): number | null {
  const v = formText(formData, key)?.trim() ?? "";
  if (!/^\d{1,9}$/.test(v)) return null;
  const n = Number(v);
  return n > 0 ? n : null;
}

/** General settings: currency and default vendor. */
export async function saveGeneralSettings(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const currency = formData.get("currency");
  const vendor = formData.get("default_vendor");
  try {
    updateSettings(getDb(), {
      currency: typeof currency === "string" ? currency : undefined,
      default_vendor: typeof vendor === "string" ? vendor : undefined,
    });
  } catch (e) {
    if (isInventoryError(e)) {
      const fieldErrors = e.fieldErrors ?? (e.field ? { [e.field]: e.message } : undefined);
      return actionFail(e.message, fieldErrors, formValues(formData));
    }
    throw e;
  }
  refresh();
  return actionOk("Settings saved");
}

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

/**
 * Settings > Labels: the usual sheet and the printer calibration nudge (mm, rounded to 0.25 and
 * clamped to ±6 by the settings schema; +x moves the print right, +y moves it down).
 */
export async function saveLabelSettings(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  try {
    // Blank means 0; a typed minus sign (U+2212) counts as "-". The schema parses the rest.
    const mm = (key: string) => (formText(formData, key) ?? "").trim().replace(/−/g, "-").replace(",", ".") || "0";
    updateSettings(getDb(), {
      label_template: formText(formData, "label_template"),
      label_nudge_mm: { x: mm("label_nudge_x"), y: mm("label_nudge_y") },
    });
  } catch (e) {
    return failure(e, formData);
  }
  refresh();
  return actionOk("Label settings saved");
}

/** Forgets the partly used sheet, so the next print starts at label #1. */
export async function resetLabelNextCellAction(): Promise<ActionState> {
  await requireSession();
  try {
    resetLabelNextCell(getDb());
  } catch (e) {
    return failure(e);
  }
  refresh();
  return actionOk("The next print starts on a new sheet");
}

// ---------------------------------------------------------------------------
// Learned barcodes
// ---------------------------------------------------------------------------

/** Re-points a saved barcode to another product (it becomes a "manual" mapping). */
export async function changeBarcodeProductAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  try {
    const id = formId(formData, "barcodeId");
    if (id === null) return actionFail("That barcode doesn't exist.");
    const productId = formText(formData, "productId") ?? "";
    if (productId.trim() === "") return actionFail("Pick a product.", { productId: "Pick a product." }, formValues(formData));
    updateBarcode(getDb(), id, { productId });
  } catch (e) {
    return failure(e, formData);
  }
  refresh();
  return actionOk("Barcode updated");
}

/** Deletes a barcode mapping (never a spool). The next scan of that code is unknown again. */
export async function deleteBarcodeAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  try {
    const id = formId(formData, "barcodeId");
    if (id === null) return actionFail("That barcode doesn't exist.");
    deleteBarcode(getDb(), id);
  } catch (e) {
    return failure(e);
  }
  refresh();
  return actionOk("Barcode deleted");
}
