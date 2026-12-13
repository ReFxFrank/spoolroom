"use server";

/*
 * Settings › Home Assistant (owner only): make a read-only token for the Home Assistant feed
 * (GET /api/ha/v1/state, docs/home-assistant.md), rename it, revoke it. Every action starts with
 * requireOwner(): a household member is redirected before anything runs. The token is returned once,
 * by the action that makes it; only its SHA-256 is stored and nothing logs it.
 */

import { refresh } from "next/cache";
import { actionFail, actionOk, formValues, type ActionState } from "@/components/forms/action-state";
import { getDb } from "@/db/client";
import { requireOwner } from "@/lib/auth/session";
import { HaTokenError, createHaToken, renameHaToken, revokeHaToken } from "@/lib/ha/tokens";
import { logUnexpectedError } from "@/lib/inventory/errors";

/** Result of "Make token": the token, shown once. */
export type HaTokenActionState = ActionState & { token?: string; name?: string };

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

function failure(e: unknown, formData?: FormData): ActionState {
  const values = formData ? formValues(formData) : undefined;
  if (e instanceof HaTokenError) return actionFail(e.message, e.field ? { [e.field]: e.message } : undefined, values);
  logUnexpectedError("ha", e);
  return actionFail("Something went wrong and nothing was saved. Try again.", undefined, values);
}

/** "Make token": a new named token, returned once. */
export async function createHaTokenAction(_prev: HaTokenActionState, formData: FormData): Promise<HaTokenActionState> {
  await requireOwner();
  try {
    const { token, summary } = createHaToken(getDb(), formText(formData, "name"));
    console.info(`[ha] access #${summary.id} made`);
    refresh();
    return { ok: true, message: `${summary.name} is ready. Copy the token now: SPOOLROOM shows it only once.`, token, name: summary.name };
  } catch (e) {
    return failure(e, formData);
  }
}

export async function renameHaTokenAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireOwner();
  const id = formId(formData, "tokenId");
  if (id === null) return actionFail("That token was already revoked.");
  try {
    const t = renameHaToken(getDb(), id, formText(formData, "name"));
    refresh();
    return actionOk(`Renamed to ${t.name}`);
  } catch (e) {
    return failure(e, formData);
  }
}

/** "Revoke": the token stops working at once; Home Assistant's next update gets 401. */
export async function revokeHaTokenAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireOwner();
  const id = formId(formData, "tokenId");
  if (id === null) return actionFail("That token was already revoked.");
  try {
    const t = revokeHaToken(getDb(), id);
    console.info(`[ha] access #${t.id} revoked`);
    refresh();
    return actionOk(`${t.name} revoked. Anything using it gets "not valid" from now on.`);
  } catch (e) {
    return failure(e);
  }
}
