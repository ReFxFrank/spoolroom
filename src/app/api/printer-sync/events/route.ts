import { connection } from "next/server";
import { requireApiSession } from "@/lib/auth/http";
import { createLiveStream } from "@/lib/printer-sync/live";

/**
 * GET /api/printer-sync/events — any signed-in person (owner or household member). Server-Sent
 * Events that say "the printer picture changed" so the Printers screen, Home and Settings >
 * Printers re-render (src/lib/printer-sync/live.ts).
 * Read-only, so no Origin check (GET); the session is checked on every (re)connect and the stream
 * ends after a few minutes. Caddy leaves this path uncompressed (ops/caddy/Caddyfile) so events
 * aren't held in a compression buffer.
 */
export async function GET(request: Request): Promise<Response> {
  const session = await requireApiSession();
  if (session instanceof Response) return session;
  await connection();
  const scope = new URL(request.url).searchParams.get("scope") === "log" ? "log" : "ui";
  return new Response(createLiveStream({ scope, signal: request.signal }), {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
