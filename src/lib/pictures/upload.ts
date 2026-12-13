/**
 * The body of POST /api/pictures (own photo upload), separated from Next so it can be tested with a
 * plain Request. The route checks Origin and the session before this runs.
 *
 * A route handler rather than a Server Action: Server Actions cap bodies at 1 MB and run one at a
 * time per page. The browser downscales the photo first (long edge 1568 px JPEG, like label
 * photos); the server reads at most 5 MB plus multipart framing, checks the type and magic bytes,
 * re-encodes it to WebP (image.ts) and keeps only those files.
 */
import "server-only";
import type { DbLike } from "@/lib/inventory/db";
import { isInventoryError } from "@/lib/inventory/errors";
import { readBodyCapped } from "@/lib/inventory/restore-upload";
import { PictureImageError, isAllowedImageType } from "./image";
import { setOwnPictureUpload } from "./service";
import { parseSubject, PICTURE_UPLOAD_MAX_BYTES, type PictureRef } from "./types";

const MULTIPART_OVERHEAD = 16 * 1024;

export type PictureUploadResponse = { ok: true; picture: PictureRef } | { ok: false; message: string };

export async function handlePictureUpload(request: Request, deps: { db: DbLike; memberId: number | null; now?: number }): Promise<{ status: number; body: PictureUploadResponse }> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("multipart/form-data")) return { status: 400, body: { ok: false, message: "Take or choose a photo first." } };
  const raw = await readBodyCapped(request, PICTURE_UPLOAD_MAX_BYTES + MULTIPART_OVERHEAD);
  if (!raw) return { status: 413, body: { ok: false, message: "That photo is larger than 5 MB." } };
  let form: FormData;
  try {
    form = await new Response(raw as Uint8Array<ArrayBuffer>, { headers: { "content-type": contentType } }).formData();
  } catch {
    return { status: 400, body: { ok: false, message: "Take or choose a photo first." } };
  }
  const subject = parseSubject(form.get("subjectKind"), form.get("subjectId"));
  if (!subject) return { status: 400, body: { ok: false, message: "That item doesn't exist." } };
  const file = form.get("image");
  if (!(file instanceof Blob) || file.size === 0) return { status: 400, body: { ok: false, message: "Take or choose a photo first." } };
  if (file.size > PICTURE_UPLOAD_MAX_BYTES) return { status: 413, body: { ok: false, message: "That photo is larger than 5 MB." } };
  if (!isAllowedImageType(file.type)) return { status: 415, body: { ok: false, message: "Only JPEG, PNG, WebP or AVIF photos can be used." } };
  try {
    const picture = await setOwnPictureUpload(deps.db, subject, Buffer.from(await file.arrayBuffer()), file.type, deps.memberId, deps.now);
    return { status: 200, body: { ok: true, picture } };
  } catch (e) {
    if (e instanceof PictureImageError) return { status: 422, body: { ok: false, message: e.message } };
    if (isInventoryError(e)) return { status: e.code === "not_found" ? 404 : 400, body: { ok: false, message: e.message } };
    throw e;
  }
}
