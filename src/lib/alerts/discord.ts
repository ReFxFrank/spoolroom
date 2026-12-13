/**
 * Discord webhook delivery (Phase 6, server-only): one plain message, one attempt, a short timeout.
 * The URL is a secret: it is never logged, never put in an error message and never sent to a browser.
 * Mentions are switched off, so an item named "@everyone" can't ping the server.
 */
import "server-only";
import { checkDiscordWebhookUrl } from "./logic";

export const DISCORD_TIMEOUT_MS = 8000;

export type DiscordResult = { ok: true } | { ok: false; error: string };

export type FetchLike = (url: string, init: RequestInit) => Promise<Pick<Response, "status" | "ok">>;

/** The message text: bold title, the body, and a link into the app when APP_URL is known. */
export function discordMessage(alert: { title: string; body: string; href: string }, appUrl: string | null): string {
  const lines = [`**${alert.title.replace(/\*/g, "")}**`];
  if (alert.body.trim()) lines.push(alert.body.trim());
  const base = appUrl?.replace(/\/+$/, "");
  if (base && /^https?:\/\//.test(base)) lines.push(`${base}${alert.href.startsWith("/") ? alert.href : `/${alert.href}`}`);
  return lines.join("\n").slice(0, 1900);
}

/** Posts `content` to the webhook. Never throws; the result says what happened in plain words. */
export async function postToDiscord(url: string, content: string, fetchImpl: FetchLike = fetch): Promise<DiscordResult> {
  const check = checkDiscordWebhookUrl(url);
  if (!check.ok) return { ok: false, error: "the saved webhook URL isn't a Discord webhook" };
  try {
    const res = await fetchImpl(check.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "SPOOLROOM alerts" },
      body: JSON.stringify({ content, username: "SPOOLROOM", allowed_mentions: { parse: [] } }),
      redirect: "error",
      signal: AbortSignal.timeout(DISCORD_TIMEOUT_MS),
    });
    if (res.ok) return { ok: true };
    if (res.status === 401 || res.status === 404) return { ok: false, error: `HTTP ${res.status}: Discord doesn't know this webhook (deleted?)` };
    if (res.status === 429) return { ok: false, error: "HTTP 429: Discord asked to slow down" };
    return { ok: false, error: `HTTP ${res.status}` };
  } catch (e) {
    const name = (e as { name?: string })?.name;
    return { ok: false, error: name === "TimeoutError" || name === "AbortError" ? "timed out" : "no answer from Discord" };
  }
}
