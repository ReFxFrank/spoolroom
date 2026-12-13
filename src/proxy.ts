// Auth gate. Runs on the Node.js runtime (the Next 16 default for proxy; a `runtime` export is not
// allowed here), so it validates the session token against SQLite: a read-only lookup by SHA-256
// hash + expiry. This matters under cacheComponents, where page shells are prerendered and would
// otherwise be served to any request carrying a junk cookie. Server code still re-checks with
// getSession()/requireSession() (which also applies the sliding bump).
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/db/client";
import { expired, sessionCookieName, sessionCookieOptions } from "@/lib/auth/cookies";
import { decideProxy } from "@/lib/auth/proxy-decision";
import { isSessionTokenValid } from "@/lib/auth/session-store";

const NO_STORE = { "Cache-Control": "no-store" } as const;

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const cookieName = sessionCookieName();
  const decision = decideProxy({
    pathname,
    search,
    method: request.method,
    token: request.cookies.get(cookieName)?.value,
    validate: (token) => isSessionTokenValid(getDb(), token),
  });

  switch (decision.kind) {
    case "pass":
      return NextResponse.next();
    case "pass-refresh": {
      const response = NextResponse.next();
      response.cookies.set(cookieName, decision.token, sessionCookieOptions());
      return response;
    }
    case "unauthorized": {
      const response = NextResponse.json({ error: "Not signed in." }, { status: 401, headers: NO_STORE });
      if (decision.clearCookie) response.cookies.set(cookieName, "", expired(sessionCookieOptions()));
      return response;
    }
    case "redirect": {
      const response = NextResponse.redirect(new URL(decision.location, request.nextUrl.href), { headers: NO_STORE });
      if (decision.clearCookie) response.cookies.set(cookieName, "", expired(sessionCookieOptions()));
      return response;
    }
    case "unavailable":
      console.error("[auth] proxy: session store unavailable");
      return new NextResponse("SPOOLROOM can't reach its database right now. Try again shortly.", {
        status: 503,
        headers: { ...NO_STORE, "Retry-After": "10", "Content-Type": "text/plain; charset=utf-8" },
      });
  }
}

export const config = {
  // Skip build assets and image optimisation; everything else is checked against the allowlist.
  matcher: ["/((?!_next/static|_next/image).*)"],
};
