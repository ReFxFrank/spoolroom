"use server";

/*
 * Catalog Server Actions for the cascade picker, the typeahead, materializing a catalog color and
 * the Settings > Catalogs screen. Every action checks the session first; reads validate their
 * input and return plain JSON. User data is never cached.
 */

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { actionFail, actionOk, type ActionState } from "@/components/forms/action-state";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { isInventoryError, logUnexpectedError } from "@/lib/inventory/errors";
import { linkProductToCatalog, materializeCatalogItem } from "./materialize";
import { listCatalogBrands, listCatalogColors, listCatalogLines, searchCatalog } from "./query";
import {
  getCatalogAvailability,
  isCatalogRefreshRunning,
  refreshCatalogs,
  type CatalogAvailability,
  type RefreshResult,
} from "./refresh";
import type { CatalogBrandOption, CatalogFormat, CatalogLineOption, CatalogPick } from "./types";

const text = (max: number) => z.string().trim().max(max);

const brandsInput = z.object({ q: text(120).optional() });
const linesInput = z.object({ brandName: text(120).min(1) });
const optionalId = z.number().int().positive().nullable().optional();
const colorsInput = z.object({
  brandName: text(120).min(1),
  line: text(120).nullable(),
  material: text(60).min(1),
  excludeProductId: optionalId,
});
const searchInput = z.object({
  q: text(200),
  opts: z
    .object({
      brandName: text(120).optional(),
      limit: z.number().int().min(1).max(200).optional(),
      excludeProductId: optionalId,
    })
    .optional(),
});
const materializeInput = z.object({
  catalogItemId: z.number().int().positive(),
  format: z.enum(["spool", "refill"]),
  netWeightG: z.number().positive().max(100_000).nullable().optional(),
});
const idField = z
  .string()
  .trim()
  .regex(/^\d{1,9}$/)
  .transform(Number)
  .refine((n) => n > 0);

/** Plain JSON copy (no Dates, no class instances) for the client. */
function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export async function catalogBrandsAction(q?: string): Promise<CatalogBrandOption[]> {
  await requireSession();
  const v = brandsInput.safeParse({ q });
  if (!v.success) return [];
  return plain(listCatalogBrands(getDb(), { q: v.data.q }));
}

export async function catalogLinesAction(brandName: string): Promise<CatalogLineOption[]> {
  await requireSession();
  const v = linesInput.safeParse({ brandName });
  if (!v.success) return [];
  return plain(listCatalogLines(getDb(), v.data.brandName));
}

/**
 * Colors of one brand + line + material. `excludeProductId` leaves that product out and shows the
 * catalog color it stands for instead (the product page's "Link to catalog").
 */
export async function catalogColorsAction(
  brandName: string,
  line: string | null,
  material: string,
  excludeProductId?: number | null,
): Promise<CatalogPick[]> {
  await requireSession();
  const v = colorsInput.safeParse({ brandName, line: line && line.trim() ? line : null, material, excludeProductId });
  if (!v.success) return [];
  return plain(
    listCatalogColors(getDb(), v.data.brandName, v.data.line, v.data.material, { excludeProductId: v.data.excludeProductId }),
  );
}

/**
 * Whether the picker has catalog data, and why not: the last refresh error, or the automatic
 * refresh being turned off. Called only when a picker step comes back empty.
 */
export async function catalogAvailabilityAction(): Promise<CatalogAvailability> {
  await requireSession();
  return plain(getCatalogAvailability(getDb()));
}

export async function catalogSearchAction(
  q: string,
  opts?: { brandName?: string; limit?: number; excludeProductId?: number | null },
): Promise<CatalogPick[]> {
  await requireSession();
  const v = searchInput.safeParse({ q, opts });
  if (!v.success) return [];
  return plain(searchCatalog(getDb(), v.data.q, v.data.opts ?? {}));
}

export async function materializeCatalogAction(input: {
  catalogItemId: number;
  format: CatalogFormat;
  netWeightG?: number | null;
}): Promise<{ ok: true; productId: number } | { ok: false; message: string }> {
  await requireSession();
  const v = materializeInput.safeParse(input);
  if (!v.success) return { ok: false, message: "Pick a color and spool or refill, then try again." };
  try {
    const product = materializeCatalogItem(getDb(), v.data);
    return { ok: true, productId: product.id };
  } catch (e) {
    if (isInventoryError(e)) return { ok: false, message: e.message };
    logUnexpectedError("catalog", e);
    return { ok: false, message: "Something went wrong and nothing was saved. Try again." };
  }
}

function formatAgo(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

/**
 * How long "Update now" waits for the refresh before answering "started". Server Actions run one
 * at a time per page, so a long await here would hold up every other action (a scan lookup, the
 * picker) until all downloads finish. The refresh keeps running in the background after this.
 */
const REFRESH_WAIT_MS = 4000;

/** Settings > Catalogs "Update now". Send force=1 to skip the 10-minute limit. */
export async function refreshCatalogsAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const force = formData.get("force") === "1";
  try {
    if (isCatalogRefreshRunning()) return actionOk("An update is already running. This page shows the result when it's done.");
    const running = refreshCatalogs(getDb(), { force });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const r = await Promise.race<RefreshResult | null>([
      running,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), REFRESH_WAIT_MS);
      }),
    ]);
    clearTimeout(timer);
    if (!r) {
      running.catch((e: unknown) => logUnexpectedError("catalog", e));
      return actionOk("Update started. It can take a minute; this page shows the result when it's done.");
    }
    revalidatePath("/settings", "layout");
    if (r.skipped === "throttled") {
      const last = Math.max(0, ...r.statuses.map((s) => s.checkedAt ?? 0));
      return actionOk(`Catalogs were checked a few minutes ago. Try again in ${formatAgo(last + 10 * 60_000 - Date.now())}.`);
    }
    if (r.errors.length) {
      return actionFail(`Couldn't update the catalogs, so they were left as they were. ${r.errors[0]}`);
    }
    if (!r.changed) return actionOk("Catalogs are up to date.");
    return actionOk(`Catalogs updated: ${r.counts.items.toLocaleString("en-US")} colors, ${r.counts.gtins.toLocaleString("en-US")} barcodes.`);
  } catch (e) {
    logUnexpectedError("catalog", e);
    return actionFail("Something went wrong while updating the catalogs. Nothing was changed.");
  }
}

/** Links one of the owner's products to a catalog color (fills only missing facts). Fields: productId, catalogItemId. */
export async function linkProductAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const productId = idField.safeParse(formData.get("productId") ?? "");
  const catalogItemId = idField.safeParse(formData.get("catalogItemId") ?? "");
  if (!productId.success || !catalogItemId.success) return actionFail("Pick a product and a catalog color.");
  try {
    linkProductToCatalog(getDb(), productId.data, catalogItemId.data);
    revalidatePath("/", "layout");
    return actionOk("Linked to the catalog. Missing details were filled in.");
  } catch (e) {
    if (isInventoryError(e)) return actionFail(e.message);
    logUnexpectedError("catalog", e);
    return actionFail("Something went wrong and nothing was saved. Try again.");
  }
}
