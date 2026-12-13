"use server";

/*
 * Settings > People (owner only): the owner's display name, invites and removing members. Every
 * action here starts with requireOwner(): a household member is redirected before anything runs.
 */

import { headers } from "next/headers";
import { refresh } from "next/cache";
import { actionFail, actionOk, formValues, type ActionState } from "@/components/forms/action-state";
import { getDb } from "@/db/client";
import { getAppOrigin } from "@/lib/auth/config";
import {
  HouseholdError,
  createInvite,
  getActiveMember,
  inviteUrl,
  reissueInvite,
  removeMember,
  revokeInvite,
  saveOwnerDisplayName,
  type InviteSummary,
} from "@/lib/auth/household";
import { requireOwner } from "@/lib/auth/session";
import { isInventoryError, logUnexpectedError } from "@/lib/inventory/errors";

/** Result of making an invite: the link is shown once (only its hash is stored). */
export type InviteActionState = ActionState & { url?: string; invite?: InviteSummary };

function formText(formData: FormData, key: string): string {
  const v = formData.get(key);
  return typeof v === "string" ? v : "";
}

function formId(formData: FormData, key: string): number | null {
  const v = formText(formData, key).trim();
  if (!/^\d{1,9}$/.test(v)) return null;
  const n = Number(v);
  return n > 0 ? n : null;
}

/** APP_URL's origin; in development without APP_URL, the origin the request came from. */
async function linkOrigin(): Promise<string> {
  return getAppOrigin() ?? (await headers()).get("origin") ?? "http://localhost:3000";
}

function failure(scope: string, e: unknown, formData?: FormData): ActionState {
  const values = formData ? formValues(formData) : undefined;
  if (e instanceof HouseholdError) return actionFail(e.message, e.field ? { [e.field]: e.message } : undefined, values);
  if (isInventoryError(e)) {
    const fieldErrors = e.fieldErrors ?? (e.field ? { [e.field]: e.message } : undefined);
    return actionFail(e.message, fieldErrors, values);
  }
  logUnexpectedError(scope, e);
  return actionFail("Something went wrong and nothing was saved. Try again.", undefined, values);
}

/** "Your name": how the owner appears in "by <name>" and on invite pages. */
export async function saveOwnerNameAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireOwner();
  try {
    saveOwnerDisplayName(getDb(), formText(formData, "ownerName"));
  } catch (e) {
    return failure("people", e, formData);
  }
  refresh();
  return actionOk("Name saved");
}

/** "Invite someone": a one-time link for the named person, valid 24 hours. */
export async function createInviteAction(_prev: InviteActionState, formData: FormData): Promise<InviteActionState> {
  await requireOwner();
  try {
    const { token, invite } = createInvite(getDb(), { displayName: formText(formData, "displayName") });
    refresh();
    return { ok: true, message: `Invite for ${invite.displayName} ready`, url: inviteUrl(await linkOrigin(), token), invite };
  } catch (e) {
    return failure("people", e, formData);
  }
}

/** A fresh link for an open invite (the old link stops working). */
export async function reissueInviteAction(_prev: InviteActionState, formData: FormData): Promise<InviteActionState> {
  await requireOwner();
  const id = formId(formData, "inviteId");
  if (id === null) return actionFail("That invite doesn't exist.");
  try {
    const { token, invite } = reissueInvite(getDb(), id);
    refresh();
    return { ok: true, message: `New link for ${invite.displayName} ready`, url: inviteUrl(await linkOrigin(), token), invite };
  } catch (e) {
    return failure("people", e);
  }
}

/** Revokes an open invite: its link stops working at once. */
export async function revokeInviteAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireOwner();
  const id = formId(formData, "inviteId");
  if (id === null || !revokeInvite(getDb(), id)) return actionFail("That invite was already used, revoked or has expired.");
  refresh();
  return actionOk("Invite revoked");
}

/** Removes a member: signed out everywhere at once, passkeys deleted, can't sign in again. */
export async function removeMemberAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireOwner();
  const id = formId(formData, "memberId");
  const db = getDb();
  const member = id === null ? undefined : getActiveMember(db, id);
  if (!member || !removeMember(db, member.id)) return actionFail("That person was already removed.");
  console.info(`[auth] household member ${member.id} removed`);
  refresh();
  return actionOk(`${member.displayName} removed and signed out`);
}
