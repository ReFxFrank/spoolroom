import { connection } from "next/server";
import { getDb } from "@/db/client";
import { jsonError, requireApiSession } from "@/lib/auth/http";
import { buildExport, parseExportKind } from "@/lib/export/service";
import { formatDateInput } from "@/lib/format";

/**
 * GET /api/export/<spools|purchases|prints|usage>[.csv]: the spreadsheet download. Any signed-in
 * person (members see all of this in the app); never cached. GET only, so no Origin check.
 */
export async function GET(_request: Request, ctx: RouteContext<"/api/export/[kind]">) {
  const session = await requireApiSession();
  if (session instanceof Response) return session;
  const { kind: raw } = await ctx.params;
  const kind = parseExportKind(raw);
  if (!kind) return jsonError(404, "Unknown export.");
  await connection();
  const now = new Date();
  return new Response(buildExport(getDb(), kind), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="spoolroom-${kind}-${formatDateInput(now)}.csv"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
