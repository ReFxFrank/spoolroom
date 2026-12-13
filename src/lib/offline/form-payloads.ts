/**
 * Form data -> offline queue payloads, and queue answers -> ActionState for the forms that save
 * through the offline write queue (Phase 7). Pure (client-safe).
 */
import { formValues, type ActionState } from "@/components/forms/action-state";
import type { WriteOutcome } from "./engine";
import type { OfflinePayload } from "./ops";

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === "string" ? v.trim() : "";
}

/** A positive id from a form field, or 0 (which the queue's schema refuses). */
export function formIdOf(fd: FormData, key: string): number {
  const v = str(fd, key);
  return /^\d{1,9}$/.test(v) ? Number(v) : 0;
}

export function weighInPayload(fd: FormData): OfflinePayload<"spool.weigh_in"> {
  const save = str(fd, "saveEmptySpoolWeightTo");
  return {
    spoolId: formIdOf(fd, "spoolId"),
    grossG: str(fd, "grossG").slice(0, 64),
    emptySpoolG: str(fd, "emptySpoolG").slice(0, 64),
    saveEmptySpoolWeightTo: save === "product" || save === "brand" ? save : null,
    note: str(fd, "note").slice(0, 500),
  };
}

export function remainingPayload(fd: FormData): OfflinePayload<"spool.set_remaining"> {
  return { spoolId: formIdOf(fd, "spoolId"), remainingG: str(fd, "remainingG").slice(0, 64), note: str(fd, "note").slice(0, 500) };
}

/** "" = no location. */
export function movePayload(fd: FormData): OfflinePayload<"spool.move"> {
  const raw = str(fd, "locationId");
  return { spoolId: formIdOf(fd, "spoolId"), locationId: raw === "" ? null : formIdOf(fd, "locationId") };
}

export type QueuedActionState = ActionState & { warnings?: string[]; queued?: boolean; data?: Record<string, unknown> };

/** A queue answer as the forms' ActionState (a refusal keeps what was typed). */
export function outcomeState(outcome: WriteOutcome, fd?: FormData): QueuedActionState {
  if (outcome.ok && outcome.queued) return { ok: true, message: outcome.message, queued: true };
  if (outcome.ok) return { ok: true, message: outcome.message, warnings: outcome.warnings, data: outcome.data };
  const state: QueuedActionState = { ok: false, message: outcome.message };
  if (outcome.fieldErrors && Object.keys(outcome.fieldErrors).length) state.fieldErrors = outcome.fieldErrors;
  if (fd) state.values = formValues(fd);
  return state;
}
