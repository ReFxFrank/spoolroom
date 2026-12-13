import { connection } from "next/server";
import { getDb } from "@/db/client";
import { requireApiSession } from "@/lib/auth/http";
import { formatDateInput } from "@/lib/format";
import { purchasesCsv } from "@/lib/inventory/csv";

/** GET /api/export/purchases.csv — owner only; every purchase as CSV. */
export async function GET() {
  const session = await requireApiSession();
  if (session instanceof Response) return session;
  await connection();
  return new Response(purchasesCsv(getDb()), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="spoolroom-purchases-${formatDateInput(new Date())}.csv"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
