import { connection } from "next/server";
import { getDb } from "@/db/client";
import { jsonError, requireApiSession } from "@/lib/auth/http";
import { formatDateInput } from "@/lib/format";
import { isInventoryError } from "@/lib/inventory/errors";
import { getLabelSettings, labelStartCell } from "@/lib/inventory/settings";
import { getLabelData, listUnlabeledSpools, type LabelData } from "@/lib/labels/data";
import { pdfResponse, rejectForeignGetOrigin } from "@/lib/labels/http";
import { LabelRenderError, renderLabelSheets } from "@/lib/labels/pdf";
import { LABEL_HEADERS, MAX_LABEL_IDS, parseLabelsQuery } from "@/lib/labels/request";
import { cellsPerSheet, getLabelTemplate } from "@/lib/labels/templates";

/**
 * GET /api/labels?ids=1,2,3 | ?scope=unlabeled[&open=1]  [&template=avery-5160] [&start=0] [&outline=1]
 * Owner only. A letter-size label sheet PDF, inline, never cached. `start` is the 0-based cell on
 * the first page (default: the remembered next free cell for that template). Reading this does not
 * mark anything printed; the UI does that once the owner confirms the sheet came out right.
 * The X-Spoolroom-Label-* headers say which spools (in order), the template and the start cell.
 */
export async function GET(request: Request) {
  const session = await requireApiSession();
  if (session instanceof Response) return session;
  const foreign = rejectForeignGetOrigin(request);
  if (foreign) return foreign;

  const parsed = parseLabelsQuery(new URL(request.url).searchParams);
  if (!parsed.ok) return jsonError(400, parsed.error);
  const query = parsed.value;

  await connection();
  const db = getDb();
  const settings = getLabelSettings(db);
  const template = getLabelTemplate(query.template ?? settings.templateId);
  const start = query.start ?? labelStartCell(settings, template.id);
  const perSheet = cellsPerSheet(template);
  if (start >= perSheet) return jsonError(400, `Start at a label between 1 and ${perSheet} on this sheet.`);

  let labels: LabelData[];
  let truncated = false;
  try {
    if ("ids" in query.selection) {
      labels = getLabelData(db, query.selection.ids);
    } else {
      const all = listUnlabeledSpools(db, { includeOpen: query.selection.includeOpen });
      truncated = all.length > MAX_LABEL_IDS;
      labels = all.slice(0, MAX_LABEL_IDS);
    }
  } catch (e) {
    if (isInventoryError(e)) return jsonError(e.code === "not_found" ? 404 : 400, e.message);
    throw e;
  }
  if (labels.length === 0) {
    return jsonError(404, "ids" in query.selection ? "Those spools are archived, so there's nothing to print." : "Every spool already has a label.");
  }

  let bytes: Uint8Array;
  try {
    bytes = await renderLabelSheets({
      labels,
      templateId: template.id,
      startCell: start,
      nudgeMm: settings.nudgeMm,
      showOutlines: query.outline,
    });
  } catch (e) {
    if (e instanceof LabelRenderError) return jsonError(400, e.message);
    throw e;
  }

  return pdfResponse(bytes, `spoolroom-labels-${formatDateInput(new Date())}.pdf`, {
    [LABEL_HEADERS.ids]: labels.map((l) => l.spoolId).join(","),
    [LABEL_HEADERS.count]: String(labels.length),
    [LABEL_HEADERS.template]: template.id,
    [LABEL_HEADERS.start]: String(start),
    ...(truncated ? { [LABEL_HEADERS.truncated]: "1" } : {}),
  });
}
