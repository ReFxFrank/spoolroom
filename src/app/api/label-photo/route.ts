import { connection } from "next/server";
import { getDb } from "@/db/client";
import { NO_STORE, rejectForeignOrigin, requireApiSession } from "@/lib/auth/http";
import { logUnexpectedError } from "@/lib/inventory/errors";
import { getLabelClient } from "@/lib/label-photo/client";
import type { ParseLabelPhotoResponse } from "@/lib/label-photo/types";
import { handleLabelPhotoUpload } from "@/lib/label-photo/upload";

/**
 * POST /api/label-photo — owner only, same-origin only. Multipart field "image": the label photo
 * (JPEG, PNG or WebP, at most 4 MB; the app sends a downscaled JPEG). Reads the label with Claude
 * (or the e2e fake) and answers a ParseLabelPhotoResponse: the fields with confidences and ranked
 * candidates, or { ok: false, code, message }. Saves nothing but the spend log row; the photo is
 * never stored or logged. A route handler, not a Server Action, so a slow read doesn't block the
 * page's other actions and Cancel can abort the request (see src/lib/label-photo/upload.ts).
 */
export async function POST(request: Request) {
  const rejected = rejectForeignOrigin(request);
  if (rejected) return rejected;
  const session = await requireApiSession();
  if (session instanceof Response) return session;
  await connection();
  let body: ParseLabelPhotoResponse;
  try {
    body = await handleLabelPhotoUpload(request, { db: getDb(), client: getLabelClient() });
  } catch (e) {
    logUnexpectedError("label-photo", e);
    body = { ok: false, code: "api_error", message: "Something went wrong reading the label. Try again." };
  }
  return Response.json(body, { headers: NO_STORE });
}
