"use server";

/*
 * Order import Server Actions (Phase 6): the status for the Import screen, and saving a confirmed
 * import. Every action checks the session first; household members may import orders (attributed
 * to them), as they may read labels. Reading an order is not an action: it is POST
 * /api/order-import (src/app/api/order-import/route.ts), because a read takes seconds and Next
 * runs a page's Server Actions one at a time. Settings (on/off, the cap) stay owner-only in
 * src/lib/label-photo/actions.ts.
 */

import { revalidatePath } from "next/cache";
import { getDb } from "@/db/client";
import { actorMemberId } from "@/lib/auth/actor";
import { requireSession } from "@/lib/auth/session";
import { isInventoryError, logUnexpectedError } from "@/lib/inventory/errors";
import type { LabelPhotoStatus } from "@/lib/label-photo/types";
import { isOrderImportConfigured } from "./client";
import { saveOrderImport, type OrderImportSaveInput } from "./save";
import { orderImportStatus } from "./service";

export type SaveOrderImportResult =
  | { ok: true; purchaseId: number; spoolCount: number; addedToExisting: boolean }
  | {
      ok: false;
      message: string;
      fieldErrors?: Record<string, string>;
      /** The order number is already in Purchases and the owner hasn't confirmed yet. */
      duplicate?: boolean;
    };

/** Configured / on / cap / month-to-date spend (shared with label photos), for the Import screen. */
export async function orderImportStatusAction(): Promise<LabelPhotoStatus> {
  await requireSession();
  return JSON.parse(JSON.stringify(orderImportStatus(getDb(), isOrderImportConfigured()))) as LabelPhotoStatus;
}

/** Saves a confirmed import: one purchase and its spools in "ordered". */
export async function saveOrderImportAction(input: OrderImportSaveInput): Promise<SaveOrderImportResult> {
  const session = await requireSession();
  try {
    const result = saveOrderImport(getDb(), input, new Date(), actorMemberId(session.actor));
    revalidatePath("/", "layout");
    return { ok: true, purchaseId: result.purchase.id, spoolCount: result.spools.length, addedToExisting: result.addedToExisting };
  } catch (e) {
    if (isInventoryError(e)) {
      return {
        ok: false,
        message: e.message,
        fieldErrors: e.fieldErrors ?? (e.field ? { [e.field]: e.message } : undefined),
        duplicate: e.code === "conflict" && e.field === "orderNumber" ? true : undefined,
      };
    }
    logUnexpectedError("order-import", e);
    return { ok: false, message: "Something went wrong and nothing was saved. Try again." };
  }
}
