"use server";

// Maintenance jobs and their log. Everyday actions, open to every household member
// (requireSession); "Mark done" and new jobs record who did it (actorMemberId). Nothing here is
// owner-only.
import { redirect } from "next/navigation";
import { actionFail, actionOk, type ActionState } from "@/components/forms/action-state";
import { getDb } from "@/db/client";
import { actorMemberId } from "@/lib/auth/actor";
import { requireSession } from "@/lib/auth/session";
import { formDataToObject } from "@/lib/inventory/schemas";
import { acceptAccessorySuggestion, addSuggestedTasks, archiveTask, dismissAccessorySuggestion, createTask, markTaskDone, unarchiveTask, undoTaskDone, updateTask } from "@/lib/maintenance/service";
import { failure, idFrom, refreshEverything } from "../locations/_lib/action-helpers";

export async function createTaskAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requireSession();
  const raw = formDataToObject(formData);
  // One picker: "p:<id>" for a printer, "a:<id>" for a hotend or plate.
  const target = typeof raw.target === "string" ? raw.target : "";
  const m = /^([pa]):(\d{1,9})$/.exec(target);
  const input = { ...raw, printerId: m?.[1] === "p" ? m[2] : undefined, accessoryId: m?.[1] === "a" ? m[2] : undefined };
  try {
    createTask(getDb(), input, actorMemberId(session.actor));
  } catch (e) {
    return failure(e, formData);
  }
  refreshEverything();
  redirect("/maintenance");
}

export async function updateTaskAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = idFrom(formData, "id");
  if (!id) return actionFail("That maintenance job doesn't exist.");
  const raw = formDataToObject(formData);
  try {
    updateTask(getDb(), id, { title: raw.title, intervalHours: raw.intervalHours, hoursSinceDone: raw.hoursSinceDone, notes: raw.notes ?? "" });
  } catch (e) {
    return failure(e, formData);
  }
  refreshEverything();
  redirect("/maintenance");
}

export async function markTaskDoneAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requireSession();
  try {
    const log = markTaskDone(getDb(), formDataToObject(formData), actorMemberId(session.actor));
    refreshEverything();
    return actionOk(log.repeated ? `${log.title}: already marked done just now.` : `${log.title}: done. Counting starts again from 0 hours.`);
  } catch (e) {
    return failure(e, formData);
  }
}

export async function undoTaskDoneAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = idFrom(formData, "taskId");
  if (!id) return actionFail("That maintenance job doesn't exist.");
  try {
    const { title } = undoTaskDone(getDb(), id);
    refreshEverything();
    return actionOk(`${title}: undone.`);
  } catch (e) {
    return failure(e);
  }
}

export async function addSuggestedTasksAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requireSession();
  const printerId = idFrom(formData, "printerId");
  if (!printerId) return actionFail("That printer doesn't exist.");
  try {
    const n = addSuggestedTasks(getDb(), printerId, actorMemberId(session.actor));
    refreshEverything();
    return actionOk(n === 0 ? "This printer already has every suggested job." : `Added ${n} suggested job${n === 1 ? "" : "s"}. Change the hours to suit your printer.`);
  } catch (e) {
    return failure(e);
  }
}

export async function archiveTaskAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = idFrom(formData, "id");
  if (!id) return actionFail("That maintenance job doesn't exist.");
  try {
    const t = archiveTask(getDb(), id);
    refreshEverything();
    return actionOk(`${t.title} archived. Its history stays.`);
  } catch (e) {
    return failure(e);
  }
}

export async function unarchiveTaskAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = idFrom(formData, "id");
  if (!id) return actionFail("That maintenance job doesn't exist.");
  try {
    const t = unarchiveTask(getDb(), id);
    refreshEverything();
    return actionOk(`${t.title} is back on the list.`);
  } catch (e) {
    return failure(e);
  }
}

/** One suggested hotend/plate job: "Add it" (optionally with other hours) or "Dismiss". */
export async function accessorySuggestionAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requireSession();
  const raw = formDataToObject(formData);
  const input = { accessoryId: raw.accessoryId, key: raw.key, intervalHours: raw.intervalHours };
  try {
    if (raw.intent === "dismiss") {
      const { title } = dismissAccessorySuggestion(getDb(), input, actorMemberId(session.actor));
      refreshEverything();
      return actionOk(`${title}: dismissed. It won't be suggested again for this item.`);
    }
    const task = acceptAccessorySuggestion(getDb(), input, actorMemberId(session.actor));
    refreshEverything();
    return actionOk(`${task.title}: added, every ${task.intervalHours} h of this item's printing.`);
  } catch (e) {
    return failure(e, formData);
  }
}
