/**
 * The body of POST /api/label-photo, separated from Next so it can be tested with a plain Request.
 * The route checks Origin and the session before this runs.
 *
 * A route handler rather than a Server Action: Next runs a page's Server Actions one at a time,
 * so a 5-60 s read would hold up every other action on the page (catalog search, learn, save),
 * and Cancel could not free it. A fetch is outside that queue and the client can abort it. The
 * read itself still finishes on the server and its cost is logged (the lock stays held until then).
 *
 * Steps: refuse when a read is running, read the body capped at the photo limit plus multipart
 * framing (never buffer more), parse the form, validate the image (type, size, magic bytes), then
 * check "busy" again and enter the read with no await in between, so two requests can't both pass
 * the one-at-a-time check. The photo stays in memory only: never stored, never logged.
 */
import "server-only";
import { getLabelPhotoSettings } from "@/lib/inventory/settings";
import { readBodyCapped } from "@/lib/inventory/restore-upload";
import type { DbLike } from "@/lib/inventory/db";
import { labelPhotoLock, type AsyncLock } from "./cap";
import { readLabelImage } from "./image";
import type { LabelClient } from "./parser";
import { readLabelPhoto } from "./service";
import { LABEL_PHOTO_MAX_BYTES, type ParseLabelPhotoResponse } from "./types";

/** Multipart framing around the one file field. */
const MULTIPART_OVERHEAD = 16 * 1024;

export const BUSY_RESPONSE: ParseLabelPhotoResponse = {
  ok: false,
  code: "rate_limited",
  message: "Still reading the last photo. Wait a few seconds and try again.",
};

const TOO_LARGE: ParseLabelPhotoResponse = {
  ok: false,
  code: "too_large",
  message: `That photo is too large (the limit is ${LABEL_PHOTO_MAX_BYTES / (1024 * 1024)} MB). Try again; the app shrinks photos before sending.`,
};

const NOT_A_FORM: ParseLabelPhotoResponse = { ok: false, code: "bad_image", message: "Take or choose a photo first." };

export interface LabelUploadDeps {
  db: DbLike;
  client: LabelClient | null;
  now?: () => Date;
  lock?: AsyncLock;
}

/** Reads one uploaded label photo. Always answers with a ParseLabelPhotoResponse (HTTP 200). */
export async function handleLabelPhotoUpload(request: Request, deps: LabelUploadDeps): Promise<ParseLabelPhotoResponse> {
  const lock = deps.lock ?? labelPhotoLock;
  // Cheap early refusals, before the body is read.
  if (lock.busy) return BUSY_RESPONSE;
  if (!getLabelPhotoSettings(deps.db).enabled) {
    return { ok: false, code: "disabled", message: "Label reading is turned off in Settings." };
  }
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("multipart/form-data")) return NOT_A_FORM;

  const body = await readBodyCapped(request, LABEL_PHOTO_MAX_BYTES + MULTIPART_OVERHEAD);
  if (!body) return TOO_LARGE;
  let form: FormData;
  try {
    form = await new Response(body as Uint8Array<ArrayBuffer>, { headers: { "content-type": contentType } }).formData();
  } catch {
    return NOT_A_FORM;
  }
  const image = await readLabelImage(form.get("image"));
  if (!image.ok) return { ok: false, code: image.code, message: image.message };

  // Check-and-enter with no await in between: readLabelPhoto reaches lock.runExclusive (which
  // marks the lock busy) synchronously, so a second request can't slip past this check.
  if (lock.busy) return BUSY_RESPONSE;
  return readLabelPhoto(
    { db: deps.db, client: deps.client, now: deps.now, lock },
    { mediaType: image.mediaType, base64: image.bytes.toString("base64") },
  );
}
