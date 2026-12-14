"use server";

/*
 * Settings › Alerts (Phase 6).
 * - Push devices: every person (owner or member) subscribes, tests and removes their OWN devices
 *   (requireSession; rows are keyed by actorMemberId, so nobody can touch someone else's), and turns
 *   print pushes (print done, failed, may run out), the weekly summary and sale alerts on or off for themselves.
 * - Discord webhook, the per-channel switches, the weekly summary's day and hour and its test: owner only (requireOwner, listed in
 *   EXPECTED_OWNER_ONLY). The webhook URL is never sent back to the browser or logged.
 */
import { headers } from "next/headers";
import { refresh } from "next/cache";
import { actionFail, actionOk, type ActionState } from "@/components/forms/action-state";
import { getDb } from "@/db/client";
import { ALERT_CHANNELS, ALERT_GROUPS, type AlertRoutes } from "@/db/schema/inventory";
import { discordMessage, postToDiscord } from "@/lib/alerts/discord";
import { sendPush, vapidStatus } from "@/lib/alerts/push";
import {
  getDiscordWebhookUrl,
  listPushSubscriptionsOf,
  recordDiscordTest,
  removeDiscordWebhook,
  removePushDevice,
  saveDiscordWebhook,
  savePushSubscription,
  type PushSubscriptionInput,
} from "@/lib/alerts/service";
import { actorMemberId } from "@/lib/auth/actor";
import { requireOwner, requireSession } from "@/lib/auth/session";
import { isInventoryError, logUnexpectedError } from "@/lib/inventory/errors";
import { setAlertRoutes } from "@/lib/inventory/settings";
import { setPrintPushFor } from "@/lib/print-notify/service";
import { deliverWeeklySummary } from "@/lib/alerts/deliver";
import { saveWeeklySchedule, setWeeklyPushFor, weeklySummaryNow } from "@/lib/weekly-summary/service";
import { scheduleText } from "@/lib/weekly-summary/schedule";
import { setSalePushFor } from "@/lib/sale-watch/service";

function failure(e: unknown, scope = "alerts"): ActionState {
  if (isInventoryError(e)) return actionFail(e.message, e.fieldErrors);
  logUnexpectedError(scope, e);
  return actionFail("Something went wrong and nothing was saved. Try again.");
}

// ---------------------------------------------------------------------------
// Push devices (everyone, own devices only)
// ---------------------------------------------------------------------------

export async function savePushSubscriptionAction(input: PushSubscriptionInput): Promise<ActionState> {
  const session = await requireSession();
  if (!vapidStatus().ok) return actionFail("Push isn't set up on the server yet.");
  try {
    const ua = (await headers()).get("user-agent");
    const device = savePushSubscription(getDb(), input, actorMemberId(session.actor), ua);
    refresh();
    return actionOk(`Notifications are on for ${device.label}.`);
  } catch (e) {
    return failure(e);
  }
}

export async function removePushDeviceAction(input: { id?: number; endpoint?: string }): Promise<ActionState> {
  const session = await requireSession();
  try {
    const which = typeof input?.id === "number" ? { id: input.id } : typeof input?.endpoint === "string" ? { endpoint: input.endpoint } : {};
    const removed = removePushDevice(getDb(), actorMemberId(session.actor), which);
    refresh();
    return removed ? actionOk("Notifications are off for that device.") : actionOk("That device was already removed.");
  } catch (e) {
    return failure(e);
  }
}

/** The caller's own choice: print pushes (done, failed, may run out) on their devices or not (the owner's switches still apply). */
export async function setMyPrintPushAction(input: { on?: unknown }): Promise<ActionState> {
  const session = await requireSession();
  if (typeof input?.on !== "boolean") return actionFail("That switch didn't look right. Reload the page.");
  try {
    setPrintPushFor(getDb(), actorMemberId(session.actor), input.on);
    refresh();
    return actionOk(input.on ? "You'll get a push when a print finishes, fails or may run out of filament." : "No more print pushes on your devices.");
  } catch (e) {
    return failure(e);
  }
}

/** The caller's own choice: the weekly summary on their devices or not (the owner's switches still apply). */
export async function setMyWeeklyPushAction(input: { on?: unknown }): Promise<ActionState> {
  const session = await requireSession();
  if (typeof input?.on !== "boolean") return actionFail("That switch didn't look right. Reload the page.");
  try {
    setWeeklyPushFor(getDb(), actorMemberId(session.actor), input.on);
    refresh();
    return actionOk(input.on ? "You'll get the weekly summary." : "No more weekly summaries on your devices.");
  } catch (e) {
    return failure(e);
  }
}

/** The caller's own choice: sale alerts (a staple's price dropped or it's back in stock) on their devices or not. */
export async function setMySalePushAction(input: { on?: unknown }): Promise<ActionState> {
  const session = await requireSession();
  if (typeof input?.on !== "boolean") return actionFail("That switch didn't look right. Reload the page.");
  try {
    setSalePushFor(getDb(), actorMemberId(session.actor), input.on);
    refresh();
    return actionOk(input.on ? "You'll get a push when a staple goes on sale or is back in stock." : "No more sale alerts on your devices.");
  } catch (e) {
    return failure(e);
  }
}

