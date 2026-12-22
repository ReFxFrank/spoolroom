// Maps the scan domain's resolution to the plain view the scan sheets render (see
// src/components/scan-flow/flow-types.ts). Server-only: it reads locations, brands and products.
import "server-only";
import { and, count, eq, inArray } from "drizzle-orm";
import { spools } from "@/db/schema/inventory";
import type {
  CatalogCandidateView,
  CatalogRepoint,
  CatalogScanView,
  ConfirmDefaultsView,
  KnownScanView,
  LearnPickerData,
  LocationChoice,
  OrderedSpoolView,
  OwnedCatalogProductView,
  ScannedPayload,
  ScanView,
} from "@/components/scan-flow/flow-types";
import { DEFAULT_NET_WEIGHT_G, findCatalogProduct } from "@/lib/catalog/materialize";
import { findCatalogByGtin } from "@/lib/catalog/query";
import type { CatalogFormat, CatalogGtinMatch } from "@/lib/catalog/types";
import type { DbLike } from "@/lib/inventory/db";
import { listBrands } from "@/lib/inventory/brands";
import { locationOptions } from "@/lib/inventory/locations";
import { listMaterials } from "@/lib/inventory/products";
import { MATERIAL_SUGGESTIONS } from "@/lib/inventory/product-search";
import { productPictures } from "@/lib/pictures/service";
import { orderedSpoolsOf, type ConfirmDefaults, type ScanResolution } from "@/lib/scan/resolve";
import type { SpoolListItem } from "@/lib/inventory/queries";
import { centsToInput, currencyUnit } from "@/app/(app)/inventory/_lib/currency";

/**
 * Shelves and boxes a scanned spool can go to. Printer slots (AMS trays, holders) are left out:
 * a slot holds one loaded spool, so a new box goes on a shelf and gets loaded from its page
 * (the receiving session follows the same rule).
 */
export function shelfChoices(db: DbLike): LocationChoice[] {
  return locationOptions(db)
    .filter((l) => l.type !== "ams_slot" && l.type !== "external_holder" && l.printerId === null)
    .map((l) => ({ id: l.id, label: l.label }));
}

/** Brands and materials for the learn sheet's manual form. */
export function learnPickerData(db: DbLike): LearnPickerData {
  const materials = new Map<string, string>();
  for (const m of [...listMaterials(db), ...MATERIAL_SUGGESTIONS]) {
    const key = m.toLowerCase();
    if (!materials.has(key)) materials.set(key, m);
  }
  return {
    brands: listBrands(db).map((b) => ({ id: b.id, name: b.name })),
    materials: [...materials.values()],
  };
}

function defaultsView(defaults: ConfirmDefaults, locations: LocationChoice[], lastPricePaidCents: number | null): ConfirmDefaultsView {
  const sticky = defaults.locationId;
  return {
    quantity: defaults.quantity,
    priceText: centsToInput(defaults.pricePaidCents),
    // The sticky location only when it is still offered (a shelf, not archived).
    locationId: sticky !== null && locations.some((l) => l.id === sticky) ? sticky : null,
    currency: defaults.currency,
    currencyUnit: currencyUnit(defaults.currency),
    lastPricePaidCents,
  };
}

/** One catalog match as the confirm sheet shows it. */
export function toCandidateView(m: CatalogGtinMatch): CatalogCandidateView {
  const item = m.item;
  return {
    catalogItemId: item.id,
    source: item.source,
    gtinSource: m.gtinSource,
    brandName: item.brandName,
    line: item.line,
    material: item.material,
    colorName: item.colorName,
    hex: item.hex,
    hexes: item.hexes,
    makerCode: item.makerCode,
    format: m.format,
    formatConflict: m.formatConflict,
    ...(m.markedBoth ? { markedBoth: true } : {}),
    // The same fallback materializeCatalogItem uses, so the sheet shows the weight that is saved.
    netWeightG: m.netWeightG ?? item.defaultNetWeightG ?? DEFAULT_NET_WEIGHT_G,
    diameterMm: item.diameterMm,
    inCatalog: item.productIds.length > 0,
  };
}

function orderedViews(list: SpoolListItem[]): OrderedSpoolView[] {
  return list.map((s) => ({
    id: s.id,
    code: s.code,
    orderedAt: s.orderedAt ? s.orderedAt.getTime() : null,
    pricePaidCents: s.pricePaidCents,
  }));
}

/** How many sealed spools there are of each product ("You have 2 sealed"). One query for all of them. */
export function sealedCounts(db: DbLike, productIds: readonly number[]): Map<number, number> {
  if (productIds.length === 0) return new Map();
  const rows = db
    .select({ id: spools.productId, n: count() })
    .from(spools)
    .where(and(inArray(spools.productId, [...productIds]), eq(spools.status, "sealed")))
    .groupBy(spools.productId)
    .all();
  return new Map(rows.map((r) => [r.id, r.n]));
}

/**
 * Catalog matches as the sheets show them, with the owner's product of each packaging the GTIN allows
 * (see findCatalogProduct) and its ordered spools, so "In your catalog" is shown for the packaging
 * actually selected and an order can be marked received.
 */
