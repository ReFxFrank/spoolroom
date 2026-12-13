import { connection } from "next/server";
import { getDb } from "@/db/client";
import { json, jsonError, readJsonCapped, rejectForeignOrigin, requireApiSession } from "@/lib/auth/http";
import { applyOfflineWrite } from "@/lib/offline/server";

/**
 * POST /api/offline/write: one change from the phone's offline write queue (Phase 7), also used for
 * the same everyday writes while online (so a lost answer on a bad connection can be replayed
 * safely). Body: { key, op, payload, actor, at } (src/lib/offline/ops.ts). Signed-in people only
 * (owner or member); 401 without a session, so the phone keeps its queue and asks to sign in.
 * Answer: { status: "applied" | "rejected", ... }, always no-store.
 */
/** One queued change is a small JSON envelope; anything bigger is refused unread. */
const MAX_OFFLINE_WRITE_BYTES = 64 * 1024;

export async function POST(request: Request): Promise<Response> {
  const foreign = rejectForeignOrigin(request);
  if (foreign) return foreign;
  const session = await requireApiSession();
  if (session instanceof Response) return session;
  await connection();
  const body = await readJsonCapped(request, MAX_OFFLINE_WRITE_BYTES);
  if (body === "too_large") return jsonError(413, "That change is too large.");
  if (body === undefined) return jsonError(400, "Send the change as JSON.");
  return json(applyOfflineWrite(getDb(), body, { actor: session.actor, now: Date.now() }));
}
