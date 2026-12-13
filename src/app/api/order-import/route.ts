import { connection } from "next/server";
import { getDb } from "@/db/client";
import { NO_STORE, rejectForeignOrigin, requireApiSession } from "@/lib/auth/http";
import { logUnexpectedError } from "@/lib/inventory/errors";
import { getOrderClient } from "@/lib/order-import/client";
import type { ParseOrderResponse } from "@/lib/order-import/types";
import { handleOrderImportUpload } from "@/lib/order-import/upload";

/**
 * POST /api/order-import — signed in (owner or household member), same-origin only. Multipart:
 * "kind" (text | images | pdf) and the pasted text, screenshots or PDF. Reads the order with
 * Claude (or the e2e fake) and answers a ParseOrderResponse: the order header, every line with its
 * matches, and any duplicate, or { ok: false, code, message }. Saves nothing but the spend log row;
 * the text, screenshots and PDF are never stored or logged. A route handler, not a Server Action,
 * so a slow read doesn't block the page's other actions (see src/lib/order-import/upload.ts).
 */
export async function POST(request: Request) {
  const rejected = rejectForeignOrigin(request);
  if (rejected) return rejected;
  const session = await requireApiSession();
  if (session instanceof Response) return session;
  await connection();
  let body: ParseOrderResponse;
  try {
    body = await handleOrderImportUpload(request, { db: getDb(), client: getOrderClient() });
  } catch (e) {
    logUnexpectedError("order-import", e);
    body = { ok: false, code: "api_error", message: "Something went wrong reading the order. Try again." };
  }
  return Response.json(body, { headers: NO_STORE });
}
