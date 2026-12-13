import { sql } from "drizzle-orm";
import { connection } from "next/server";
import { getDb } from "@/db/client";

// Liveness + readiness probe for Docker's HEALTHCHECK, Caddy and deploy.sh.
// Public (allowed by the proxy), so it reveals nothing beyond "ok" / "error".

const NO_STORE = { "Cache-Control": "no-store, max-age=0" } as const;

export async function GET(): Promise<Response> {
  // better-sqlite3 is synchronous, so without this the query would run once
  // during prerendering and the response would be baked in at build time.
  await connection();

  try {
    const row = getDb().get<{ ok: number }>(sql`select 1 as ok`);
    if (row?.ok !== 1) throw new Error("unexpected result from select 1");
    return Response.json({ status: "ok" }, { headers: NO_STORE });
  } catch (error) {
    console.error("[health] database check failed:", error);
    return Response.json({ status: "error" }, { status: 503, headers: NO_STORE });
  }
}
