"use server";

/*
 * Reorder Server Actions. "I placed the order" records one purchase with `ordered` spools and ticks
 * the matching shopping items. Session only (members allowed, attributed to them), like the order
 * import it reuses. Nothing is recorded until this runs.
 */

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/db/client";
import { actorMemberId } from "@/lib/auth/actor";
import { requireSession } from "@/lib/auth/session";
import { isInventoryError, logUnexpectedError } from "@/lib/inventory/errors";
import { MAX_REORDER_QUANTITY } from "@/lib/reorder/links";
import { placeReorder } from "@/lib/reorder/service";

const inputSchema = z.object({
  vendor: z.string().max(120),
  orderNumber: z.string().max(120).nullable().optional(),
  totalCents: z.number().int().min(0).max(100_000_000).nullable().optional(),
  currency: z.string().max(3).nullable().optional(),
  note: z.string().max(500).nullable().optional(),
  confirmDuplicate: z.boolean().optional(),
  lines: z
    .array(
      z.object({
        productId: z.number().int().positive(),
        quantity: z.number().int().min(0).max(MAX_REORDER_QUANTITY),
        unitPriceCents: z.number().int().min(0).max(100_000_000).nullable().optional(),
      }),
    )
    .max(100),
});

export type PlaceReorderActionInput = z.input<typeof inputSchema>;

export type PlaceReorderActionResult =
  | { ok: true; purchaseId: number; spoolCount: number; tickedItems: number; addedToExisting: boolean }
  | { ok: false; message: string; fieldErrors?: Record<string, string>; duplicate?: boolean };

export async function placeReorderAction(input: PlaceReorderActionInput): Promise<PlaceReorderActionResult> {
  const session = await requireSession();
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the order details and try again." };
  try {
    const r = placeReorder(getDb(), parsed.data, new Date(), actorMemberId(session.actor));
    revalidatePath("/", "layout");
    return { ok: true, purchaseId: r.purchase.id, spoolCount: r.spools.length, tickedItems: r.tickedItems, addedToExisting: r.addedToExisting };
  } catch (e) {
    if (isInventoryError(e)) {
      return {
        ok: false,
        message: e.message,
        fieldErrors: e.fieldErrors ?? (e.field ? { [e.field]: e.message } : undefined),
        duplicate: e.code === "conflict" && e.field === "orderNumber" ? true : undefined,
      };
    }
    logUnexpectedError("reorder", e);
    return { ok: false, message: "Something went wrong and nothing was saved. Try again." };
  }
}
