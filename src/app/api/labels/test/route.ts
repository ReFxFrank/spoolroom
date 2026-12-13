import { connection } from "next/server";
import { getDb } from "@/db/client";
import { jsonError, requireApiSession } from "@/lib/auth/http";
import { getLabelSettings } from "@/lib/inventory/settings";
import { pdfResponse, rejectForeignGetOrigin } from "@/lib/labels/http";
import { renderAlignmentTest } from "@/lib/labels/pdf";
import { parseAlignmentQuery } from "@/lib/labels/request";
import { getLabelTemplate } from "@/lib/labels/templates";

/**
 * GET /api/labels/test[?template=avery-5160][&x=0.5&y=-0.25]
 * Owner only. A plain-paper alignment test for a label sheet: every cell outline and center
 * crosshair (shifted by the saved nudge, or by x/y in mm to try a value before saving), plus a
 * 100 mm ruler each way and the "Print at 100% / Actual size" instruction.
 */
export async function GET(request: Request) {
  const session = await requireApiSession();
  if (session instanceof Response) return session;
  const foreign = rejectForeignGetOrigin(request);
  if (foreign) return foreign;

  const parsed = parseAlignmentQuery(new URL(request.url).searchParams);
  if (!parsed.ok) return jsonError(400, parsed.error);

  await connection();
  const settings = getLabelSettings(getDb());
  const template = getLabelTemplate(parsed.value.template ?? settings.templateId);
  const nudge = { ...settings.nudgeMm, ...parsed.value.nudge };
  const bytes = await renderAlignmentTest(template.id, nudge);
  return pdfResponse(bytes, `spoolroom-label-alignment-${template.sku}.pdf`);
}
