/**
 * Receiving sessions: unboxing a whole order. The client keeps a running list of scanned boxes
 * (product + quantity, optional price, batch number and the scanned barcode) and saves it at once.
 * One IMMEDIATE transaction creates or reuses the purchase, flips ordered spools to sealed
 * ("receive against order"), creates the rest as new sealed spools, learns the barcodes and
 * remembers the sticky vendor and location. Any failure rolls everything back.
 *
 * A line is either one of the owner's products (productId) or a catalog color a scanned GTIN matched
 * (catalog: catalogItemId + spool/refill + net grams). Catalog lines are materialized into products
 * inside the same transaction, and their barcodes are saved as "seeded" and verified (the owner saw the
 * match, with its source, on the line before saving).
 */
import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { locations, products, purchases, spools, type Location, type Purchase, type Spool } from "@/db/schema/inventory";
import { definedOnly, type DbLike } from "@/lib/inventory/db";
import { materializeCatalogItem } from "@/lib/catalog/materialize";
import { catalogMatchFor } from "@/lib/scan/catalog";
import { InventoryError, isInventoryError } from "@/lib/inventory/errors";
import { fields } from "@/lib/inventory/schemas";
import { getSettings, rememberStickyDefaults } from "@/lib/inventory/settings";
import { MAX_WEIGHT_G } from "@/lib/inventory/weights";
import { createSpools } from "@/lib/inventory/spools";
import { transitionPatch } from "@/lib/inventory/status";
import { MAX_SCAN_LENGTH } from "@/lib/scan/payload";
import { learnBarcodeForReceiving, type LearnedBarcode } from "./learn-adapter";
import { previewReceivingTotals, type ReceivingTotalsPreview } from "./totals";

/** Lines per session (one line per product scanned). */
export const MAX_RECEIVING_ITEMS = 200;
/** Physical spools per line, the same cap as the add form. */
export const MAX_RECEIVING_QUANTITY = 100;
/** Physical spools per session (matches the purchase spoolIds cap). */
export const MAX_RECEIVING_SPOOLS = 500;

const intFromInput = (v: unknown) => {
  if (v === undefined || v === null) return v;
  if (typeof v === "string") {
    const t = v.trim();
    if (t === "") return undefined;
    const n = Number(t);
    return Number.isFinite(n) ? n : v;
  }
  return v;
};

const idList = (max: number, message: string) =>
  z.preprocess(
    (v) => (Array.isArray(v) ? v.map(intFromInput) : v === null ? undefined : v),
    z.array(z.number({ error: "Unknown spool." }).int("Unknown spool.").positive("Unknown spool.")).max(max, message).optional(),
  );

/** A catalog color to materialize on save (a scanned GTIN the catalog knows). */
const catalogLineSchema = z.object({
  catalogItemId: z.preprocess(intFromInput, z.number({ error: "Pick the color." }).int().positive("Pick the color.")),
  format: z.enum(["spool", "refill"], { error: "Pick spool or refill." }),
  netWeightG: z
    .number({ error: "Enter the net weight in grams." })
    .positive("Net weight must be more than 0 g.")
    .max(MAX_WEIGHT_G, "That net weight is too large.")
    .nullable()
    .optional(),
});

const receivingItemSchema = z.object({
  /** One of the owner's products; or leave it out and give `catalog`. */
  productId: fields.optionalId(),
  catalog: catalogLineSchema.nullable().optional(),
  quantity: z.preprocess(
    (v) => intFromInput(v) ?? 1,
    z
      .number({ error: "Enter how many." })
      .int("Enter a whole number.")
      .min(1, "At least 1.")
      .max(MAX_RECEIVING_QUANTITY, `At most ${MAX_RECEIVING_QUANTITY} per line.`),
  ).default(1), // optional for callers: a missing quantity is 1
  /** Per spool, not the line total. */
  pricePaidCents: fields.money(),
  batchNumber: fields.optionalText(120),
  barcode: z
    .object({
      raw: z.preprocess(
        (v) => (typeof v === "string" ? v.trim() : v),
        z
          .string({ error: "Scan or type the barcode." })
          .min(1, "Scan or type the barcode.")
          // Same cap as the scanner (resolveScan), so a code it accepted never fails the save.
          .max(MAX_SCAN_LENGTH, "That code is too long."),
      ),
      format: fields.optionalText(40),
    })
    .nullable()
    .optional(),
  /** Spools in "ordered" being received on this line; they count toward `quantity`. */
  markOrderedSpoolIds: idList(MAX_RECEIVING_QUANTITY, `At most ${MAX_RECEIVING_QUANTITY} per line.`),
}).superRefine((item, ctx) => {
  const hasProduct = item.productId !== null && item.productId !== undefined;
  if (!hasProduct && !item.catalog) {
    ctx.addIssue({ code: "custom", path: ["productId"], message: "Pick the product for this code." });
  } else if (hasProduct && item.catalog) {
    ctx.addIssue({ code: "custom", path: ["productId"], message: "A line is either a product or a catalog color, not both." });
  }
});

