"use server";

import { getDb } from "@/db/client";
import { actionFail, actionOk } from "@/components/forms/action-state";
import type {
  LearnPickerState,
  ScannedPayload,
  ScanConfirmState,
  ScanResolveState,
  ScanSaveState,
} from "@/components/scan-flow/flow-types";
import { actorMemberId } from "@/lib/auth/actor";
import { requireSession } from "@/lib/auth/session";
import { materializeCatalogItem } from "@/lib/catalog/materialize";
import { InventoryError, isInventoryError } from "@/lib/inventory/errors";
import { labelOrigin } from "@/lib/labels/data";
import { createProduct } from "@/lib/inventory/products";
import { formDataToObject } from "@/lib/inventory/schemas";
import { confirmBarcode, learnableCode, tryLearnBarcode } from "@/lib/scan/barcodes";
import { productWithBrand } from "@/lib/scan/lookup";
import { learnBrandPrefix } from "@/lib/scan/prefixes";
import { resolveScan } from "@/lib/scan/resolve";
import { failureState, formId, refreshInventoryViews } from "../inventory/_lib/action-helpers";
import { addCatalogScannedSpools, addScannedSpools, receiveScannedSpools } from "./_lib/quick-add";
import { learnPickerData, toScanView } from "./_lib/views";

/*
 * The scan flow's Server Actions. The global scan handler (src/components/scan-flow) calls them
 * directly with a FormData it builds, using the (prevState, formData) shape every action here
 * follows. Each one checks the session first: the shell that hosts the handler is static.
 */

const SOURCES = ["camera", "manual", "wedge"] as const;

function str(formData: FormData, key: string): string {
  const v = formData.get(key);
  return typeof v === "string" ? v : "";
}

function payloadFrom(formData: FormData): ScannedPayload {
  const source = str(formData, "source");
  const format = str(formData, "format").trim();
  return {
    raw: str(formData, "raw"),
    format: format && format.toLowerCase() !== "unknown" ? format.slice(0, 40) : null,
    source: (SOURCES as readonly string[]).includes(source) ? (source as ScannedPayload["source"]) : "manual",
  };
}

/** The app origin for label URLs (APP_URL), never the request Host. */
function appOrigin(): string {
  try {
    return labelOrigin();
  } catch {
    return "";
  }
}

/** Keyboard-wedge reads only take the strict "S-0042" as a spool code (see classifyScan). */
function resolveOptions(payload: ScannedPayload) {
  return { appOrigin: appOrigin(), strictSpoolCodes: payload.source === "wedge" };
}

/**
 * Resolves one scanned or typed payload: spool label, known product (confirm sheet), unknown
 * code (learn sheet) or not a product. Stamps the barcode's lastSeenAt on a hit.
 */
export async function resolveScanAction(_prev: ScanResolveState, formData: FormData): Promise<ScanResolveState> {
  await requireSession();
  const payload = payloadFrom(formData);
  const db = getDb();
  try {
    const resolution = resolveScan(db, payload.raw, payload.format, resolveOptions(payload));
    return { ok: true, view: toScanView(db, resolution, payload) };
  } catch (error) {
    return failureState(error) as ScanResolveState;
  }
}

/** Optional positive grams from a form field ("750"); blank or invalid = null (the catalog default applies). */
function gramsFrom(formData: FormData, key: string): number | null {
  const v = str(formData, key).trim();
  if (!v) return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 && n <= 100_000 ? n : null;
}

/**
 * Learns the scanned code for a product, then resolves it again so the client goes straight to
 * the confirm sheet (and the next scan of this code is instant). The product is either an
 * existing one (`productId`), a catalog color picked in the cascade picker (`mode=catalog`:
 * catalogItemId, packFormat spool | refill, optional netWeightG; materialized here, idempotently),
 * or created here from the quick form (`mode=new`: brand name, optional line, material, color
 * name, optional hex, net weight; optional packFormat spool | refill, diameterMm and
 * bambuColorCode, which a label photo fills in; none of them is required). A code saved for another product comes
 * back as `conflict` unless `replace` is set. With `learnPrefix=1` the code's 7-digit prefix is
 * added to the product's brand when none of its prefixes covers it (never for Bambu Lab).
 */
