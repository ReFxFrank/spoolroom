// Helpers for the /api/labels route handlers.
import "server-only";
import { jsonError } from "@/lib/auth/http";
import { checkRequestOrigin } from "@/lib/auth/origin";

/**
 * Origin gate for the read-only PDF GETs. Browsers send no Origin on a same-origin GET or on a
 * tab navigation, so a missing Origin passes; a present one must be ours (a cross-site fetch is
 * refused before any spool data is read). Returns a 403 to send, or null.
 */
export function rejectForeignGetOrigin(request: Request): Response | null {
  const origin = request.headers.get("origin");
  if (origin === null) return null;
  const message = checkRequestOrigin(request.headers, { where: new URL(request.url).pathname });
  return message ? jsonError(403, message) : null;
}

/** An inline PDF response that is never cached (it holds spool data). */
export function pdfResponse(bytes: Uint8Array, filename: string, extraHeaders: Record<string, string> = {}): Response {
  // pdf-lib's save() returns a fresh Uint8Array over its own ArrayBuffer.
  const body = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "application/pdf" });
  return new Response(body, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${filename.replace(/[^\w.-]/g, "_")}"`,
      "Content-Length": String(bytes.byteLength),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...extraHeaders,
    },
  });
}