export const receivingSessionSchema = z.object({
  vendor: fields.requiredText("Vendor", 120),
  orderNumber: fields.optionalText(120),
  orderedAt: fields.date(),
  receivedAt: fields.date(),
  shippingCents: fields.money(),
  taxCents: fields.money(),
  discountCents: fields.money(),
  totalCents: fields.money(),
  currency: z.preprocess(
    (v) => (typeof v === "string" ? (v.trim() === "" ? undefined : v.trim().toUpperCase()) : v === null ? undefined : v),
    z.string().regex(/^[A-Z]{3}$/, "Use a 3-letter currency code like USD.").optional(),
  ),
  notes: fields.optionalText(),
  locationId: fields.optionalId(),
  items: z
    .array(receivingItemSchema, { error: "Scan at least one box." })
    .min(1, "Scan at least one box.")
    .max(MAX_RECEIVING_ITEMS, `At most ${MAX_RECEIVING_ITEMS} lines per session. Save this batch and start another.`),
});

export type ReceivingSessionInput = z.input<typeof receivingSessionSchema>;
export type ReceivingItemInput = z.input<typeof receivingItemSchema>;
type SessionValues = z.output<typeof receivingSessionSchema>;
type ItemValues = SessionValues["items"][number];

export interface ReceivingItemResult {
  /** The line's product; for a catalog line, the product it was materialized into. */
  productId: number;
  /** Set on catalog lines: the catalog color the product came from. */
  catalogItemId: number | null;
  /** Ordered spools flipped to sealed on this line. */
  receivedSpoolIds: number[];
  /** New sealed spools created on this line. */
  createdSpoolIds: number[];
  learnedBarcode: LearnedBarcode | null;
}

export interface ReceivingCounts {
  items: number;
  /** received + created. */
  spools: number;
  received: number;
  created: number;
  barcodesLearned: number;
  barcodesConfirmed: number;
  /** Codes already mapped to another product (left alone; fix in Settings). */
  barcodeConflicts: number;
}

export interface ReceivingResult {
  /** The purchase after the save (receivedAt stamped, unless a reused order still has spools on order). */
  purchase: Purchase;
  /** True when an existing purchase (same vendor + order number) was received against. */
  purchaseReused: boolean;
  /** Every spool received, in line order: a line's flipped spools first, then its new ones. */
  spools: Spool[];
  items: ReceivingItemResult[];
  learnedBarcodes: LearnedBarcode[];
  counts: ReceivingCounts;
  /** This session's lines and fees (not the whole order when reused). */
  totals: ReceivingTotalsPreview;
}

/**
 * Like parseInput, but item errors keep their full path ("items.3.quantity") so the review list
 * can highlight the right line. Top-level keys are unchanged ("vendor", "shippingCents").
 */
function parseSession(input: unknown): SessionValues {
  const result = receivingSessionSchema.safeParse(input);
  if (result.success) return result.data;
  const fieldErrors: Record<string, string> = {};
  for (const issue of result.error.issues) {
    const key = issue.path.length ? issue.path.map(String).join(".") : "_form";
    if (!(key in fieldErrors)) fieldErrors[key] = issue.message;
  }
  const first = result.error.issues[0];
  const field = first?.path.length ? first.path.map(String).join(".") : undefined;
  throw new InventoryError("invalid", first?.message ?? "Check the highlighted fields.", field, fieldErrors);
}

function itemError(index: number, key: string, message: string): InventoryError {
  return new InventoryError("invalid", `Line ${index + 1}: ${message}`, `items.${index}.${key}`);
}

