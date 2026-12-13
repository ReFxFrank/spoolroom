import { connection } from "next/server";
import { getDb } from "@/db/client";
import { actorMemberId } from "@/lib/auth/actor";
import { NO_STORE, rejectForeignOrigin, requireApiSession } from "@/lib/auth/http";
import { logUnexpectedError } from "@/lib/inventory/errors";
import { handlePictureUpload } from "@/lib/pictures/upload";

/**
 * POST /api/pictures — signed in (owner or household member), same origin only. Multipart fields
 * "subjectKind" (product | accessory), "subjectId" and "image" (JPEG, PNG, WebP or AVIF, at most
 * 5 MB; the app sends a downscaled JPEG). Stores it as the item's own picture (re-encoded WebP
 * files under the data volume) and answers { ok, picture } or { ok: false, message }.
 */
export async function POST(request: Request) {
  const rejected = rejectForeignOrigin(request);
  if (rejected) return rejected;
  const session = await requireApiSession();
  if (session instanceof Response) return session;
  await connection();
  try {
    const { status, body } = await handlePictureUpload(request, { db: getDb(), memberId: actorMemberId(session.actor) });
    return Response.json(body, { status, headers: NO_STORE });
  } catch (e) {
    logUnexpectedError("pictures", e);
    return Response.json({ ok: false, message: "Something went wrong saving the photo. Try again." }, { status: 500, headers: NO_STORE });
  }
}