/** Sends a test notification to the caller's own devices only. */
export async function sendTestPushAction(): Promise<ActionState> {
  const session = await requireSession();
  const vapid = vapidStatus();
  if (!vapid.ok) return actionFail(vapid.message);
  try {
    const db = getDb();
    const subs = listPushSubscriptionsOf(db, actorMemberId(session.actor));
    if (subs.length === 0) return actionFail("Turn on notifications on this device first.");
    const r = await sendPush(
      db,
      subs,
      { title: "SPOOLROOM", body: "Test notification: alerts will look like this.", url: "/shopping", tag: "spoolroom-test" },
      { vapid: vapid.config },
    );
    refresh();
    if (r.sent > 0) return actionOk(`Test sent to ${r.detail}.`);
    return actionFail(r.removed > 0 && r.failed === 0 ? "That device had unsubscribed and was removed. Turn notifications on again." : `The test didn't go through (${r.detail}).`);
  } catch (e) {
    return failure(e);
  }
}

// ---------------------------------------------------------------------------
// Discord and channel switches (owner only)
// ---------------------------------------------------------------------------

export async function saveDiscordWebhookAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireOwner();
  try {
    // The field is never echoed back on failure: it may hold the secret token.
    saveDiscordWebhook(getDb(), formData.get("webhookUrl"));
    refresh();
    return actionOk("Discord webhook saved. Send a test to check it.");
  } catch (e) {
    return failure(e);
  }
}

export async function removeDiscordWebhookAction(): Promise<ActionState> {
  await requireOwner();
  try {
    removeDiscordWebhook(getDb());
    refresh();
    return actionOk("Discord webhook removed.");
  } catch (e) {
    return failure(e);
  }
}

export async function testDiscordWebhookAction(): Promise<ActionState> {
  await requireOwner();
  try {
    const db = getDb();
    const url = getDiscordWebhookUrl(db);
    if (!url) return actionFail("Save a Discord webhook first.");
    const r = await postToDiscord(
      url,
      discordMessage({ title: "SPOOLROOM test", body: "Alerts will arrive in this channel.", href: "/shopping" }, process.env.APP_URL ?? null),
    );
    recordDiscordTest(db, r.ok ? "Test delivered" : `Test failed: ${r.error}`);
    refresh();
    return r.ok ? actionOk("Test message sent to Discord.") : actionFail(`Discord didn't take the test message (${r.error}).`);
  } catch (e) {
    return failure(e);
  }
}

export async function setAlertRoutesAction(input: { routes: AlertRoutes }): Promise<ActionState> {
  await requireOwner();
  try {
    const routes = {} as AlertRoutes;
    for (const ch of ALERT_CHANNELS) {
      routes[ch] = {} as AlertRoutes[typeof ch];
      for (const g of ALERT_GROUPS) routes[ch][g] = input?.routes?.[ch]?.[g] === true;
    }
    setAlertRoutes(getDb(), routes);
    refresh();
    return actionOk("Alert channels saved.");
  } catch (e) {
    return failure(e);
  }
}

// ---------------------------------------------------------------------------
// Weekly summary (owner)
// ---------------------------------------------------------------------------

export async function saveWeeklyScheduleAction(input: { day?: unknown; hour?: unknown }): Promise<ActionState> {
  await requireOwner();
  try {
    const saved = saveWeeklySchedule(getDb(), { day: input?.day, hour: input?.hour });
    refresh();
    return actionOk(`The weekly summary goes out ${scheduleText(saved)}.`);
  } catch (e) {
    return failure(e);
  }
}

/** One test a minute is plenty (each one is a push to the owner's devices). */
const TEST_SUMMARY_GAP_MS = 60_000;
const testClock = globalThis as unknown as { __spoolroomWeeklyTestAt?: number };

export type WeeklyTestState = ActionState & { preview?: { title: string; body: string } };

/**
 * "Send a test summary now": this week's summary to the owner's own devices only (never Discord,
 * never members), whatever the switches say; the page also shows the text. Once a minute.
 */
export async function sendTestWeeklySummaryAction(): Promise<WeeklyTestState> {
  await requireOwner();
  const now = Date.now();
  const last = testClock.__spoolroomWeeklyTestAt ?? 0;
  if (now - last < TEST_SUMMARY_GAP_MS) return actionFail("A test went out less than a minute ago. Try again in a minute.");
  testClock.__spoolroomWeeklyTestAt = now;
  try {
    const db = getDb();
    const notice = weeklySummaryNow(db, now);
    const preview = { title: notice.title, body: notice.body };
    const out = await deliverWeeklySummary(db, notice, {}, { ownerTest: true });
    refresh();
    if (out.push.startsWith("sent")) return { ...actionOk(`Test summary sent to ${out.push.slice(6, -1)}.`), preview };
    const why =
      out.push === "push not configured"
        ? "Push isn't set up on the server, so here is the text only."
        : out.push === "no devices"
          ? "Turn on notifications on one of your devices to get it there. Here is the text."
          : `The push didn't go through (${out.push}). Here is the text.`;
    return { ok: true, message: why, preview };
  } catch (e) {
    return failure(e);
  }
}