/** Received spools go on a shelf, a dry box or nowhere; a printer slot holds one loaded spool. */
function checkReceivingLocation(db: DbLike, locationId: number | null | undefined): Location | null {
  if (locationId === null || locationId === undefined) return null;
  const loc = db.select().from(locations).where(eq(locations.id, locationId)).get();
  if (!loc) throw new InventoryError("invalid", "That location doesn't exist.", "locationId");
  if (loc.archivedAt) throw new InventoryError("invalid", `${loc.name} is archived.`, "locationId");
  if (loc.amsUnitId !== null) {
    throw new InventoryError(
      "invalid",
      `${loc.name} is a printer slot. Receive onto a shelf or dry box, then load the spool from its page.`,
      "locationId",
    );
  }
  return loc;
}

/** The purchase with this vendor (case-insensitive, exact spelling preferred) and order number. */
function findOrder(db: DbLike, vendor: string, orderNumber: string): Purchase | null {
  const rows = db
    .select()
    .from(purchases)
    .where(and(sql`${purchases.vendor} = ${vendor} collate nocase`, eq(purchases.orderNumber, orderNumber)))
    .all();
  return rows.find((p) => p.vendor === vendor) ?? rows[0] ?? null;
}

/**
 * Creates (or, with a known vendor + order number, reuses) the purchase. On reuse, typed fees,
 * total and currency replace the stored ones, a missing order date and notes are filled in (the
 * received date is stamped after the lines: see stampReceivedWhenComplete), and a
 * currency that differs from an order that already has spools is refused (it would relabel their
 * prices).
 */
function upsertPurchase(
  tx: DbLike,
  v: SessionValues,
  receivedAt: Date,
  actorMemberId: number | null,
): { purchase: Purchase; reused: boolean } {
  const existing = v.orderNumber ? findOrder(tx, v.vendor, v.orderNumber) : null;
  if (!existing) {
    const purchase = tx
      .insert(purchases)
      .values({
        vendor: v.vendor,
        orderNumber: v.orderNumber ?? null,
        orderedAt: v.orderedAt ?? null,
        receivedAt,
        subtotalCents: null,
        shippingCents: v.shippingCents ?? 0,
        taxCents: v.taxCents ?? 0,
        discountCents: v.discountCents ?? 0,
        totalCents: v.totalCents ?? null,
        currency: v.currency ?? getSettings(tx).currency,
        notes: v.notes ?? null,
        createdByMemberId: actorMemberId,
      })
      .returning()
      .get();
    return { purchase, reused: false };
  }
  if (v.currency && v.currency !== existing.currency) {
    const linked = tx.select({ id: spools.id }).from(spools).where(eq(spools.purchaseId, existing.id)).limit(1).get();
    if (linked) {
      throw new InventoryError(
        "invalid",
        `Order ${existing.orderNumber} is in ${existing.currency}. Use the same currency, or fix the order first.`,
        "currency",
      );
    }
  }
  const patch = definedOnly({
    orderedAt: existing.orderedAt ? undefined : (v.orderedAt ?? undefined),
    shippingCents: v.shippingCents ?? undefined,
    taxCents: v.taxCents ?? undefined,
    discountCents: v.discountCents ?? undefined,
    totalCents: v.totalCents ?? undefined,
    currency: v.currency ?? undefined,
    notes: existing.notes ? undefined : (v.notes ?? undefined),
  });
  const purchase =
    Object.keys(patch).length > 0
      ? tx.update(purchases).set(patch).where(eq(purchases.id, existing.id)).returning().get()!
      : existing;
  return { purchase, reused: true };
}

/**
 * A reused order gets its received date only once none of its spools is still "ordered" (a split
 * delivery stays open), the same rule as markOrderedSpoolsReceived. An earlier date is kept.
 */
function stampReceivedWhenComplete(tx: DbLike, purchaseId: number, receivedAt: Date): void {
  const stillOrdered = tx
    .select({ id: spools.id })
    .from(spools)
    .where(and(eq(spools.purchaseId, purchaseId), eq(spools.status, "ordered")))
    .limit(1)
    .get();
  if (stillOrdered) return;
  tx.update(purchases)
    .set({ receivedAt })
    .where(and(eq(purchases.id, purchaseId), isNull(purchases.receivedAt)))
    .run();
}

