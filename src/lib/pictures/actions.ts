"use server";

// Picture actions: "Find picture" (official, from the store page), "Use a link" (own) and
// "Remove my photo". Everyday actions open to every household member (requireSession); an own
// picture records who set it. Uploads go through POST /api/pictures (bodies over 1 MB).
import { revalidatePath } from "next/cache";
import { connection } from "next/server";
import { actionFail, actionOk, type ActionState } from "@/components/forms/action-state";
import { getDb } from "@/db/client";
import { actorMemberId } from "@/lib/auth/actor";
import { requireSession } from "@/lib/auth/session";
import { isInventoryError, logUnexpectedError } from "@/lib/inventory/errors";
import { defaultPictureDeps, findOfficialPicture, removeOwnPicture, setOwnPictureLink } from "./service";
import { parseSubject } from "./types";

function subjectFrom(formData: FormData) {
  return parseSubject(formData.get("subjectKind"), formData.get("subjectId"));
}

function fail(e: unknown): ActionState {
  if (isInventoryError(e)) return actionFail(e.message, e.field ? { [e.field]: e.message } : undefined);
  logUnexpectedError("pictures", e);
  return actionFail("Something went wrong with the picture. Try again.");
}

export async function findPictureAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const subject = subjectFrom(formData);
  if (!subject) return actionFail("That item doesn't exist.");
  await connection();
  try {
    const outcome = await findOfficialPicture(getDb(), subject, defaultPictureDeps());
    revalidatePath("/", "layout");
    switch (outcome) {
      case "ready":
        return actionOk("Found the official picture.");
      case "none":
        return actionFail("The store page has no picture SPOOLROOM can use. The drawing stays; you can add your own photo.");
      case "retry":
      case "failed":
        return actionFail("Couldn't get the picture from the store right now. SPOOLROOM tries again later.");
      default:
        return actionFail("Nothing to look up.");
    }
  } catch (e) {
    return fail(e);
  }
}

export async function setPictureLinkAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requireSession();
  const subject = subjectFrom(formData);
  if (!subject || subject.kind === "catalog") return actionFail("That item doesn't exist.");
  const url = formData.get("url");
  if (typeof url !== "string" || url.trim() === "") return actionFail("Paste the picture's address (https://…).", { url: "Paste an address." });
  await connection();
  try {
    await setOwnPictureLink(getDb(), subject, url, actorMemberId(session.actor), defaultPictureDeps());
    revalidatePath("/", "layout");
    return actionOk("Picture saved.");
  } catch (e) {
    return fail(e);
  }
}

export async function removeOwnPictureAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireSession();
  const subject = subjectFrom(formData);
  if (!subject || subject.kind === "catalog") return actionFail("That item doesn't exist.");
  await connection();
  try {
    removeOwnPicture(getDb(), subject);
    revalidatePath("/", "layout");
    return actionOk("Your photo was removed.");
  } catch (e) {
    return fail(e);
  }
}
