// Alerts: pure, client-safe helpers (no DB, no server-only imports).

import type { AlertDeliveryStatus, AlertKind, AlertSeverity } from "@/db/schema/alerts";
import type { AlertGroup } from "@/db/schema/inventory";

/** Which owner switch (Settings › Alerts) an alert kind follows. */
export const ALERT_KIND_GROUP: Readonly<Record<AlertKind, AlertGroup>> = {
  low_stock: "stock",
  accessory_low: "stock",
  sync_token_expired: "sync",
  sync_token_expiring: "sync",
  sync_down: "sync",
  label_photo_cap: "spend",
  drying_done: "drying",
};

export const ALERT_GROUP_LABEL: Readonly<Record<AlertGroup, string>> = {
  stock: "Low stock (staples, hotends and plates)",
  sync: "Printer sync problems (Bambu sign-in, connection)",
  spend: "Label-photo monthly limit reached",
  drying: "Drying time is up",
  print_done: "A print finished",
  print_failed: "A print failed or was cancelled",
  print_runout: "A running print may run out of filament",
  weekly: "Weekly summary",
  sale: "A staple's price dropped or it's back in stock",
};

/** An alert as the in-app list shows it. */
export interface AlertView {
  id: number;
  kind: AlertKind;
  severity: AlertSeverity;
  title: string;
  body: string;
  href: string;
  openedAt: number;
  read: boolean;
  push: { status: AlertDeliveryStatus; detail: string | null };
  discord: { status: AlertDeliveryStatus; detail: string | null };
}

/** Short words for a channel's delivery state ("Sent", "Off", "Failed: 403"). */
export function deliveryLabel(d: { status: AlertDeliveryStatus; detail: string | null }): string {
  switch (d.status) {
    case "pending":
      return "Sending…";
    case "sent":
      return d.detail ? `Sent (${d.detail})` : "Sent";
    case "failed":
      return d.detail ? `Failed: ${d.detail}` : "Failed";
    case "skipped":
      return d.detail ?? "Not sent";
  }
}

// ---------------------------------------------------------------------------
// Discord webhook URL
// ---------------------------------------------------------------------------

const DISCORD_WEBHOOK = /^https:\/\/(?:(?:ptb|canary)\.)?(discord|discordapp)\.com\/api(?:\/v\d{1,2})?\/webhooks\/(\d{5,25})\/([A-Za-z0-9_-]{20,128})$/;

export type DiscordUrlCheck = { ok: true; url: string; webhookId: string } | { ok: false; message: string };

/**
 * Accepts only a Discord webhook URL (https://discord.com/api/webhooks/<id>/<token>, or
 * discordapp.com), without query or fragment, so the server never posts anywhere else.
 */
export function checkDiscordWebhookUrl(raw: unknown): DiscordUrlCheck {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) return { ok: false, message: "Paste the webhook URL from Discord (Server Settings › Integrations › Webhooks)." };
  const m = DISCORD_WEBHOOK.exec(value);
  if (!m) return { ok: false, message: "That isn't a Discord webhook URL. It starts with https://discord.com/api/webhooks/." };
  return { ok: true, url: value, webhookId: m[2] };
}

/** "Discord webhook …4821": what the UI shows after saving (never the token). */
export function maskDiscordWebhookUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const m = DISCORD_WEBHOOK.exec(url);
  if (!m) return "Discord webhook (saved)";
  return `Discord webhook …${m[2].slice(-4)}`;
}

// ---------------------------------------------------------------------------
// Web push endpoints
// ---------------------------------------------------------------------------

/** Push services a browser subscription may point at (the server POSTs to the endpoint). */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/];

/** True for an https endpoint of a known browser push service (Apple, Google, Mozilla, Microsoft). */
export function isPushEndpoint(raw: unknown): raw is string {
  if (typeof raw !== "string" || raw.length > 2000) return false;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && !u.username && !u.password && (u.port === "" || u.port === "443") && PUSH_HOSTS.some((h) => h.test(u.hostname));
  } catch {
    return false;
  }
}

/** "iPhone", "Chrome on Windows": a device name from a user agent (no version numbers). */
export function deviceLabelFromUserAgent(ua: string | null | undefined): string {
  const s = ua ?? "";
  const os = /iPhone/.test(s) ? "iPhone" : /iPad/.test(s) ? "iPad" : /Android/.test(s) ? "Android" : /Mac OS X|Macintosh/.test(s) ? "Mac" : /Windows/.test(s) ? "Windows" : /Linux/.test(s) ? "Linux" : null;
  if (os === "iPhone" || os === "iPad") return os;
  const browser = /Edg\//.test(s) ? "Edge" : /Firefox\//.test(s) ? "Firefox" : /Chrome\//.test(s) ? "Chrome" : /Safari\//.test(s) ? "Safari" : null;
  if (browser && os) return `${browser} on ${os}`;
  return browser ?? os ?? "This device";
}
