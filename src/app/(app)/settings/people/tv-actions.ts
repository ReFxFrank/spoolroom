"use server";

/*
 * Settings › People › TVs (owner only): pair a Roku TV by the code it shows, name it, revoke it,
 * cancel every waiting code at once.
 * Every action starts with requireOwner(): a household member is redirected before anything runs.
 * Wrong codes are throttled per IP and per session (src/lib/tv/pairing.ts).
 */

import { headers } from "next/headers";
import { refresh } from "next/cache";
import { actionFail, actionOk, formValues, type ActionState } from "@/components/forms/action-state";
import { getDb } from "@/db/client";
import { actorMemberId } from "@/lib/auth/actor";
import { getClientIp } from "@/lib/auth/client-ip";
import { requireOwner } from "@/lib/auth/session";
import type { AuthSession } from "@/lib/auth/types";
import { logUnexpectedError } from "@/lib/inventory/errors";
import {
  approvePairing,
  cancelPendingPairings,
  declinePairing,
  lookupPairing,
  renameTv,
  revokeTv,
  TvError,
  type CodeScope,
  type PendingPairingView,
} from "@/lib/tv/pairing";

/** Step 1 result: the TV that shows the code (name and model it sent), for Approve / Decline. */
export type TvCodeState = ActionState & { pairing?: PendingPairingView };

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

async function codeScope(session: AuthSession): Promise<CodeScope> {
  return { ip: getClientIp(await headers()), sessionKey: session.sessionId };
}

function failure(e: unknown, formData?: FormData): ActionState {
  const values = formData ? formValues(formData) : undefined;
  if (e instanceof TvError) return actionFail(e.message, e.field ? { [e.field]: e.message } : undefined, values);
  logUnexpectedError("tv", e);
  return actionFail("Something went wrong and nothing was saved. Try again.", undefined, values);
}

/** "Pair a TV", step 1: finds the TV showing this code and shows what it sent. */
export async function lookupTvCodeAction(_prev: TvCodeState, formData: FormData): Promise<TvCodeState> {
  const session = await requireOwner();
  try {
    const pairing = lookupPairing(getDb(), formText(formData, "code"), await codeScope(session));
    return { ok: true, pairing };
  } catch (e) {
    return failure(e, formData);
  }
}

/** "Approve": the TV gets its view-only token on its next poll (within a few seconds). */
export async function approveTvAction(_prev: TvCodeState, formData: FormData): Promise<TvCodeState> {
  const session = await requireOwner();
  try {
    const tv = approvePairing(
      getDb(),
      { code: formText(formData, "code"), name: formText(formData, "name") },
      await codeScope(session),
      { actorMemberId: actorMemberId(session.actor) },
    );
    console.info(`[tv] TV ${tv.id} approved`);
    refresh();
    return { ok: true, message: `${tv.name} paired. It shows the dashboard in a few seconds.` };
  } catch (e) {
    return failure(e, formData);
  }
}

/** "Decline": the code stops working and the TV shows a new one. */
export async function declineTvAction(_prev: TvCodeState, formData: FormData): Promise<TvCodeState> {
  const session = await requireOwner();
  try {
    const pairing = declinePairing(getDb(), { code: formText(formData, "code") }, await codeScope(session), {
      actorMemberId: actorMemberId(session.actor),
    });
    return { ok: true, message: `Declined. ${pairing.deviceName} shows a new code.` };
  } catch (e) {
    return failure(e, formData);
  }
}

export async function renameTvAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireOwner();
  const id = formId(formData, "tvId");
  if (id === null) return actionFail("That TV isn't paired anymore.");
  try {
    const tv = renameTv(getDb(), id, formText(formData, "name"));
    refresh();
    return actionOk(`Renamed to ${tv.name}`);
  } catch (e) {
    return failure(e, formData);
  }
}

/** "Revoke": the TV's token stops working; on its next refresh it shows the pairing screen. */
export async function revokeTvAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireOwner();
  const id = formId(formData, "tvId");
  if (id === null) return actionFail("That TV isn't paired anymore.");
  try {
    const tv = revokeTv(getDb(), id);
    console.info(`[tv] TV ${tv.id} revoked`);
    refresh();
    return actionOk(`${tv.name} removed. It goes back to the pairing screen.`);
  } catch (e) {
    return failure(e);
  }
}

/**
 * "Cancel all waiting codes": every code a TV is showing stops working (e.g. codes the owner didn't ask
 * for filling the pool). Their own TV just shows a new code on its next poll.
 */
export async function cancelPendingTvCodesAction(): Promise<ActionState> {
  const session = await requireOwner();
  try {
    const n = cancelPendingPairings(getDb(), { actorMemberId: actorMemberId(session.actor) });
    if (n > 0) console.info(`[tv] ${n} waiting pairing code${n === 1 ? "" : "s"} cancelled`);
    refresh();
    return actionOk(n === 0 ? "No codes were waiting." : `Cancelled ${n} waiting code${n === 1 ? "" : "s"}. A TV that still wants to pair shows a new one.`);
  } catch (e) {
    return failure(e);
  }
}