interface LineProduct {
  productId: number;
  /**
   * False for a catalog line whose GTIN is listed for both a spool and a refill (formatConflict):
   * the barcode is not saved, so the next scan of that code asks for the packaging again instead
   * of pinning the first one. A GTIN whose packaging is merely unknown is saved for the packaging
   * The owner chose on the line (same rule as the scan flow).
   */
  saveBarcode: boolean;
}

/**
 * The line's product: the given one, or the catalog color materialized into a product. A catalog
 * line with a barcode is re-checked against the catalog at save time (the draft can be older than
 * a refresh, or tampered with): the code must still be a catalog GTIN of that color, and the GTIN's
 * own packaging and weight win over what the client sent (the same rules as the scan flow).
 */
function productOf(tx: DbLike, item: ItemValues, index: number, now: Date): LineProduct {
  if (!item.catalog) return { productId: item.productId!, saveBarcode: true };
  try {
    let format = item.catalog.format;
    let netWeightG = item.catalog.netWeightG ?? null;
    let saveBarcode = true;
    if (item.barcode) {
      const { match } = catalogMatchFor(tx, item.barcode.raw, item.barcode.format ?? null, item.catalog.catalogItemId);
      if (match.format) format = match.format;
      if (match.formatConflict) saveBarcode = false;
      netWeightG = match.netWeightG ?? netWeightG;
    }
    const product = materializeCatalogItem(tx, { catalogItemId: item.catalog.catalogItemId, format, netWeightG }, now);
    return { productId: product.id, saveBarcode };
  } catch (e) {
    if (isInventoryError(e) && e.code !== "conflict") {
      const message =
        e.field === "catalogItemId" ? "The catalog no longer lists that color for this barcode. Scan the box again." : e.message;
      throw itemError(index, "productId", message);
    }
    throw e;
  }
}

/**
 * Saves a receiving session. See the module comment; quantity is the number of physical spools on
 * the line, so `markOrderedSpoolIds` (spools in "ordered" for that product, on no purchase or on
 * this one) are flipped to sealed first and only the rest are created. Received spools get the
 * session's location (when one is given), the line's price and batch number (when given) and are
 * linked to the purchase. `now` is the creation time; `receivedAt` defaults to it. New spools and
 * a new purchase are attributed to `actorMemberId` (null = the owner).
 */