export function catalogCandidateViews(db: DbLike, matches: readonly CatalogGtinMatch[]): CatalogCandidateView[] {
  return matches.map((m) => {
    const view = toCandidateView(m);
    const owned: NonNullable<CatalogCandidateView["owned"]> = { spool: null, refill: null };
    const formats: CatalogFormat[] = m.format ? [m.format] : ["spool", "refill"];
    for (const f of formats) {
      const p = findCatalogProduct(db, m.item.id, f, m.netWeightG);
      if (p) owned[f] = { productId: p.id, archived: p.archivedAt !== null, orderedSpools: orderedViews(orderedSpoolsOf(db, p.id)) };
    }
    return { ...view, owned };
  });
}

/** The scan sheet also shows a product that is already there with its picture and its sealed spools. */
function withStock(db: DbLike, views: CatalogCandidateView[]): CatalogCandidateView[] {
  const ids = views.flatMap((v) => [v.owned?.spool?.productId, v.owned?.refill?.productId]).filter((id) => id !== undefined);
  if (ids.length === 0) return views;
  const sealed = sealedCounts(db, ids);
  const pictures = productPictures(db, ids);
  const add = (p: OwnedCatalogProductView | null) =>
    p && { ...p, sealed: sealed.get(p.productId) ?? 0, picture: pictures.get(p.productId) ?? null };
  return views.map((v) => (v.owned ? { ...v, owned: { spool: add(v.owned.spool), refill: add(v.owned.refill) } } : v));
}

function catalogView(db: DbLike, r: Extract<ScanResolution, { kind: "catalog" }>, payload: ScannedPayload): CatalogScanView {
  const locations = shelfChoices(db);
  return {
    kind: "catalog",
    payload,
    code: r.code,
    display: r.display,
    candidates: withStock(db, catalogCandidateViews(db, r.candidates)),
    defaults: defaultsView(r.defaults, locations, null),
    locations,
  };
}

/**
 * For a known code saved for one packaging of a catalog color whose GTIN doesn't name its
 * packaging (learned once from the catalog sheet's Spool/Refill switch): that catalog color on the
 * catalog sheet with the other packaging selected, so a box of the other packaging is fixed with
 * one tap instead of a trip through the picker. Null for any other code.
 */
function packagingSwitchView(
  db: DbLike,
  r: Extract<ScanResolution, { kind: "known" }>,
  payload: ScannedPayload,
  locations: LocationChoice[],
): (CatalogScanView & { repoint: CatalogRepoint }) | null {
  const fromFormat = r.product.format;
  if (fromFormat !== "spool" && fromFormat !== "refill") return null;
  const match = findCatalogByGtin(db, r.code).find(
    (m) => m.format === null && !m.formatConflict && findCatalogProduct(db, m.item.id, fromFormat, m.netWeightG)?.id === r.product.id,
  );
  if (!match) return null;
  const packFormat: CatalogFormat = fromFormat === "spool" ? "refill" : "spool";
  return {
    kind: "catalog",
    payload,
    code: r.code,
    display: r.display,
    candidates: withStock(db, catalogCandidateViews(db, [match])),
    // The price was the other packaging's: leave it blank.
    defaults: defaultsView({ ...r.defaults, pricePaidCents: null }, locations, null),
    locations,
    repoint: { barcodeId: r.barcode.id, fromProductLabel: r.product.label, fromFormat, packFormat },
  };
}

function knownView(db: DbLike, r: Extract<ScanResolution, { kind: "known" }>, payload: ScannedPayload): KnownScanView {
  const locations = shelfChoices(db);
  const packagingSwitch = r.needsConfirmation ? null : packagingSwitchView(db, r, payload, locations);
  return {
    kind: "known",
    payload,
    code: r.code,
    display: r.display,
    product: {
      id: r.product.id,
      label: r.product.label,
      brandName: r.product.brandName,
      line: r.product.line,
      material: r.product.material,
      colorName: r.product.colorName,
      storeHex: r.product.storeHex,
      colorHexes: r.product.colorHexes,
      netWeightG: r.product.netWeightG,
      format: r.product.format,
      archived: r.product.archived,
      picture: productPictures(db, [r.product.id]).get(r.product.id) ?? null,
    },
    barcodeId: r.barcode.id,
    needsConfirmation: r.needsConfirmation,
    orderedSpools: orderedViews(r.orderedSpools),
    sealed: sealedCounts(db, [r.product.id]).get(r.product.id) ?? 0,
    defaults: defaultsView(r.defaults, locations, r.lastPricePaidCents),
    locations,
    ...(packagingSwitch ? { packagingSwitch } : {}),
  };
}

/** The client view of one resolution. `payload` is echoed so learn / add act on exactly what was read. */
export function toScanView(db: DbLike, r: ScanResolution, payload: ScannedPayload): ScanView {
  switch (r.kind) {
    case "spool":
      return { kind: "spool", code: r.code };
    case "spool_not_found":
      return { kind: "spool_not_found", code: r.code };
    case "not_a_product":
      return { kind: "not_a_product", type: r.type, value: r.value };
    case "known":
      return knownView(db, r, payload);
    case "catalog":
      return catalogView(db, r, payload);
    case "unknown":
      return {
        kind: "unknown",
        payload,
        code: r.code,
        display: r.display,
        invalidCheckDigit: r.invalidCheckDigit,
        brandGuess: r.brandGuess,
        prefixCandidate: r.prefixCandidate,
        suggestions: r.suggestions,
        picker: learnPickerData(db),
      };
  }
}
