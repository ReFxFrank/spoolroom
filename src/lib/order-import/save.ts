/**
 * Saves a confirmed order import: one purchase (vendor, order number, date, currency, subtotal,
 * shipping, tax, discount, total) and, per line the owner kept, `quantity` spools in status "ordered"
 * with the line's price per spool. One IMMEDIATE transaction: catalog lines are materialized into
 * products first (the same color, packaging and weight is always the same product), so a later
 * box scan of that product offers "Mark received" for these spools (the Phase 2 flow), and Receive
 * picks them up by product. Any failure rolls everything back.
 *
 * Duplicates: an earlier purchase with the same order number refuses the save (code "conflict",
 * field "orderNumber") until the owner confirms. Confirmed, the spools are added to that purchase when
 * the vendor matches too (case-insensitive; one vendor + order number is one purchase), else a new
 * purchase is made.
 */
import "server-only";
import { eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { products, purchases, type Purchase, type Spool } from "@/db/schema/inventory";
import { materializeCatalogItem } from "@/lib/catalog/materialize";
import { type DbLike } from "@/lib/inventory/db";
import { InventoryError, isInventoryError } from "@/lib/inventory/errors";
import { fields } from "@/lib/inventory/schemas";
import { getSettings, rememberStickyDefaults } from "@/lib/inventory/settings";
import { createSpools } from "@/lib/inventory/spools";
import { MAX_WEIGHT_G } from "@/lib/inventory/weights";
import { findDuplicateOrder } from "./match";
import { ORDER_MAX_LINES, ORDER_MAX_QUANTITY } from "./types";

/** Spools per import (the same cap as a receiving session). */
export const MAX_ORDER_SPOOLS = 500;

const catalogLineSchema = z.object({
  catalogItemId: z.number({ error: "Pick the color." }).int().positive("Pick the color."),
  format: z.enum(["spool", "refill"], { error: "Pick spool or refill." }),
  netWeightG: z
    .number({ error: "Enter the net weight in grams." })
    .positive("Net weight must be more than 0 g.")
    .max(MAX_WEIGHT_G, "That net weight is too large.")
    .nullable()
    .optional(),
});

const orderLineSchema = z
  .object({
    productId: fields.optionalId(),
    catalog: catalogLineSchema.nullable().optional(),
    quantity: z
      .number({ error: "Enter how many." })
      .int("Enter a whole number.")
      .min(1, "At least 1.")
      .max(ORDER_MAX_QUANTITY, `At most ${ORDER_MAX_QUANTITY} per line.`),
    /** Per spool. */
    unitPriceCents: fields.money(),
  })
  .superRefine((line, ctx) => {
    const hasProduct = line.productId !== null && line.productId !== undefined;
    if (!hasProduct && !line.catalog) ctx.addIssue({ code: "custom", path: ["productId"], message: "Pick the filament for this line, or skip it." });
    else if (hasProduct && line.catalog) ctx.addIssue({ code: "custom", path: ["productId"], message: "A line is either a product or a catalog color." });
  });

export const orderImportSaveSchema = z.object({
  vendor: fields.requiredText("Vendor", 120),
  orderNumber: fields.optionalText(120),
  orderedAt: fields.date(),
  currency: z.preprocess(
    (v) => (typeof v === "string" ? (v.trim() === "" ? undefined : v.trim().toUpperCase()) : v === null ? undefined : v),
    z.string().regex(/^[A-Z]{3}$/, "Use a 3-letter currency code like USD.").optional(),
  ),
  subtotalCents: fields.money(),
  shippingCents: fields.money(),
  taxCents: fields.money(),
  discountCents: fields.money(),
  totalCents: fields.money(),
  /** Purchase note for a new purchase; default "Imported from an order confirmation." (the reorder flow says "Reordered ..."). */
  notes: fields.optionalText(500),
  /** The owner saw the duplicate warning and wants to save anyway. */
  confirmDuplicate: z.boolean().optional(),
  lines: z
    .array(orderLineSchema, { error: "Keep at least one line." })
    .min(1, "Keep at least one line. Every line is skipped.")
    .max(ORDER_MAX_LINES, `At most ${ORDER_MAX_LINES} lines.`),
});

export type OrderImportSaveInput = z.input<typeof orderImportSaveSchema>;
type SaveValues = z.output<typeof orderImportSaveSchema>;

export interface OrderImportSaveResult {
  purchase: Purchase;
  /** True when the spools were added to an existing purchase (a confirmed duplicate). */
  addedToExisting: boolean;
  /** Every spool created, in line order. */
  spools: Spool[];
  /** Per saved line: its product (a catalog line's materialized product) and new spool ids. */
  lines: { productId: number; spoolIds: number[] }[];
}

function parseSave(input: unknown): SaveValues {
  const result = orderImportSaveSchema.safeParse(input);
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

function lineError(index: number, message: string): InventoryError {
  return new InventoryError("invalid", `Line ${index + 1}: ${message}`, `lines.${index}.productId`);
}

/** The message for an unconfirmed duplicate (the review shows the same warning). */
export function duplicateMessage(d: { vendor: string; orderNumber: string; spoolCount: number }): string {
  const spools = d.spoolCount === 1 ? "1 spool" : `${d.spoolCount} spools`;
  return `Order ${d.orderNumber} from ${d.vendor} is already in Purchases (${spools}). Confirm to save it anyway.`;
}

/**
 * Saves a confirmed import (see the module comment). `now` is the creation time; new spools and a
 * new purchase are attributed to `actorMemberId` (null = the owner).
 */
export function saveOrderImport(
  db: DbLike,
  input: OrderImportSaveInput,
  now: Date = new Date(),
  actorMemberId: number | null = null,
): OrderImportSaveResult {
  const v = parseSave(input);
  const total = v.lines.reduce((n, l) => n + l.quantity, 0);
  if (total > MAX_ORDER_SPOOLS) {
    throw new InventoryError("invalid", `That's ${total} spools. Import at most ${MAX_ORDER_SPOOLS} at a time.`, "lines");
  }

  return db.transaction(
    (tx) => {
      const duplicate = findDuplicateOrder(tx, v.vendor, v.orderNumber ?? null);
      if (duplicate && !v.confirmDuplicate) {
        throw new InventoryError("conflict", duplicateMessage(duplicate), "orderNumber");
      }

      // Catalog lines become products first (idempotent).
      const productIds = v.lines.map((line, i) => {
        if (!line.catalog) return line.productId!;
        try {
          return materializeCatalogItem(tx, line.catalog, now).id;
        } catch (e) {
          if (isInventoryError(e) && e.code !== "conflict") throw lineError(i, e.message);
          throw e;
        }
      });
      const rows = tx
        .select({ id: products.id, archivedAt: products.archivedAt })
        .from(products)
        .where(inArray(products.id, [...new Set(productIds)]))
        .all();
      const byId = new Map(rows.map((r) => [r.id, r]));
      productIds.forEach((id, i) => {
        const p = byId.get(id);
        if (!p) throw lineError(i, "That product doesn't exist.");
        if (p.archivedAt) throw lineError(i, "That product is archived. Unarchive it first, or pick another.");
      });

      const currency = v.currency ?? getSettings(tx).currency;
      let purchase: Purchase;
      let addedToExisting = false;
      if (duplicate?.sameVendor) {
        const existing = tx.select().from(purchases).where(eq(purchases.id, duplicate.purchaseId)).get()!;
        if (existing.currency !== currency) {
          throw new InventoryError(
            "invalid",
            `Order ${existing.orderNumber} is in ${existing.currency}. Use the same currency, or fix the order first.`,
            "currency",
          );
        }
        purchase = existing;
        addedToExisting = true;
      } else {
        purchase = tx
          .insert(purchases)
          .values({
            vendor: v.vendor,
            orderNumber: v.orderNumber ?? null,
            orderedAt: v.orderedAt ?? null,
            receivedAt: null,
            subtotalCents: v.subtotalCents ?? null,
            shippingCents: v.shippingCents ?? 0,
            taxCents: v.taxCents ?? 0,
            discountCents: v.discountCents ?? 0,
            totalCents: v.totalCents ?? null,
            currency,
            notes: v.notes ?? "Imported from an order confirmation.",
            createdByMemberId: actorMemberId,
          })
          .returning()
          .get();
      }

      const spools: Spool[] = [];
      const lines = v.lines.map((line, i) => {
        const created = createSpools(
          tx,
          {
            productId: productIds[i],
            quantity: line.quantity,
            status: "ordered",
            pricePaidCents: line.unitPriceCents ?? null,
            purchaseId: purchase.id,
            orderedAt: v.orderedAt ?? purchase.orderedAt ?? now,
          },
          now,
          actorMemberId,
        );
        spools.push(...created);
        return { productId: productIds[i], spoolIds: created.map((s) => s.id) };
      });

      rememberStickyDefaults(tx, { vendor: v.vendor });

      return {
        purchase: tx.select().from(purchases).where(eq(purchases.id, purchase.id)).get()!,
        addedToExisting,
        spools,
        lines,
      };
    },
    { behavior: "immediate" },
  );
}
