/**
 * The body of POST /api/order-import, separated from Next so it can be tested with a plain Request.
 * The route checks Origin and the session before this runs.
 *
 * A route handler rather than a Server Action, for the same reasons as label photos
 * (src/lib/label-photo/upload.ts): a read takes seconds, Next runs a page's Server Actions one at a
 * time, and Cancel must be able to abort the wait.
 *
 * Multipart fields: "kind" = "text" | "images" | "pdf"; then "text" (the pasted email, plain text
 * or HTML source), or 1 to ORDER_IMAGE_MAX_COUNT "image" files (JPEG/PNG/WebP, downscaled by the
 * app), or one "pdf" file (at most ORDER_PDF_MAX_BYTES and ORDER_PDF_MAX_PAGES pages). The body is
 * read capped (never buffered past the limit) and everything stays in memory: never stored,
 * never logged. The shared lock refuses a second read while one runs (label photo or order).
 */
import "server-only";
import { getLabelPhotoSettings } from "@/lib/inventory/settings";
import { readBodyCapped } from "@/lib/inventory/restore-upload";
import type { DbLike } from "@/lib/inventory/db";
import { labelPhotoLock, type AsyncLock } from "@/lib/label-photo/cap";
import { readLabelImage } from "@/lib/label-photo/image";
import type { LabelClient } from "@/lib/label-photo/parser";
import { orderTextFromPaste } from "./html";
import type { OrderDocument } from "./parser";
import { readOrder } from "./service";
import {
  ORDER_IMAGE_MAX_BYTES,
  ORDER_IMAGE_MAX_COUNT,
  ORDER_PDF_MAX_BYTES,
  ORDER_PDF_MAX_PAGES,
  ORDER_TEXT_MAX_CHARS,
  ORDER_TEXT_MIN_CHARS,
  type ParseOrderResponse,
} from "./types";

/** Multipart framing around the fields. */
const MULTIPART_OVERHEAD = 64 * 1024;
/** Pasted HTML source may be much longer than the text it holds. */
const MAX_PASTE_BYTES = 1024 * 1024;
const MAX_BODY_BYTES = Math.max(ORDER_IMAGE_MAX_COUNT * ORDER_IMAGE_MAX_BYTES, ORDER_PDF_MAX_BYTES, MAX_PASTE_BYTES) + MULTIPART_OVERHEAD;
/** Bytes per page assumed when a PDF's page count can't be read (compressed object streams). */
const PDF_BYTES_PER_PAGE_GUESS = 100 * 1024;

export const ORDER_BUSY_RESPONSE: ParseOrderResponse = {
  ok: false,
  code: "rate_limited",
  message: "Still reading the last one. Wait a few seconds and try again.",
};

const TOO_LARGE: ParseOrderResponse = { ok: false, code: "too_large", message: "That's too much to read at once. Try fewer screenshots or a shorter PDF." };
const NOTHING: ParseOrderResponse = { ok: false, code: "bad_input", message: "Paste the order email, or choose screenshots or a PDF first." };

export interface OrderUploadDeps {
  db: DbLike;
  client: LabelClient | null;
  now?: () => Date;
  lock?: AsyncLock;
}

/**
 * Pages of a PDF from its uncompressed page objects, else the largest /Count. Null when neither is
 * visible (pages inside compressed object streams).
 */
export function pdfPageCount(bytes: Uint8Array): number | null {
  const s = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1");
  const pages = s.match(/\/Type\s*\/Page(?![A-Za-z])/g)?.length ?? 0;
  if (pages > 0) return pages;
  let count = 0;
  for (const m of s.matchAll(/\/Type\s*\/Pages\b[^>]*?\/Count\s+(\d+)/g)) count = Math.max(count, Number(m[1]));
  return count > 0 ? count : null;
}

function isPdf(bytes: Uint8Array): boolean {
  return bytes.length > 5 && Buffer.from(bytes.subarray(0, 5)).toString("latin1") === "%PDF-";
}

type DocCheck = { ok: true; doc: OrderDocument } | { ok: false; response: ParseOrderResponse };

