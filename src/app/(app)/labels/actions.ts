"use server";

import { actionFail, issuesToFieldErrors, type ActionState } from "@/components/forms/action-state";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { rememberLabelNextCell } from "@/lib/inventory/settings";
import { markLabelsPrinted } from "@/lib/labels/data";
import { failureState, refreshInventoryViews } from "../inventory/_lib/action-helpers";
import { markPrintedSchema } from "./labels-logic";

export type MarkPrintedState = ActionState & {
  /** The remembered next free cell (0-based) for the template, or null when the sheet was used up. */
  nextCell?: number | null;
};

/**
 * "Yes, mark printed": stamps labelPrintedAt on the spools whose labels were on the PDF and
 * remembers where the next print starts on that sheet, in one transaction. "Reprint" never calls
 * this, so a bad print changes nothing.
 */
export async function markLabelsPrintedAction(_prev: MarkPrintedState, formData: FormData): Promise<MarkPrintedState> {
  await requireSession();
  const parsed = markPrintedSchema.safeParse({
    spoolIds: formData.get("spoolIds"),
    templateId: formData.get("templateId"),
    start: formData.get("start"),
    count: formData.get("count"),
  });
  if (!parsed.success) {
    const fieldErrors = issuesToFieldErrors(parsed.error);
    return actionFail(Object.values(fieldErrors)[0] ?? "Those labels couldn't be marked.", fieldErrors);
  }
  const { spoolIds, templateId, start, count } = parsed.data;
  try {
    const db = getDb();
    const { marked, next } = db.transaction((tx) => {
      const marked = markLabelsPrinted(tx, spoolIds);
      const next = rememberLabelNextCell(tx, templateId, start, count);
      return { marked, next };
    });
    refreshInventoryViews();
    const what = marked === 1 ? "1 spool" : `${marked} spools`;
    return {
      ok: true,
      message: next ? `Marked ${what} labeled. Next print starts at label #${next.index + 1}.` : `Marked ${what} labeled. Next print starts on a new sheet.`,
      nextCell: next?.index ?? null,
    };
  } catch (error) {
    return failureState(error);
  }
}
