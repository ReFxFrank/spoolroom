"use server";

// Price watch actions: "Check now" on a product page. Open to every household member
// (requireSession): it only reads a store page, at most once per product per 10 minutes. A drop or
// "back in stock" found this way is sent like the daily check's.
import { revalidatePath } from "next/cache";
import { connection } from "next/server";
import { actionFail, actionOk, type ActionState } from "@/components/forms/action-state";
import { getDb } from "@/db/client";
import { queueSaleNotices } from "@/lib/alerts/deliver";
import { requireSession } from "@/lib/auth/session";
import { logUnexpectedError } from "@/lib/inventory/errors";
import { checkPriceNow, defaultSaleDeps } from "./service";

export async function checkPriceNowAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = Number(formData.get("productId"));
  if (!Number.isInteger(id) || id <= 0) return actionFail("That product doesn't exist.");
  await connection();
  try {
    const r = await checkPriceNow(getDb(), id, defaultSaleDeps());
    if (r.kind === "not_watched") return actionFail(r.reason);
    if (r.kind === "too_soon") return actionFail(`Checked a moment ago. Try again in ${r.minutes} min.`);
    revalidatePath("/", "layout");
    const result = r.result;
    if (result.notice) queueSaleNotices([result.notice]);
    switch (result.outcome) {
      case "ok":
        if (result.notice) return actionOk(result.notice.title);
        if (result.change === "baseline") return actionOk("Now watching this price. SPOOLROOM checks it once a day.");
        return actionOk(result.changed ? "Price updated." : "Checked: no change.");
      case "unreadable":
        return actionFail(`Can't watch this store: ${result.reason}`);
      case "blocked":
      case "error":
        return actionFail(result.reason);
      default:
        return actionFail("A check is already running. Try again in a moment.");
    }
  } catch (e) {
    logUnexpectedError("sale-watch", e);
    return actionFail("Something went wrong checking the price. Try again.");
  }
}
