import { connection } from "next/server";
import { getDb } from "@/db/client";
import { json, requireApiSession } from "@/lib/auth/http";
import { buildOfflineSnapshot } from "@/lib/offline/snapshot";

/**
 * GET /api/offline/snapshot: the signed-in person's spool index and locations for offline scanning
 * and quick actions (src/lib/offline/snapshot-types.ts). no-store; the service worker never caches
 * /api/*. The phone keeps it in IndexedDB and deletes it on sign-out. No secrets in it.
 */
export async function GET(): Promise<Response> {
  const session = await requireApiSession();
  if (session instanceof Response) return session;
  await connection();
  return json(buildOfflineSnapshot(getDb(), session.actor, Date.now()));
}
