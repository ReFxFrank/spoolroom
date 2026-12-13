import type { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/db/client";
import { actorMemberId } from "@/lib/auth/actor";
import { canDeleteMemberPasskey } from "@/lib/auth/household";
import { json, jsonError, readJson, rejectForeignOrigin, requireApiSession } from "@/lib/auth/http";
import { deletePasskey, getCredential, passkeyNicknameSchema, renamePasskey } from "@/lib/auth/passkeys";

const renameSchema = z.object({ nickname: passkeyNicknameSchema });

/** PATCH /api/auth/passkeys/:id — signed in; renames one of the caller's own passkeys (404 for anyone else's). */
export async function PATCH(request: NextRequest, ctx: RouteContext<"/api/auth/passkeys/[id]">) {
  const rejected = rejectForeignOrigin(request);
  if (rejected) return rejected;
  const session = await requireApiSession();
  if (session instanceof Response) return session;

  const { id } = await ctx.params;
  const parsed = renameSchema.safeParse(await readJson(request));
  if (!parsed.success) return jsonError(400, parsed.error.issues[0]?.message ?? "Invalid name.");
  const passkey = renamePasskey(getDb(), id, parsed.data.nickname, actorMemberId(session.actor));
  return passkey ? json({ passkey }) : jsonError(404, "Passkey not found.");
}

/**
 * DELETE /api/auth/passkeys/:id — signed in; deletes one of the caller's own passkeys (404 for
 * anyone else's). The owner's password always remains as a fallback; a member can't delete their
 * last way in (no password and no other passkey).
 */
export async function DELETE(request: NextRequest, ctx: RouteContext<"/api/auth/passkeys/[id]">) {
  const rejected = rejectForeignOrigin(request);
  if (rejected) return rejected;
  const session = await requireApiSession();
  if (session instanceof Response) return session;

  const { id } = await ctx.params;
  const db = getDb();
  const memberId = actorMemberId(session.actor);
  // Someone else's passkey is "not found", before any other answer.
  const credential = getCredential(db, id);
  if (!credential || credential.memberId !== memberId) return jsonError(404, "Passkey not found.");
  if (memberId !== null && !canDeleteMemberPasskey(db, memberId)) {
    return jsonError(409, "This is your only way to sign in. Set a password or add another passkey first.");
  }
  return deletePasskey(db, id, memberId) ? json({ ok: true as const }) : jsonError(404, "Passkey not found.");
}
