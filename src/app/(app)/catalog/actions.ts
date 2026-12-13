"use server";

/*
 * Catalog Server Actions (products and brands). Every action checks the session first, hands the
 * form to the inventory services (which validate again with the zod schemas and check that ids
 * exist), maps InventoryError to ActionState, revalidates and redirects where a flow ends.
 *
 * revalidatePath("/", "layout") refreshes every route: catalog changes show up in inventory,
 * home and the product picker too, and nothing here is cached, so the cost is one re-render.
 */

import { revalidatePath } from "next/cache";
import { afterStockChange } from "@/lib/alerts/hooks";
import { redirect } from "next/navigation";
import { actionFail, actionOk, formValues, type ActionState } from "@/components/forms/action-state";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import {
  archiveBrand,
  createBrand,
  deleteBrandIfUnused,
  unarchiveBrand,
  updateBrand,
} from "@/lib/inventory/brands";
import { isInventoryError, logUnexpectedError } from "@/lib/inventory/errors";
import {
  archiveProduct,
  createProduct,
  deleteProductIfUnused,
  duplicateProduct,
  MAX_STAPLE_GRAMS,
  setStaple,
  unarchiveProduct,
  updateProduct,
} from "@/lib/inventory/products";
import type { ProductInput, ProductUpdateInput } from "@/lib/inventory/schemas";
import { parseStapleDays, STAPLE_NO_LIMIT_MESSAGE } from "@/lib/shopping/logic";
import { formDataToObject } from "@/lib/inventory/schemas";
import {
  parsePositiveId,
  productFormFieldErrors,
  productFormToInput,
  returnToWithProduct,
} from "./_components/catalog-helpers";

const GENERIC_ERROR = "Something went wrong and nothing was saved. Try again.";

function failure(error: unknown, formData?: FormData, mapFields = (f?: Record<string, string>) => f): ActionState {
  const values = formData ? formValues(formData) : undefined;
  if (isInventoryError(error)) return actionFail(error.message, mapFields(error.fieldErrors), values);
  logUnexpectedError("catalog", error);
  return actionFail(GENERIC_ERROR, undefined, values);
}

function refreshAll() {
  afterStockChange();
  revalidatePath("/", "layout");
}

const notFound = (what: string) => actionFail(`That ${what} doesn't exist any more.`);

// ---------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------

/** Create (no `id`) or update (`id`) a product from the product form. */
export async function saveProductAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const obj = formDataToObject(formData);
  const id = obj.id ? parsePositiveId(obj.id) : null;
  if (obj.id && !id) return notFound("product");
  const { input, brandError } = productFormToInput(obj);
  if (brandError) return actionFail(brandError, { brandId: brandError }, formValues(formData));

  let destination: string;
  try {
    const db = getDb();
    if (id) {
      updateProduct(db, id, input as ProductUpdateInput);
      destination = `/catalog/${id}?saved=updated`;
    } else {
      const product = createProduct(db, input as ProductInput);
      destination = returnToWithProduct(obj.returnTo, product.id) ?? `/catalog/${product.id}?saved=created`;
    }
  } catch (error) {
    return failure(error, formData, productFormFieldErrors);
  }
  refreshAll();
  redirect(destination);
}

/** "Duplicate and change color": a new product with the same details and a new color. */
export async function duplicateProductAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = parsePositiveId(formData.get("id"));
  if (!id) return notFound("product");
  const obj = formDataToObject(formData);
  let newId: number;
  try {
    const copy = duplicateProduct(getDb(), id, {
      colorName: obj.colorName ?? "",
      storeHex: obj.storeHex ?? "",
      bambuColorCode: obj.bambuColorCode ?? "",
    });
    newId = copy.id;
  } catch (error) {
    return failure(error, formData);
  }
  refreshAll();
  redirect(`/catalog/${newId}?saved=duplicated`);
}

export async function archiveProductAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = parsePositiveId(formData.get("id"));
  if (!id) return notFound("product");
  try {
    archiveProduct(getDb(), id);
  } catch (error) {
    return failure(error);
  }
  refreshAll();
  return actionOk("Product archived. Its spools are kept.");
}

export async function unarchiveProductAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = parsePositiveId(formData.get("id"));
  if (!id) return notFound("product");
  try {
    unarchiveProduct(getDb(), id);
  } catch (error) {
    return failure(error);
  }
  refreshAll();
  return actionOk("Product restored");
}