export function saveReceivingSession(
  db: DbLike,
  input: ReceivingSessionInput,
  now: Date = new Date(),
  actorMemberId: number | null = null,
): ReceivingResult {
  const v = parseSession(input);

  const totalSpools = v.items.reduce((n, item) => n + item.quantity, 0);
  if (totalSpools > MAX_RECEIVING_SPOOLS) {
    throw new InventoryError(
      "invalid",
      `That's ${totalSpools} spools. Save at most ${MAX_RECEIVING_SPOOLS} at a time.`,
      "items",
    );
  }
  const seenOrdered = new Set<number>();
  v.items.forEach((item, i) => {
    const ids = item.markOrderedSpoolIds ?? [];
    if (ids.length > item.quantity) {
      throw itemError(i, "quantity", `${ids.length} ordered spools are marked received, so the quantity must be at least ${ids.length}.`);
    }
    for (const id of ids) {
      if (seenOrdered.has(id)) throw itemError(i, "markOrderedSpoolIds", "The same ordered spool is listed twice.");
      seenOrdered.add(id);
    }
  });

  const receivedAt = v.receivedAt ?? now;

  return db.transaction(
    (tx) => {
      const loc = checkReceivingLocation(tx, v.locationId);

      // Catalog lines become products first (idempotent: the same color and size is one product).
      const lineProducts = v.items.map((item, i) => productOf(tx, item, i, now));
      const lineProductIds = lineProducts.map((l) => l.productId);

      const productIds = [...new Set(lineProductIds)];
      const productRows = tx
        .select({ id: products.id, archivedAt: products.archivedAt })
        .from(products)
        .where(inArray(products.id, productIds))
        .all();
      const productById = new Map(productRows.map((p) => [p.id, p]));
      v.items.forEach((_item, i) => {
        const p = productById.get(lineProductIds[i]);
        if (!p) throw itemError(i, "productId", "That product doesn't exist.");
        if (p.archivedAt) throw itemError(i, "productId", "That product is archived. Unarchive it first.");
      });

      const orderedRows = seenOrdered.size
        ? tx.select().from(spools).where(inArray(spools.id, [...seenOrdered])).all()
        : [];
      const orderedById = new Map(orderedRows.map((s) => [s.id, s]));

      const { purchase, reused } = upsertPurchase(tx, v, receivedAt, actorMemberId);

      const allSpools: Spool[] = [];
      const items: ReceivingItemResult[] = [];
      const learnedBarcodes: LearnedBarcode[] = [];

      v.items.forEach((item, i) => {
        const productId = lineProductIds[i];
        const receivedSpoolIds: number[] = [];
        for (const id of item.markOrderedSpoolIds ?? []) {
          const s = orderedById.get(id);
          if (!s) throw itemError(i, "markOrderedSpoolIds", "One of the ordered spools doesn't exist.");
          if (s.status !== "ordered") {
            throw itemError(i, "markOrderedSpoolIds", `${s.code} isn't waiting to be received (it's ${s.status}).`);
          }
          if (s.productId !== productId) {
            throw itemError(i, "markOrderedSpoolIds", `${s.code} is a different product.`);
          }
          if (s.purchaseId !== null && s.purchaseId !== purchase.id) {
            throw itemError(
              i,
              "markOrderedSpoolIds",
              `${s.code} belongs to another order. Receive it against that order.`,
            );
          }
          const updated = tx
            .update(spools)
            .set({
              ...transitionPatch("ordered", "sealed", receivedAt, s),
              purchaseId: purchase.id,
              locationId: loc ? loc.id : s.locationId,
              pricePaidCents: item.pricePaidCents ?? s.pricePaidCents,
              batchNumber: item.batchNumber ?? s.batchNumber,
              updatedAt: now,
            })
            .where(eq(spools.id, s.id))
            .returning()
            .get()!;
          receivedSpoolIds.push(updated.id);
          allSpools.push(updated);
        }

        const remaining = item.quantity - receivedSpoolIds.length;
        const created =
          remaining > 0
            ? createSpools(
                tx,
                {
                  productId,
                  quantity: remaining,
                  status: "sealed",
                  pricePaidCents: item.pricePaidCents ?? null,
                  purchaseId: purchase.id,
                  locationId: loc?.id ?? null,
                  orderedAt: purchase.orderedAt ?? null,
                  receivedAt,
                  batchNumber: item.batchNumber ?? null,
                },
                now,
                actorMemberId,
              )
            : [];
        allSpools.push(...created);

        const learned =
          item.barcode && lineProducts[i].saveBarcode
            ? learnBarcodeForReceiving(
              tx,
              {
                raw: item.barcode.raw,
                format: item.barcode.format ?? null,
                productId,
                // A catalog match the owner saved with the line: stored as a confirmed catalog barcode.
                seeded: Boolean(item.catalog),
              },
              now,
            )
          : null;
        if (learned) learnedBarcodes.push(learned);

        items.push({
          productId,
          catalogItemId: item.catalog?.catalogItemId ?? null,
          receivedSpoolIds,
          createdSpoolIds: created.map((s) => s.id),
          learnedBarcode: learned,
        });
      });

      if (reused) stampReceivedWhenComplete(tx, purchase.id, receivedAt);

      rememberStickyDefaults(tx, {
        vendor: v.vendor,
        // Missing keeps the last location; an explicit blank clears it.
        locationId: v.locationId === undefined ? undefined : v.locationId,
      });

      const received = items.reduce((n, it) => n + it.receivedSpoolIds.length, 0);
      const created = items.reduce((n, it) => n + it.createdSpoolIds.length, 0);
      return {
        purchase: tx.select().from(purchases).where(eq(purchases.id, purchase.id)).get()!,
        purchaseReused: reused,
        spools: allSpools,
        items,
        learnedBarcodes,
        counts: {
          items: items.length,
          spools: received + created,
          received,
          created,
          barcodesLearned: learnedBarcodes.filter((b) => b.outcome === "learned").length,
          barcodesConfirmed: learnedBarcodes.filter((b) => b.outcome === "confirmed").length,
          barcodeConflicts: learnedBarcodes.filter((b) => b.outcome === "conflict").length,
        },
        totals: previewReceivingTotals(v.items, {
          shippingCents: v.shippingCents,
          taxCents: v.taxCents,
          discountCents: v.discountCents,
          totalCents: v.totalCents,
        }),
      };
    },
    { behavior: "immediate" },
  );
}
