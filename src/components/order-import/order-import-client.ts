/**
 * Browser-side upload of an order document (no directive, no React): POST /api/order-import with
 * fetch, not a Server Action, so a read of several seconds doesn't hold up the page's other
 * actions and Cancel can abort it (the read still finishes on the server and is logged).
 */
import { ORDER_IMPORT_ERROR_CODES, type ParseOrderResponse } from "@/lib/order-import/types";

export const ORDER_IMPORT_URL = "/api/order-import";

export type OrderUploadOutcome =
  | ParseOrderResponse
  | { ok: false; code: "aborted"; message: string }
  | { ok: false; code: "network"; message: string };

const CODES: ReadonlySet<string> = new Set(ORDER_IMPORT_ERROR_CODES);

function isOrderResponse(v: unknown): v is ParseOrderResponse {
  if (!v || typeof v !== "object") return false;
  const r = v as { ok?: unknown; result?: unknown; code?: unknown; message?: unknown };
  if (r.ok === true) return Boolean(r.result && typeof r.result === "object");
  return r.ok === false && typeof r.code === "string" && CODES.has(r.code) && typeof r.message === "string";
}

/** Sends the form. Never throws. */
export async function uploadOrder(
  form: FormData,
  signal?: AbortSignal,
  fetcher: typeof fetch = (input, init) => fetch(input, init),
): Promise<OrderUploadOutcome> {
  let res: Response;
  try {
    res = await fetcher(ORDER_IMPORT_URL, { method: "POST", body: form, signal, credentials: "same-origin" });
  } catch {
    return signal?.aborted ? { ok: false, code: "aborted", message: "" } : { ok: false, code: "network", message: "" };
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return signal?.aborted ? { ok: false, code: "aborted", message: "" } : { ok: false, code: "network", message: "" };
  }
  if (isOrderResponse(body)) return body;
  const error = body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string" ? (body as { error: string }).error : "";
  return { ok: false, code: "network", message: error };
}
