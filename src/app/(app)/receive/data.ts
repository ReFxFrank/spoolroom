// Server-side helpers for the receiving screen (page and Server Actions). Not a "use server"
// module: plain functions that take the db, called after requireSession().
import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import { brands, products, purchases, spools } from "@/db/schema/inventory";
import type { DbLike } from "@/lib/inventory/db";
import { productLabel, type ProductPickerItem } from "@/lib/inventory/product-search";
import { lastPricePaidCents } from "@/lib/inventory/products";
import { selectSpoolItems, type SpoolListItem } from "@/lib/inventory/queries";
import { labelOrigin } from "@/lib/labels/data";
import { productPictures } from "@/lib/pictures/service";
import type { PictureRef } from "@/lib/pictures/types";
import type { ReceivingResult } from "@/lib/receiving/session";
import { displayBarcode } from "@/lib/scan/gtin";
import { productWithBrand, toPickerItem } from "@/lib/scan/lookup";
import type { LineProduct, OrderedSpoolRef, ProductInfo, ReceiveSummary } from "./receive-logic";

/** The app origin spool-label QR codes use, for telling labels from product codes. "" if unknown. */
export function scanAppOrigin(): string {
  try {
    return labelOrigin();
  } catch {
    return "";
  }
}

export function toLineProduct(
  item: ProductPickerItem,
  archived = false,
  extra: { picture?: PictureRef | null; format?: "spool" | "refill" | "bulk" } = {},
): LineProduct {
  return {
    id: item.id,
    label: item.label,
    brandName: item.brandName,
    line: item.line,
    material: item.material,
    colorName: item.colorName,
    storeHex: item.storeHex,
    colorHexes: item.colorHexes,
    netWeightG: item.netWeightG,
    ...(archived ? { archived: true } : {}),
    ...(extra.picture ? { picture: extra.picture } : {}),
    ...(extra.format ? { format: extra.format } : {}),
  };
}

/** Ordered spools with their purchase's vendor and order number, in the given order. */
export function toOrderedRefs(db: DbLike, items: readonly SpoolListItem[]): OrderedSpoolRef[] {
  const purchaseIds = [...new Set(items.map((s) => s.purchaseId).filter((id): id is number => id !== null))];
  const orders = new Map(
    (purchaseIds.length
      ? db
          .select({ id: purchases.id, vendor: purchases.vendor, orderNumber: purchases.orderNumber })
          .from(purchases)
          .where(inArray(purchases.id, purchaseIds))
          .all()
      : []
    ).map((p) => [p.id, p]),
  );
  return items.map((s) => {
    const order = s.purchaseId !== null ? orders.get(s.purchaseId) : undefined;
    return {
      id: s.id,
      code: s.code,
      purchaseId: s.purchaseId,
      vendor: order?.vendor ?? null,
      orderNumber: order?.orderNumber ?? null,
    };
  });
}

/** Spools of a product still "ordered", oldest first (order date, else created), as resolveScan sorts them. */
export function orderedSpoolsOf(db: DbLike, productId: number): OrderedSpoolRef[] {
  const items = selectSpoolItems(db, and(eq(spools.productId, productId), eq(spools.status, "ordered"))).sort(
    (a, b) => (a.orderedAt ?? a.createdAt).getTime() - (b.orderedAt ?? b.createdAt).getTime() || a.seq - b.seq,
  );
  return toOrderedRefs(db, items);
}

/** Product, price prefill (last price paid, else the default price) and ordered spools. */
export function productInfo(db: DbLike, productId: number): ProductInfo | null {
  const found = productWithBrand(db, productId);
  if (!found) return null;
  const { product, brand } = found;
  return {
    product: toLineProduct(toPickerItem(product, brand.name), product.archivedAt !== null || brand.archivedAt !== null, {
      picture: productPictures(db, [product.id]).get(product.id),
      format: product.format,
    }),
    pricePaidCents: lastPricePaidCents(db, product.id) ?? product.defaultPriceCents,
    orderedSpools: orderedSpoolsOf(db, product.id),
  };
}

/** The screen's summary of a saved delivery. */
export function buildSummary(db: DbLike, result: ReceivingResult): ReceiveSummary {
  const productIds = [
    ...new Set([...result.spools.map((s) => s.productId), ...result.learnedBarcodes.map((b) => b.productId)]),
  ];
  const rows = productIds.length
    ? db
        .select({
          id: products.id,
          line: products.line,
          material: products.material,
          colorName: products.colorName,
          storeHex: products.storeHex,
          colorHexes: products.colorHexes,
          format: products.format,
          brandName: brands.name,
        })
        .from(products)
        .innerJoin(brands, eq(products.brandId, brands.id))
        .where(inArray(products.id, productIds))
        .all()
    : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const pictures = productPictures(db, productIds);
  const fromOrder = new Set(result.items.flatMap((it) => it.receivedSpoolIds));
  const labelFor = (id: number) => {
    const p = byId.get(id);
    return p ? productLabel(p) : "Unknown product";
  };

  return {
    purchaseId: result.purchase.id,
    purchaseReused: result.purchaseReused,
    vendor: result.purchase.vendor,
    orderNumber: result.purchase.orderNumber,
    totalCents: result.totals.totalCents,
    currency: result.purchase.currency,
    received: result.counts.received,
    created: result.counts.created,
    spools: result.spools.map((s) => {
      const p = byId.get(s.productId);
      return {
        id: s.id,
        code: s.code,
        label: labelFor(s.productId),
        colorName: p?.colorName ?? "",
        storeHex: p?.storeHex ?? null,
        colorHexes: p?.colorHexes ?? [],
        picture: pictures.get(s.productId) ?? null,
        format: p?.format ?? "spool",
        fromOrder: fromOrder.has(s.id),
      };
    }),
    barcodes: result.learnedBarcodes.map((b) => ({
      display: displayBarcode(b.code),
      outcome: b.outcome,
      message: b.message ?? null,
      productLabel: labelFor(b.productId),
    })),
  };
}
