import { NextResponse, type NextRequest } from "next/server";
import { endSession } from "@/lib/auth/session";
import { rejectForeignOrigin } from "@/lib/auth/http";

/** POST /api/auth/logout — plain form post works without JS; always lands on /login. */
export async function POST(request: NextRequest) {
  const rejected = rejectForeignOrigin(request);
  if (rejected) return rejected;
  await endSession();
  const url = request.nextUrl.clone();
  url.pathname = "/login";
  url.search = "";
  // 303 so the browser follows with GET. Clear-Site-Data "cache" drops the HTTP cache (and, in
  // browsers that support it, back/forward-cache copies) of signed-in pages; "storage" is avoided on
  // purpose because it would also wipe the service worker and the Phase 7 offline queue.
  // The SignOutForm also clears runtime Cache Storage before submitting.
  return NextResponse.redirect(url, {
    status: 303,
    headers: { "Cache-Control": "no-store", "Clear-Site-Data": '"cache"' },
  });
}
