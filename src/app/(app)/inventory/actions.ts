"use server";

import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { isInventoryError, logUnexpectedError } from "@/lib/inventory/errors";
import { bulkMoveSchema, bulkMoveUndoSchema, zodMessage } from "@/lib/inventory/schemas";
import { moveSpools, undoMoveSpools, type BulkMoveUndoEntry } from "@/lib/inventory/spools";
import { refreshInventoryViews } from "./_lib/action-helpers";
import { bulkMoveMessage, bulkUndoMessage } from "./_lib/selection-logic";

export type BulkMoveActionResult =
  | {
      ok: true;
      message: string;
      /** What Undo needs: each moved spool with where it came from and where it went. */
      moved: BulkMoveUndoEntry[];
      /** Spools that stayed put, with the reason in the owner's words. */
      skipped: { code: string; message: string }[];
    }
  | { ok: false; message: string };

export type BulkUndoActionResult = { ok: boolean; message: string; skipped: { code: string; message: string }[] };

function failure(error: unknown): { ok: false; message: string } {
  if (isInventoryError(error)) return { ok: false, message: error.message };
  logUnexpectedError("inventory", error);
  return { ok: false, message: "Something went wrong and nothing was moved. Try again." };
}

/**
 * "Move to…" for the spools selected on /inventory. The client sends the ids it shows (the list
 * isn't paginated, so "all N matching" is the full filtered result the server rendered); they are
 * validated here and again by moveSpools, which checks every spool exists and moves all of them
 * in one transaction, or none.
 */
export async function moveSpoolsAction(input: { spoolIds: number[]; locationId: number | null }): Promise<BulkMoveActionResult> {
  await requireSession();
  const parsed = bulkMoveSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: zodMessage(parsed.error) };
  try {
    const { location, results } = moveSpools(getDb(), parsed.data.spoolIds, parsed.data.locationId);
    const moved = results.flatMap((r) => (r.outcome === "moved" ? [r] : []));
    const skipped = results.flatMap((r) => (r.outcome === "skipped" ? [r] : []));
    if (moved.length > 0) refreshInventoryViews();
    const markedOpen = moved.filter((r) => r.fromStatus === "loaded" && r.status === "open").length;
    let message = bulkMoveMessage({
      moved: moved.length,
      skipped: skipped.length,
      locationName: location?.name ?? null,
      allAlreadyThere: skipped.every((r) => r.reason === "already_there"),
      firstSkipMessage: skipped[0]?.message,
    });
    if (markedOpen > 0) message += `. ${markedOpen} unloaded and marked open`;
    return {
      ok: true,
      message,
      moved: moved.map((r) => ({ spoolId: r.spoolId, fromLocationId: r.fromLocationId, toLocationId: r.toLocationId })),
      skipped: skipped.map((r) => ({ code: r.code, message: r.message })),
    };
  } catch (error) {
    return failure(error);
  }
}

/** Undo of a bulk move: each spool goes back if it hasn't been moved since (one transaction). */
export async function undoBulkMoveAction(input: { moves: BulkMoveUndoEntry[] }): Promise<BulkUndoActionResult> {
  await requireSession();
  const parsed = bulkMoveUndoSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: zodMessage(parsed.error), skipped: [] };
  try {
    const results = undoMoveSpools(getDb(), parsed.data.moves);
    const back = results.filter((r) => r.outcome === "moved").length;
    const skipped = results.flatMap((r) => (r.outcome === "skipped" ? [{ code: r.code, message: r.message }] : []));
    if (back > 0) refreshInventoryViews();
    return { ok: back > 0, message: bulkUndoMessage(back, skipped.length), skipped };
  } catch (error) {
    return { ...failure(error), skipped: [] };
  }
}