export async function learnScanAction(_prev: ScanResolveState, formData: FormData): Promise<ScanResolveState> {
  await requireSession();
  const payload = payloadFrom(formData);
  const db = getDb();
  const replace = str(formData, "replace") === "1";
  let createdProductId: number | undefined;
  try {
    let productId: number | string = str(formData, "productId");
    const mode = str(formData, "mode");
    if (mode === "catalog") {
      const catalogItemId = formId(formData, "catalogItemId");
      if (!catalogItemId) throw new InventoryError("invalid", "Pick the color on the box.", "catalogItemId");
      // Materializing is idempotent: a second try (after a conflict, say) finds the same product.
      const product = materializeCatalogItem(db, {
        catalogItemId,
        format: str(formData, "packFormat") === "refill" ? "refill" : "spool",
        netWeightG: gramsFrom(formData, "netWeightG"),
      });
      if (product.archivedAt) {
        throw new InventoryError("invalid", "That product is archived. Unarchive it in the catalog, or pick another color.", "catalogItemId");
      }
      createdProductId = product.id;
      productId = product.id;
    } else if (mode === "new") {
      const f = formDataToObject(formData);
      // An existing brand is matched by name (case-insensitively), else created: any brand works.
      const brandName = typeof f.brandName === "string" ? f.brandName.trim() : "";
      let product;
      try {
        product = createProduct(db, {
          brandName: brandName || undefined,
          line: f.line,
          material: f.material,
          colorName: f.colorName,
          storeHex: f.storeHex,
          netWeightG: f.netWeightG,
          // From a label photo; blank for a hand-typed product (the schema then applies its defaults).
          format: (["spool", "refill"] as const).find((v) => v === str(formData, "packFormat")),
          diameterMm: f.diameterMm,
          bambuColorCode: f.bambuColorCode,
        });
      } catch (error) {
        // The schema only checks the brand once the other fields pass; report everything at once.
        if (!brandName && isInventoryError(error) && error.code === "invalid") {
          throw new InventoryError("invalid", "Check the highlighted fields.", undefined, {
            ...error.fieldErrors,
            brandName: "Brand is required.",
          });
        }
        throw error;
      }
      createdProductId = product.id;
      productId = product.id;
    }
    const result = tryLearnBarcode(db, {
      raw: payload.raw,
      format: payload.format,
      productId,
      source: payload.source === "camera" ? "learned" : "manual",
      replace,
    });
    if (result.outcome === "skipped") {
      if (createdProductId) refreshInventoryViews();
      return { ...actionFail(result.message, { raw: result.message }), createdProductId };
    }
    if (result.outcome === "conflict") {
      if (createdProductId) refreshInventoryViews();
      return {
        ...actionFail(result.message),
        conflict: { productLabel: result.existingProductLabel, productId: result.existingProductId },
        createdProductId,
      };
    }
    if (str(formData, "learnPrefix") === "1") {
      // Only a hint for preselecting the brand next time; never fails the learn.
      const found = productWithBrand(db, result.barcode.productId);
      if (found) {
        try {
          learnBrandPrefix(db, found.brand.id, learnableCode(payload.raw, payload.format));
        } catch {
          // A full or odd prefix list stays as it was.
        }
      }
    }
    const resolution = resolveScan(db, payload.raw, payload.format, resolveOptions(payload));
    refreshInventoryViews();
    return { ok: true, view: toScanView(db, resolution, payload), createdProductId };
  } catch (error) {
    if (createdProductId) refreshInventoryViews();
    const state = failureState(error, formData) as ScanResolveState;
    // The quick form names its brand field brandName; point a brand error there.
    if (isInventoryError(error) && state.fieldErrors?.brandId && !state.fieldErrors.brandName) {
      state.fieldErrors = { ...state.fieldErrors, brandName: state.fieldErrors.brandId };
    }
    return { ...state, createdProductId };
  }
}

