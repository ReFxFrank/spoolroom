"use server";

/*
 * Projects: make, rename, finish, delete, and put prints in one (src/lib/projects). Open to every
 * household member (session only); who made a project or added a print is kept for attribution.
 * Nothing here touches a print, a spool or a booking: a project only groups prints.
 */

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionFail, actionOk, formValues, type ActionState } from "@/components/forms/action-state";
import { getDb } from "@/db/client";
import { actorMemberId } from "@/lib/auth/actor";
import { requireSession } from "@/lib/auth/session";
import { isInventoryError, logUnexpectedError } from "@/lib/inventory/errors";
import { createProject, deleteProject, setPrintsProject, setProjectStatus, updateProject } from "@/lib/projects/service";

const GENERIC_ERROR = "Something went wrong and nothing was saved. Try again.";
/** Most prints one bulk "Add to project" takes (the Prints list shows at most 1000). */
const MAX_BULK = 1000;

function positiveId(value: FormDataEntryValue | null): number | null {
  const s = typeof value === "string" ? value.trim() : "";
  if (!/^\d{1,9}$/.test(s)) return null;
  const n = Number(s);
  return n > 0 ? n : null;
}

function text(formData: FormData, name: string): string {
  const v = formData.get(name);
  return typeof v === "string" ? v : "";
}

function failure(error: unknown, formData: FormData): ActionState {
  if (isInventoryError(error)) return actionFail(error.message, error.fieldErrors, formValues(formData));
  logUnexpectedError("projects", error);
  return actionFail(GENERIC_ERROR, undefined, formValues(formData));
}

function refresh() {
  revalidatePath("/projects", "layout");
  revalidatePath("/prints", "layout");
}

/**
 * Which project a print form picked: `project` = an id, "none" (out of any project) or "new" with
 * `newName` (made right here). Returns the project id (null = none) or a failure.
 */
function pickedProject(formData: FormData, by: number | null): { projectId: number | null; created: boolean } | { fail: ActionState } {
  const choice = text(formData, "project").trim();
  if (choice === "none") return { projectId: null, created: false };
  if (choice === "new") {
    try {
      return { projectId: createProject(getDb(), { name: text(formData, "newName") }, by).id, created: true };
    } catch (error) {
      if (isInventoryError(error) && error.field === "name") {
        return { fail: actionFail(error.message, { newName: error.message }, formValues(formData)) };
      }
      return { fail: failure(error, formData) };
    }
  }
  const id = positiveId(choice);
  if (!id) {
    const message = "Pick a project.";
    return { fail: actionFail(message, { project: message }, formValues(formData)) };
  }
  return { projectId: id, created: false };
}

/** /projects: a new project, then its page. */
export async function createProjectAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requireSession();
  let id: number;
  try {
    id = createProject(getDb(), { name: text(formData, "name"), note: text(formData, "note") }, actorMemberId(session.actor)).id;
  } catch (error) {
    return failure(error, formData);
  }
  refresh();
  redirect(`/projects/${id}`);
}

export async function updateProjectAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = positiveId(formData.get("projectId"));
  if (!id) return actionFail("That project doesn't exist any more.");
  try {
    updateProject(getDb(), id, { name: text(formData, "name"), note: text(formData, "note") });
  } catch (error) {
    return failure(error, formData);
  }
  refresh();
  return actionOk("Project saved");
}

/** Mark done (`status=done`) or reopen (`status=active`). */
export async function setProjectStatusAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = positiveId(formData.get("projectId"));
  const status = text(formData, "status");
  if (!id) return actionFail("That project doesn't exist any more.");
  if (status !== "active" && status !== "done") return actionFail(GENERIC_ERROR);
  try {
    setProjectStatus(getDb(), id, status);
  } catch (error) {
    return failure(error, formData);
  }
  refresh();
  return actionOk(status === "done" ? "Marked done" : "Reopened");
}

/** Deletes the project (the grouping only), then back to /projects. */
export async function deleteProjectAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const id = positiveId(formData.get("projectId"));
  if (!id) return actionFail("That project doesn't exist any more.");
  try {
    deleteProject(getDb(), id);
  } catch (error) {
    return failure(error, formData);
  }
  refresh();
  redirect("/projects?deleted=1");
}

/** A print's page: put the print in a project, a new one, or none. */
export async function setPrintProjectAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requireSession();
  const printId = positiveId(formData.get("printId"));
  if (!printId) return actionFail("That print doesn't exist any more.");
  const by = actorMemberId(session.actor);
  const picked = pickedProject(formData, by);
  if ("fail" in picked) return picked.fail;
  try {
    setPrintsProject(getDb(), [printId], picked.projectId, by);
  } catch (error) {
    return failure(error, formData);
  }
  refresh();
  return actionOk(picked.projectId === null ? "Taken out of its project" : picked.created ? "Project made, print added" : "Print added to the project");
}

/** The Prints list in select mode: the ticked prints into a project (or a new one), then its page. */
export async function addPrintsToProjectAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requireSession();
  const ids = formData
    .getAll("printIds")
    .map((v) => positiveId(v))
    .filter((v): v is number => v !== null);
  if (ids.length === 0) return actionFail("Tick at least one print.", undefined, formValues(formData));
  if (ids.length > MAX_BULK) return actionFail(`Pick at most ${MAX_BULK} prints at a time.`, undefined, formValues(formData));
  const by = actorMemberId(session.actor);
  const picked = pickedProject(formData, by);
  if ("fail" in picked) return picked.fail;
  if (picked.projectId === null) return actionFail("Pick a project.", { project: "Pick a project." }, formValues(formData));
  try {
    setPrintsProject(getDb(), ids, picked.projectId, by);
  } catch (error) {
    return failure(error, formData);
  }
  refresh();
  redirect(`/projects/${picked.projectId}?added=${ids.length}`);
}