/** True delete, refused by the service when any spool references the product. */
export async function deleteProductAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = parsePositiveId(formData.get("id"));
  if (!id) return notFound("product");
  try {
    deleteProductIfUnused(getDb(), id);
  } catch (error) {
    return failure(error);
  }
  refreshAll();
  redirect("/catalog?saved=deleted");
}

/**
 * Marks a product as a staple (`staple=1`) or not (`staple=0`). The rule editor sends both limits:
 * `minSealed` (blank or 0 = off) and `minGrams` (blank = off); at least one must be set. "Mark as
 * staple" sends neither (a new rule keeps 1 sealed). Open to members, like every staple edit.
 */
export async function setStapleAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = parsePositiveId(formData.get("id"));
  if (!id) return notFound("product");
  const staple = formData.get("staple") === "1";
  const opts: { minSealed?: number; minGrams?: number | null; minDays?: number | null } = {};
  if (staple && formData.has("minSealed")) {
    const raw = String(formData.get("minSealed") ?? "").trim();
    const minSealed = raw === "" ? 0 : Number(raw);
    if (!/^\d{1,3}$/.test(raw || "0") || !Number.isInteger(minSealed) || minSealed < 0 || minSealed > 100) {
      const message = "Use a whole number from 0 to 100 (0 = no sealed limit).";
      return actionFail(message, { minSealed: message }, formValues(formData));
    }
    opts.minSealed = minSealed;
  }
  if (staple && formData.has("minGrams")) {
    const raw = String(formData.get("minGrams") ?? "").trim().replace(/,/g, "").replace(/\s*g$/i, "");
    if (raw === "") opts.minGrams = null;
    else {
      const grams = /^\d{1,6}(\.\d+)?$/.test(raw) ? Number(raw) : NaN;
      if (!Number.isFinite(grams) || grams < 1 || grams > MAX_STAPLE_GRAMS) {
        const message = "Use grams from 1 to 100,000, or leave it blank.";
        return actionFail(message, { minGrams: message }, formValues(formData));
      }
      opts.minGrams = grams;
    }
  }
  if (staple && formData.has("minDays")) {
    const days = parseStapleDays(String(formData.get("minDays") ?? ""));
    if (!days.ok) return actionFail(days.message, { minDays: days.message }, formValues(formData));
    opts.minDays = days.minDays;
  }
  if (staple && opts.minSealed === 0 && opts.minGrams === null && (opts.minDays ?? null) === null) {
    const message = STAPLE_NO_LIMIT_MESSAGE;
    return actionFail(message, { minSealed: message, minGrams: message, minDays: message }, formValues(formData));
  }
  try {
    setStaple(getDb(), id, staple, opts);
  } catch (error) {
    return failure(error, formData);
  }
  refreshAll();
  return actionOk(staple ? "Saved as a staple" : "No longer a staple");
}

// ---------------------------------------------------------------------------
// Brands
// ---------------------------------------------------------------------------

/** Create (no `id`) or update (`id`) a brand. */
export async function saveBrandAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const obj = formDataToObject(formData);
  const id = obj.id ? parsePositiveId(obj.id) : null;
  if (obj.id && !id) return notFound("brand");
  const input = {
    name: obj.name ?? "",
    website: obj.website ?? "",
    defaultEmptySpoolWeightG: obj.defaultEmptySpoolWeightG ?? "",
    notes: obj.notes ?? "",
  };
  try {
    const db = getDb();
    if (id) updateBrand(db, id, input);
    else createBrand(db, input);
  } catch (error) {
    return failure(error, formData);
  }
  refreshAll();
  redirect(`/catalog/brands?saved=${id ? "updated" : "created"}`);
}

export async function archiveBrandAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = parsePositiveId(formData.get("id"));
  if (!id) return notFound("brand");
  try {
    archiveBrand(getDb(), id);
  } catch (error) {
    return failure(error);
  }
  refreshAll();
  return actionOk("Brand archived. Its products and spools are kept.");
}

export async function unarchiveBrandAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = parsePositiveId(formData.get("id"));
  if (!id) return notFound("brand");
  try {
    unarchiveBrand(getDb(), id);
  } catch (error) {
    return failure(error);
  }
  refreshAll();
  return actionOk("Brand restored");
}

/** True delete, refused by the service when any product references the brand. */
export async function deleteBrandAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = parsePositiveId(formData.get("id"));
  if (!id) return notFound("brand");
  try {
    deleteBrandIfUnused(getDb(), id);
  } catch (error) {
    return failure(error);
  }
  refreshAll();
  redirect("/catalog/brands?saved=deleted");
}