/**
 * Products, brands and materials for the learn sheet when it opens from "No, it's something
 * else" on a seeded mapping (an unknown scan already carries them).
 */
export async function loadLearnPickerAction(_prev: LearnPickerState, _formData: FormData): Promise<LearnPickerState> {
  await requireSession();
  void _formData;
  try {
    return { ok: true, picker: learnPickerData(getDb()) };
  } catch (error) {
    return failureState(error);
  }
}

/** "Yes, that's it" for a seeded mapping nobody confirmed yet: verifies it. */
export async function confirmMappingAction(_prev: ScanConfirmState, formData: FormData): Promise<ScanConfirmState> {
  await requireSession();
  const id = Number(str(formData, "barcodeId"));
  try {
    confirmBarcode(getDb(), id);
    return actionOk();
  } catch (error) {
    return failureState(error);
  }
}

/** The confirm sheet's "Add spool(s)": new sealed spools, received today, on the chosen shelf. */
export async function addScannedSpoolsAction(_prev: ScanSaveState, formData: FormData): Promise<ScanSaveState> {
  const session = await requireSession();
  try {
    const f = formDataToObject(formData);
    const created = addScannedSpools(
      getDb(),
      {
        productId: f.productId,
        quantity: f.quantity,
        pricePaidCents: f.pricePaidCents,
        locationId: f.locationId,
        batchNumber: f.batchNumber,
      },
      new Date(),
      actorMemberId(session.actor),
    );
    refreshInventoryViews({ receivedProductIds: created.map((s) => s.productId) });
    return { ok: true, spoolIds: created.map((s) => s.id), codes: created.map((s) => s.code) };
  } catch (error) {
    return failureState(error, formData);
  }
}

/**
 * The catalog confirm sheet's Add: materialize the chosen catalog color, save the barcode
 * (verified) and add the spools, all in one transaction (see addCatalogScannedSpools). Fields:
 * raw, format, source (the scanned payload), catalogItemId, packFormat (used only when the GTIN
 * doesn't say), quantity, pricePaidCents, locationId, batchNumber.
 */
export async function addCatalogScanAction(_prev: ScanSaveState, formData: FormData): Promise<ScanSaveState> {
  const session = await requireSession();
  const payload = payloadFrom(formData);
  try {
    const f = formDataToObject(formData);
    const { spools } = addCatalogScannedSpools(getDb(), {
      raw: payload.raw,
      format: payload.format,
      catalogItemId: f.catalogItemId,
      packFormat: f.packFormat,
      receiveSpoolIds: f.receiveSpoolIds,
      repointBarcodeId: f.repointBarcodeId,
      bothPackagings: f.bothPackagings,
      quantity: f.quantity,
      pricePaidCents: f.pricePaidCents,
      locationId: f.locationId,
      batchNumber: f.batchNumber,
    }, new Date(), actorMemberId(session.actor));
    refreshInventoryViews({ receivedProductIds: spools.map((s) => s.productId) });
    return { ok: true, spoolIds: spools.map((s) => s.id), codes: spools.map((s) => s.code) };
  } catch (error) {
    return failureState(error, formData);
  }
}

/** "Mark received": the oldest ordered spools of the scanned product become sealed. */
export async function receiveScannedSpoolsAction(_prev: ScanSaveState, formData: FormData): Promise<ScanSaveState> {
  await requireSession();
  try {
    const f = formDataToObject(formData);
    const received = receiveScannedSpools(getDb(), {
      productId: f.productId,
      spoolIds: f.spoolIds,
      locationId: f.locationId,
    });
    refreshInventoryViews({ receivedProductIds: received.map((s) => s.productId) });
    return { ok: true, spoolIds: received.map((s) => s.id), codes: received.map((s) => s.code) };
  } catch (error) {
    return failureState(error, formData);
  }
}

