import { connection } from "next/server";
import { getDb } from "@/db/client";
import { requireApiSession } from "@/lib/auth/http";
import { formatDateInput } from "@/lib/format";
import { spoolsCsv } from "@/lib/inventory/csv";

/** GET /api/export/spools.csv — owner only; every spool (archived included) as CSV. */
export async function GET() {
  const session = await requireApiSession();
  if (session instanceof Response) return session;
  await connection();
  return new Response(spoolsCsv(getDb()), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="spoolroom-spools-${formatDateInput(new Date())}.csv"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
