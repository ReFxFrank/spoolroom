/**
 * Browser-side plumbing for label photos (no directive, no React): the shared status cache and the
 * upload. Imported only by client components (LabelPhotoButton, LabelPhotoSettings).
 *
 * Status: one cache for every photo button on the page, kept 30 s and read again after each read
 * (spend changed). Settings clears it after a save, and a cached status that would disable the
 * button is never trusted on mount: the owner turning reading back on or raising the cap must show at
 * once on the page the owner returns to.
 *
 * Upload: POST /api/label-photo with fetch, not a Server Action. Next runs a page's Server Actions
 * one at a time, so a slow read would hold up every other action on the page (catalog search,
 * learning a barcode, saving), and an action can't be aborted. Cancel aborts this request; the
 * read still finishes on the server and is logged (the server refuses another until then).
 */
import { labelPhotoStatusAction } from "@/lib/label-photo/actions";
import type { LabelPhotoErrorCode, LabelPhotoStatus, ParseLabelPhotoResponse } from "@/lib/label-photo/types";
import { labelPhotoBlock } from "./label-photo-logic";

export const LABEL_PHOTO_UPLOAD_URL = "/api/label-photo";

const STATUS_TTL_MS = 30_000;
let statusCache: { at: number; promise: Promise<LabelPhotoStatus | null> } | null = null;

/** The label photo status, shared across the page. A failed read gives null (the server decides on a read). */
export function loadLabelPhotoStatus(force = false): Promise<LabelPhotoStatus | null> {
  const now = Date.now();
  if (!force && statusCache && now - statusCache.at < STATUS_TTL_MS) return statusCache.promise;
  const promise = labelPhotoStatusAction().catch(() => null);
  statusCache = { at: now, promise };
  return promise;
}

/** Forget the cached status (Settings saved, or a read changed the spend). */
export function invalidateLabelPhotoStatus(): void {
  statusCache = null;
}

/**
 * The status a button shows on mount: the cached one when it allows reading, else a fresh read,
 * so a stale "off" or "limit reached" from before a Settings change is never shown.
 */
export async function labelPhotoStatusForMount(): Promise<LabelPhotoStatus | null> {
  const cached = await loadLabelPhotoStatus(false);
  if (cached && labelPhotoBlock(cached) !== null) return loadLabelPhotoStatus(true);
  return cached;
}

export type UploadOutcome =
  | ParseLabelPhotoResponse
  /** The request was cancelled (Cancel); nothing to show. */
  | { ok: false; code: "aborted"; message: string }
  /** No answer from SPOOLROOM (offline, or a response that isn't a read result). */
  | { ok: false; code: "network"; message: string };

const SERVER_CODES: ReadonlySet<string> = new Set<LabelPhotoErrorCode>([
  "not_configured",
  "disabled",
  "over_cap",
  "too_large",
  "bad_image",
  "refused",
  "unreadable",
  "cut_off",
  "rate_limited",
  "hourly_limit",
  "api_error",
]);

function isReadResponse(v: unknown): v is ParseLabelPhotoResponse {
  if (!v || typeof v !== "object") return false;
  const r = v as { ok?: unknown; result?: unknown; code?: unknown; message?: unknown };
  if (r.ok === true) return Boolean(r.result && typeof r.result === "object");
  return r.ok === false && typeof r.code === "string" && SERVER_CODES.has(r.code) && typeof r.message === "string";
}

/** Sends the (downscaled) photo. Never throws. */
export async function uploadLabelPhoto(
  photo: Blob,
  signal?: AbortSignal,
  fetcher: typeof fetch = (input, init) => fetch(input, init),
): Promise<UploadOutcome> {
  const fd = new FormData();
  fd.set("image", new File([photo], "label.jpg", { type: photo.type || "image/jpeg" }));
  let res: Response;
  try {
    res = await fetcher(LABEL_PHOTO_UPLOAD_URL, { method: "POST", body: fd, signal, credentials: "same-origin" });
  } catch {
    if (signal?.aborted) return { ok: false, code: "aborted", message: "" };
    return { ok: false, code: "network", message: "" };
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    if (signal?.aborted) return { ok: false, code: "aborted", message: "" };
    return { ok: false, code: "network", message: "" };
  }
  if (isReadResponse(body)) return body;
  // 401 / 403 from the route guards: { error } with a readable message.
  const error = body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string" ? (body as { error: string }).error : "";
  return { ok: false, code: "network", message: error };
}