/** Validates the form into one OrderDocument. */
export async function readOrderForm(form: FormData): Promise<DocCheck> {
  const kind = form.get("kind");
  if (kind === "text") {
    const raw = form.get("text");
    if (typeof raw !== "string") return { ok: false, response: NOTHING };
    if (raw.length > MAX_PASTE_BYTES) return { ok: false, response: TOO_LARGE };
    const text = orderTextFromPaste(raw);
    if (text.length < ORDER_TEXT_MIN_CHARS) return { ok: false, response: NOTHING };
    if (text.length > ORDER_TEXT_MAX_CHARS) {
      return {
        ok: false,
        response: {
          ok: false,
          code: "too_large",
          message: `That text is too long (over ${ORDER_TEXT_MAX_CHARS.toLocaleString("en-US")} characters). Paste just the order confirmation.`,
        },
      };
    }
    return { ok: true, doc: { kind: "text", text } };
  }
  if (kind === "images") {
    const files = form.getAll("image");
    if (!files.length) return { ok: false, response: NOTHING };
    if (files.length > ORDER_IMAGE_MAX_COUNT) {
      return { ok: false, response: { ok: false, code: "too_large", message: `Choose at most ${ORDER_IMAGE_MAX_COUNT} screenshots.` } };
    }
    const images: { mediaType: "image/jpeg" | "image/png" | "image/webp"; base64: string }[] = [];
    for (const file of files) {
      const image = await readLabelImage(file);
      if (!image.ok) {
        const message = image.code === "too_large" ? "One of the screenshots is too large." : "One of the files isn't a screenshot SPOOLROOM can read. Use JPEG, PNG or WebP.";
        return { ok: false, response: { ok: false, code: image.code === "too_large" ? "too_large" : "bad_input", message } };
      }
      images.push({ mediaType: image.mediaType, base64: image.bytes.toString("base64") });
    }
    return { ok: true, doc: { kind: "images", images } };
  }
  if (kind === "pdf") {
    const file = form.get("pdf");
    if (!file || typeof file === "string") return { ok: false, response: NOTHING };
    if (file.size > ORDER_PDF_MAX_BYTES) {
      return { ok: false, response: { ok: false, code: "too_large", message: `That PDF is too large (the limit is ${ORDER_PDF_MAX_BYTES / (1024 * 1024)} MB).` } };
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length > ORDER_PDF_MAX_BYTES) return { ok: false, response: TOO_LARGE };
    if (!isPdf(bytes)) return { ok: false, response: { ok: false, code: "bad_input", message: "That file isn't a PDF." } };
    const counted = pdfPageCount(bytes);
    if (counted !== null && counted > ORDER_PDF_MAX_PAGES) {
      return {
        ok: false,
        response: { ok: false, code: "too_large", message: `That PDF has ${counted} pages. Order imports read at most ${ORDER_PDF_MAX_PAGES}.` },
      };
    }
    // Unknown page count: reserve for the most pages the size could hold (never under-reserve).
    const pages = counted ?? Math.max(ORDER_PDF_MAX_PAGES, Math.ceil(bytes.length / PDF_BYTES_PER_PAGE_GUESS));
    return { ok: true, doc: { kind: "pdf", base64: Buffer.from(bytes).toString("base64"), pages } };
  }
  return { ok: false, response: NOTHING };
}

/** Reads one uploaded order. Always answers with a ParseOrderResponse (HTTP 200). */
export async function handleOrderImportUpload(request: Request, deps: OrderUploadDeps): Promise<ParseOrderResponse> {
  const lock = deps.lock ?? labelPhotoLock;
  if (lock.busy) return ORDER_BUSY_RESPONSE;
  if (!getLabelPhotoSettings(deps.db).enabled) {
    return { ok: false, code: "disabled", message: "Order imports and label reading are turned off in Settings." };
  }
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("multipart/form-data")) return NOTHING;

  const body = await readBodyCapped(request, MAX_BODY_BYTES);
  if (!body) return TOO_LARGE;
  let form: FormData;
  try {
    form = await new Response(body as Uint8Array<ArrayBuffer>, { headers: { "content-type": contentType } }).formData();
  } catch {
    return NOTHING;
  }
  const checked = await readOrderForm(form);
  if (!checked.ok) return checked.response;

  // Check-and-enter with no await in between (see the label photo upload).
  if (lock.busy) return ORDER_BUSY_RESPONSE;
  return readOrder({ db: deps.db, client: deps.client, now: deps.now, lock }, checked.doc);
}
