import { connection, type NextRequest } from "next/server";
import { getDb } from "@/db/client";
import { NO_STORE, rejectForeignOrigin, requireApiOwner } from "@/lib/auth/http";
import { processRestoreUpload } from "@/lib/inventory/restore-upload";

/**
 * POST /api/backup/restore — owner only (403 for household members), same-origin only. Multipart: "file" (the JSON backup,
 * max 25 MB) and "confirm" (must be "RESTORE"). Snapshots the database file first, then replaces
 * all inventory data in one transaction. Responds { ok, counts, snapshot } or { error }.
 */
export async function POST(request: NextRequest) {
  const rejected = rejectForeignOrigin(request);
  if (rejected) return rejected;
  const session = await requireApiOwner();
  if (session instanceof Response) return session;
  await connection();
  const result = await processRestoreUpload(request, getDb());
  return Response.json(result.body, { status: result.status, headers: NO_STORE });
}
