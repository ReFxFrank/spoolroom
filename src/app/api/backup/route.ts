import { connection } from "next/server";
import { getDb } from "@/db/client";
import { requireApiOwner } from "@/lib/auth/http";
import { formatDateInput } from "@/lib/format";
import { backupCounts, exportBackup } from "@/lib/inventory/backup";

/** GET /api/backup — owner only (403 for household members); downloads every inventory row as JSON (auth tables excluded). */
export async function GET() {
  const session = await requireApiOwner();
  if (session instanceof Response) return session;
  await connection();
  const now = new Date();
  const backup = exportBackup(getDb(), now);
  const counts = backupCounts(backup);
  console.info(`[backup] exported: ${Object.entries(counts).map(([t, n]) => `${t}=${n}`).join(" ")}`);
  return new Response(JSON.stringify(backup, null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="spoolroom-backup-${formatDateInput(now)}.json"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
