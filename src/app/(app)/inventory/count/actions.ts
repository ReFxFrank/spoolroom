"use server";

import { z } from "zod";
import { getDb } from "@/db/client";
import type { ActionState } from "@/components/forms/action-state";
import { actorMemberId } from "@/lib/auth/actor";
import { requireSession } from "@/lib/auth/session";
import { afterStockChange } from "@/lib/alerts/hooks";
import { getBrand } from "@/lib/inventory/brands";
import { isInventoryError } from "@/lib/inventory/errors";
import { buildProductSearchText, productLabel, type ProductPickerItem } from "@/lib/inventory/product-search";
import { createProduct } from "@/lib/inventory/products";
import { formDataToObject } from "@/lib/inventory/schemas";
import { removeJustCreatedSpools } from "@/lib/inventory/undo";
import { FILL_LEVELS } from "@/lib/inventory/weights";
import { addCountedSpoolsCore, type CountAddResult } from "./count-service";

export type { CountAddResult } from "./count-service";

/*
 * Starting inventory mode. These actions are called directly (not as <form action>) so the
 * screen keeps its selection between adds and nothing is reset by React's form handling.
 * The page's own state (session list, recent chips) lives on the client, so no route refresh
 * is needed after each add; the session list links to the spools, and every other screen reads
 * the database fresh when opened.
 */

export type CountUndoResult = { ok: true; codes: string[] } | { ok: false; message: string };
export type QuickProductState = ActionState & { item?: ProductPickerItem };

const addSchema = z.object({
  productId: z.number({ error: "Pick a product first." }).int().positive("Pick a product first."),
  quantity: z.number().int().min(1, "At least 1.").max(100, "At most 100 at a time."),
  fill: z.enum(FILL_LEVELS, { error: "Pick how full the spool is." }),
  locationId: z.number().int().positive().nullable(),
});

export async function addCountedSpools(input: unknown): Promise<CountAddResult> {
  const session = await requireSession();
  const parsed = addSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, message: issue?.message ?? "Check the form.", field: issue?.path[0]?.toString() };
  }
  const result = addCountedSpoolsCore(getDb(), parsed.data, new Date(), actorMemberId(session.actor));
  if (result.ok) afterStockChange();
  return result;
}

const undoSchema = z.array(z.number().int().positive()).min(1).max(100);

export async function undoCountedSpools(spoolIds: unknown): Promise<CountUndoResult> {
  await requireSession();
  const parsed = undoSchema.safeParse(spoolIds);
  if (!parsed.success) return { ok: false, message: "Nothing to undo." };
  try {
    const codes = removeJustCreatedSpools(getDb(), parsed.data);
    afterStockChange();
    return { ok: true, codes };
  } catch (e) {
    if (isInventoryError(e)) return { ok: false, message: e.message };
    throw e;
  }
}

/** Quick add from the counting screen: brand, material, color name, net weight, optional hex. */
export async function quickCreateProduct(formData: FormData): Promise<QuickProductState> {
  await requireSession();
  const raw = formDataToObject(formData);
  const values: Record<string, string> = {};
  for (const key of ["brandName", "material", "colorName", "netWeightG", "storeHex", "format", "line", "diameterMm", "bambuColorCode"]) {
    const v = raw[key];
    values[key] = typeof v === "string" ? v : "";
  }
  if (!values.brandName.trim()) {
    return { ok: false, message: "Check the highlighted fields.", fieldErrors: { brandName: "Brand is required." }, values };
  }
  const db = getDb();
  try {
    const product = createProduct(db, {
      brandName: values.brandName,
      material: values.material,
      colorName: values.colorName,
      netWeightG: values.netWeightG,
      storeHex: values.storeHex,
      // Optional (a label photo fills them in); blank keeps the schema defaults.
      format: values.format === "refill" || values.format === "spool" ? values.format : undefined,
      line: values.line,
      diameterMm: values.diameterMm,
      bambuColorCode: values.bambuColorCode,
    });
    const brandName = getBrand(db, product.brandId)?.name ?? values.brandName.trim();
    const item: ProductPickerItem = {
      id: product.id,
      label: productLabel({ brandName, line: product.line, material: product.material, colorName: product.colorName }),
      brandName,
      line: product.line,
      material: product.material,
      colorName: product.colorName,
      storeHex: product.storeHex,
      colorHexes: product.colorHexes,
      bambuColorCode: product.bambuColorCode,
      netWeightG: product.netWeightG,
      searchText: buildProductSearchText({
        brandName,
        line: product.line,
        material: product.material,
        modifiers: product.modifiers,
        colorName: product.colorName,
        bambuColorCode: product.bambuColorCode,
        bambuFilamentId: product.bambuFilamentId,
        storeHex: product.storeHex,
        netWeightG: product.netWeightG,
        format: product.format,
      }),
    };
    return { ok: true, message: `Added ${item.label}`, item };
  } catch (e) {
    if (isInventoryError(e)) {
      const fieldErrors = { ...e.fieldErrors };
      if (fieldErrors.brandId && !fieldErrors.brandName) fieldErrors.brandName = fieldErrors.brandId;
      return { ok: false, message: e.message, fieldErrors, values };
    }
    throw e;
  }
}

