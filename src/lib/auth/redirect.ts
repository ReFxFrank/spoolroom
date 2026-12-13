/**
 * Sanitises a post-login `next` target. Only same-site absolute paths are allowed; anything that
 * could leave the site ("//evil", "/\\evil", "https://…") or loop back into auth pages falls back
 * to "/".
 */
export function safeNextPath(next: unknown, fallback = "/"): string {
  if (typeof next !== "string" || next.length === 0 || next.length > 2048) return fallback;
  if (!next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return fallback;
  // Reject control characters and backslashes anywhere (browsers treat "\" like "/").
  if (/[\u0000-\u001f\u007f\\]/.test(next)) return fallback;
  let url: URL;
  try {
    url = new URL(next, "http://spoolroom.invalid");
  } catch {
    return fallback;
  }
  if (url.origin !== "http://spoolroom.invalid") return fallback;
  if (url.pathname === "/login" || url.pathname.startsWith("/setup") || url.pathname.startsWith("/join") || url.pathname.startsWith("/api/")) {
    return fallback;
  }
  return url.pathname + url.search + url.hash;
}
