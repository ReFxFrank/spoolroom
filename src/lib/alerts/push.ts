/**
 * Web push (Phase 6, server-only): VAPID keys from the environment and one send to a list of
 * subscriptions. Gone subscriptions (404 / 410 from the push service) are deleted; other failures
 * are recorded on the device row. Never throws.
 *
 *   SPOOLROOM_VAPID_PUBLIC_KEY   base64url P-256 public key (sent to browsers)
 *   SPOOLROOM_VAPID_PRIVATE_KEY  base64url private key (server .env only, never printed)
 *   SPOOLROOM_VAPID_SUBJECT      mailto:you@example.com or an https:// URL (push services may use it to reach you)
 *
 * Any of them missing or malformed = push "Not configured": Settings says so and nothing is sent.
 */
import "server-only";
import type { PushSubscriptionRow } from "@/db/schema/alerts";
import type { DbLike } from "@/lib/inventory/db";
import { deletePushSubscription, recordPushResult } from "./service";

export interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

export type VapidStatus = { ok: true; config: VapidConfig } | { ok: false; message: string };

const B64URL = /^[A-Za-z0-9_-]+$/;

export function vapidStatus(env: Record<string, string | undefined> = process.env): VapidStatus {
  const publicKey = env.SPOOLROOM_VAPID_PUBLIC_KEY?.trim() ?? "";
  const privateKey = env.SPOOLROOM_VAPID_PRIVATE_KEY?.trim() ?? "";
  const subject = env.SPOOLROOM_VAPID_SUBJECT?.trim() ?? "";
  if (!publicKey || !privateKey || !subject) {
    return { ok: false, message: "Not configured: the server has no VAPID keys (see docs/configuration.md)." };
  }
  // A P-256 public key is 65 bytes (87 base64url chars), the private key 32 bytes (43 chars).
  if (!B64URL.test(publicKey) || publicKey.length !== 87 || !B64URL.test(privateKey) || privateKey.length !== 43) {
    return { ok: false, message: "Not configured: the VAPID keys on the server don't look right (see docs/configuration.md)." };
  }
  if (!/^mailto:[^\s@]+@[^\s@]+$/.test(subject) && !/^https:\/\/\S+$/.test(subject)) {
    return { ok: false, message: "Not configured: SPOOLROOM_VAPID_SUBJECT must be mailto:you@example.com or an https:// address." };
  }
  return { ok: true, config: { publicKey, privateKey, subject } };
}

/** What a notification carries (the service worker shows it and opens `url` on tap). */
export interface PushPayload {
  title: string;
  body: string;
  /** In-app path. */
  url: string;
  /** Same tag = the newer notification replaces the older one. */
  tag: string;
}

/** web-push's sendNotification, or a test double. Rejects with { statusCode } on an HTTP error. */
export type PushSender = (
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string,
  options: { vapidDetails: VapidConfig; TTL: number; timeout: number; urgency: "normal" | "high" },
) => Promise<unknown>;

/** The real sender (loaded on first use). */
export const webPushSender: PushSender = async (subscription, payload, options) => {
  const { sendNotification } = await import("web-push");
  return sendNotification(subscription, payload, options);
};

export interface PushSendResult {
  sent: number;
  failed: number;
  removed: number;
  /** "2 devices", "1 of 3 devices: 403". */
  detail: string;
}

export const PUSH_TIMEOUT_MS = 8000;
/** Push services drop a notification nobody could receive within a day. */
const PUSH_TTL_S = 24 * 3600;

function statusOf(e: unknown): number | null {
  const s = (e as { statusCode?: unknown })?.statusCode;
  return typeof s === "number" ? s : null;
}

/** Sends one payload to each subscription (in parallel, one attempt each). Never throws. */
export async function sendPush(
  db: DbLike,
  subscriptions: readonly PushSubscriptionRow[],
  payload: PushPayload,
  deps: { sender?: PushSender; vapid: VapidConfig; now?: () => number; urgency?: "normal" | "high" },
): Promise<PushSendResult> {
  const sender = deps.sender ?? webPushSender;
  const now = deps.now ?? Date.now;
  const body = JSON.stringify(payload);
  const outcomes = await Promise.all(
    subscriptions.map(async (s) => {
      try {
        await sender({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body, {
          vapidDetails: deps.vapid,
          TTL: PUSH_TTL_S,
          timeout: PUSH_TIMEOUT_MS,
          urgency: deps.urgency ?? "normal",
        });
        return { id: s.id, ok: true as const };
      } catch (e) {
        const status = statusOf(e);
        return { id: s.id, ok: false as const, status, error: status ? `HTTP ${status}` : e instanceof Error && /timeout/i.test(e.message) ? "timed out" : "no answer" };
      }
    }),
  );
  let sent = 0;
  let failed = 0;
  let removed = 0;
  let firstError: string | null = null;
  for (const o of outcomes) {
    try {
      if (o.ok) {
        sent += 1;
        recordPushResult(db, o.id, { ok: true }, now());
      } else if (o.status === 404 || o.status === 410) {
        // The browser unsubscribed or the app was removed: forget the device.
        removed += 1;
        deletePushSubscription(db, o.id);
      } else {
        failed += 1;
        firstError ??= o.error;
        recordPushResult(db, o.id, { ok: false, error: o.error }, now());
      }
    } catch {
      // bookkeeping must never break delivery
    }
  }
  const total = subscriptions.length;
  const devices = (n: number) => `${n} device${n === 1 ? "" : "s"}`;
  let detail: string;
  if (sent === total) detail = devices(sent);
  else if (sent > 0) detail = `${sent} of ${devices(total)}${firstError ? `; ${firstError}` : ""}`;
  else if (failed > 0) detail = firstError ?? "no device answered";
  else detail = "every device had unsubscribed";
  if (removed > 0 && sent > 0) detail += `; ${removed} old removed`;
  return { sent, failed, removed, detail };
}
