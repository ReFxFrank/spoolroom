import { connection } from "next/server";
import { getDb } from "@/db/client";
import { unreadAlertCount } from "@/lib/alerts/service";
import { actorMemberId } from "@/lib/auth/actor";
import { json, requireApiSession } from "@/lib/auth/http";
import { countToBuy } from "@/lib/shopping/service";

/**
 * GET /api/alerts/badge — signed in (owner or member). The in-app badge on the Shopping tab:
 * `alerts` = open alerts this person hasn't seen yet (read state is per person), `toBuy` = shopping items still to buy. No-store.
 */
export async function GET() {
  const session = await requireApiSession();
  if (session instanceof Response) return session;
  await connection();
  const db = getDb();
  return json({ alerts: unreadAlertCount(db, actorMemberId(session.actor)), toBuy: countToBuy(db) });
}
