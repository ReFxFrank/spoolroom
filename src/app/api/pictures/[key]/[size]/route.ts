import { connection } from "next/server";
import { requireApiSession } from "@/lib/auth/http";
import { isFileKey, readPictureFile } from "@/lib/pictures/files";

/**
 * GET /api/pictures/<key>/<thumb|view> — signed in only (owner or household member): a cached
 * item picture (WebP, re-encoded by SPOOLROOM). `Cache-Control: private` so only the signed-in
 * browser keeps it (keys are content hashes, so a cached copy never goes stale); never shared
 * caches, never a public URL. The browser never loads pictures from the stores themselves.
 */
export async function GET(_request: Request, ctx: RouteContext<"/api/pictures/[key]/[size]">) {
  const session = await requireApiSession();
  if (session instanceof Response) return session;
  const { key, size } = await ctx.params;
  if (!isFileKey(key) || (size !== "thumb" && size !== "view")) {
    return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  await connection();
  const file = readPictureFile(key, size);
  if (!file) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  return new Response(new Uint8Array(file), {
    status: 200,
    headers: {
      "Content-Type": "image/webp",
      "Content-Length": String(file.length),
      "Cache-Control": "private, max-age=604800, immutable",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cross-Origin-Resource-Policy": "same-origin",
    },
  });
}
