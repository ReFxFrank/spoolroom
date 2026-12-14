/**
 * Alert delivery (Phase 6, server-only): sends "pending" alerts to web push and Discord.
 *
 * - Runs off the write path: scheduleAlertDelivery() queues one run in this process (single flight;
 *   a request while one runs makes it run once more afterwards) and returns at once.
 * - One attempt per alert and channel, with timeouts (push 8 s, Discord 8 s). The outcome is stored
 *   on the alert (sent / failed / skipped with a short reason); nothing is thrown and nothing retries,
 *   so a dead webhook can't cause a storm.
 * - An alert that cleared or was dismissed before its turn, or is older than a day, is skipped.
 * - Which groups go where: the owner's switches (app setting alert_routes). Push needs the VAPID env
 *   keys and at least one device; Discord a saved webhook URL.
 * - The same queue also sends print-done notifications (src/lib/print-notify): not alerts (no row, no
 *   badge, nothing to clear). Each is already claimed on its print job before it is queued, so it is
 *   sent at most once; the outcome is only on the devices (sendPush) and in the log.
 * - And the weekly summary (src/lib/weekly-summary): claimed on its week before it is queued, same
 *   one-attempt rule; each person can turn it off for their own devices.
 * - And run-out warnings mid-print (src/lib/print-notify/runout*.ts): claimed per print slot before
 *   they are queued, same one-attempt rule; the per-person print push switch covers them too.
 * - And sale alerts (src/lib/sale-watch): a watched staple dropped in price or came back in stock.
 *   The reading is stored before the notice is queued, so each is sent at most once; route group
 *   "sale"; each person can turn them off for their own devices (app setting sale_push_off).
 */
import "server-only";
import { eq } from "drizzle-orm";
import { alerts, type Alert, type AlertDeliveryStatus } from "@/db/schema/alerts";
import type { DbLike } from "@/lib/inventory/db";
import { describeUnexpectedError } from "@/lib/inventory/errors";
import { getAlertRoutes } from "@/lib/inventory/settings";
import { discordMessage, postToDiscord, type FetchLike } from "./discord";
import { ALERT_KIND_GROUP } from "./logic";
import { sendPush, vapidStatus, type PushSender } from "./push";
import type { PrintNotice } from "@/lib/print-notify/message";
import type { RunoutNotice } from "@/lib/print-notify/runout";
import { getPrintPushOff } from "@/lib/print-notify/service";
import type { WeeklySummaryNotice } from "@/lib/weekly-summary/message";
import { getWeeklyPushOff } from "@/lib/weekly-summary/service";
import { SALE_PUSH_OFF_KEY, type SaleNotice } from "@/lib/sale-watch/logic";
import { allowsPush, getPushOff } from "./push-choice";
import { getDiscordWebhookUrl, listAllPushSubscriptions, pendingDeliveries } from "./service";

/** Alerts older than this when their turn comes are not sent any more. */
export const DELIVERY_MAX_AGE_MS = 24 * 3600_000;

export interface DeliveryDeps {
  now?: () => number;
  env?: Record<string, string | undefined>;
  pushSender?: PushSender;
  fetch?: FetchLike;
}

type Outcome = { status: Exclude<AlertDeliveryStatus, "pending">; detail: string | null };

function setPush(db: DbLike, id: number, o: Outcome, now: number) {
  db.update(alerts).set({ pushStatus: o.status, pushDetail: o.detail, pushAt: now }).where(eq(alerts.id, id)).run();
}

function setDiscord(db: DbLike, id: number, o: Outcome, now: number) {
  db.update(alerts).set({ discordStatus: o.status, discordDetail: o.detail, discordAt: now }).where(eq(alerts.id, id)).run();
}

/** Short title for the notification banner ("Low stock", "Printer sync"). */
function pushTitle(a: Alert): string {
  return ALERT_KIND_GROUP[a.kind] === "stock" ? "SPOOLROOM: low stock" : ALERT_KIND_GROUP[a.kind] === "sync" ? "SPOOLROOM: printer sync" : "SPOOLROOM";
}

/** Delivers every pending alert once. Returns how many alerts it handled. Never throws. */
export async function deliverPendingAlerts(db: DbLike, deps: DeliveryDeps = {}): Promise<number> {
  const now = deps.now ?? Date.now;
  const env = deps.env ?? process.env;
  let handled = 0;
  // Bounded: at most a few batches per run (new alerts arriving meanwhile wait for the next run).
  for (let batch = 0; batch < 5; batch += 1) {
    const pending = pendingDeliveries(db, 20);
    if (pending.length === 0) break;
    for (const a of pending) {
      handled += 1;
      try {
        await deliverOne(db, a, deps, env, now);
      } catch (e) {
        // A bug must not leave the alert pending forever (that would retry every minute).
        const o: Outcome = { status: "failed", detail: "internal error" };
        if (a.pushStatus === "pending") setPush(db, a.id, o, now());
        if (a.discordStatus === "pending") setDiscord(db, a.id, o, now());
        console.error(`[alerts] delivery error: ${describeUnexpectedError(e)}`);
      }
    }
  }
  return handled;
}

async function deliverOne(db: DbLike, a: Alert, deps: DeliveryDeps, env: Record<string, string | undefined>, now: () => number): Promise<void> {
  const current = db.select().from(alerts).where(eq(alerts.id, a.id)).get();
  if (!current) return;
  const stale = current.clearedAt !== null ? "Cleared before it was sent" : current.dismissedAt !== null ? "Dismissed before it was sent" : now() - current.openedAt > DELIVERY_MAX_AGE_MS ? "Too old to send" : null;
  const group = ALERT_KIND_GROUP[current.kind];
  const routes = getAlertRoutes(db);

  if (current.pushStatus === "pending") {
    let o: Outcome;
    const vapid = vapidStatus(env);
    if (stale) o = { status: "skipped", detail: stale };
    else if (!routes.push[group]) o = { status: "skipped", detail: "Push is off for this kind" };
    else if (!vapid.ok) o = { status: "skipped", detail: "Push not configured" };
    else {
      const subs = listAllPushSubscriptions(db);
      if (subs.length === 0) o = { status: "skipped", detail: "No devices" };
      else {
        const r = await sendPush(
          db,
          subs,
          { title: pushTitle(current), body: [current.title, current.body].filter(Boolean).join("\n"), url: current.href, tag: current.subjectKey },
          { sender: deps.pushSender, vapid: vapid.config, now, urgency: current.severity === "error" ? "high" : "normal" },
        );
        o = r.sent > 0 ? { status: "sent", detail: r.detail } : r.failed > 0 ? { status: "failed", detail: r.detail } : { status: "skipped", detail: "No devices" };
      }
    }
    setPush(db, current.id, o, now());
  }

  if (current.discordStatus === "pending") {
    let o: Outcome;
    const url = getDiscordWebhookUrl(db);
    if (stale) o = { status: "skipped", detail: stale };
    else if (!routes.discord[group]) o = { status: "skipped", detail: "Discord is off for this kind" };
    else if (!url) o = { status: "skipped", detail: "Discord not set up" };
    else {
      const r = await postToDiscord(url, discordMessage(current, env.APP_URL ?? null), deps.fetch);
      o = r.ok ? { status: "sent", detail: null } : { status: "failed", detail: r.error };
    }
    setDiscord(db, current.id, o, now());
  }
}

// ---------------------------------------------------------------------------
// Print-done notifications
// ---------------------------------------------------------------------------

export interface PrintNoticeOutcome {
  push: string;
  discord: string;
}

/**
 * Sends one print-done notification: push to every device of the people who haven't turned print
 * pushes off for themselves, Discord when the owner switched it on. One attempt each. Never throws.
 */
export async function deliverPrintNotice(db: DbLike, notice: PrintNotice, deps: DeliveryDeps = {}): Promise<PrintNoticeOutcome> {
  const now = deps.now ?? Date.now;
  const env = deps.env ?? process.env;
  const group = notice.outcome === "finished" ? "print_done" : "print_failed";
  const out: PrintNoticeOutcome = { push: "skipped", discord: "skipped" };
  try {
    const routes = getAlertRoutes(db);
    if (routes.push[group]) {
      const vapid = vapidStatus(env);
      if (!vapid.ok) out.push = "push not configured";
      else {
        const off = getPrintPushOff(db);
        const subs = listAllPushSubscriptions(db).filter((s) => (s.memberId === null ? !off.owner : !off.members.includes(s.memberId)));
        if (subs.length === 0) out.push = "no devices";
        else {
          const r = await sendPush(
            db,
            subs,
            { title: notice.title, body: notice.body, url: notice.href, tag: notice.tag },
            { sender: deps.pushSender, vapid: vapid.config, now, urgency: notice.outcome === "failed" ? "high" : "normal" },
          );
          out.push = r.sent > 0 ? `sent (${r.detail})` : r.failed > 0 ? `failed (${r.detail})` : "no devices";
        }
      }
    }
    if (routes.discord[group]) {
      const url = getDiscordWebhookUrl(db);
      if (!url) out.discord = "Discord not set up";
      else {
        const r = await postToDiscord(url, discordMessage(notice, env.APP_URL ?? null), deps.fetch);
        out.discord = r.ok ? "sent" : `failed (${r.error})`;
      }
    }
  } catch (e) {
    console.error(`[alerts] print notification error: ${describeUnexpectedError(e)}`);
  }
  if (out.push.startsWith("failed") || out.discord.startsWith("failed")) {
    // The webhook URL is never part of these texts (postToDiscord keeps it out of its errors).
    console.warn(`[alerts] print notification for print ${notice.jobId}: push ${out.push}, Discord ${out.discord}`);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Run-out warnings mid-print
// ---------------------------------------------------------------------------

/**
 * Sends one run-out warning: push to every device of the people who haven't turned print pushes off
 * for themselves (the same switch as print-done pushes), Discord when the owner switched it on (group
 * print_runout). Urgency high: it is about a print still running. One attempt each. Never throws.
 */
export async function deliverRunoutNotice(db: DbLike, notice: RunoutNotice, deps: DeliveryDeps = {}): Promise<PrintNoticeOutcome> {
  const now = deps.now ?? Date.now;
  const env = deps.env ?? process.env;
  const out: PrintNoticeOutcome = { push: "skipped", discord: "skipped" };
  try {
    const routes = getAlertRoutes(db);
    if (routes.push.print_runout) {
      const vapid = vapidStatus(env);
      if (!vapid.ok) out.push = "push not configured";
      else {
        const off = getPrintPushOff(db);
        const subs = listAllPushSubscriptions(db).filter((s) => allowsPush(off, s.memberId));
        if (subs.length === 0) out.push = "no devices";
        else {
          const r = await sendPush(db, subs, { title: notice.title, body: notice.body, url: notice.href, tag: notice.tag }, { sender: deps.pushSender, vapid: vapid.config, now, urgency: "high" });
          out.push = r.sent > 0 ? `sent (${r.detail})` : r.failed > 0 ? `failed (${r.detail})` : "no devices";
        }
      }
    }
    if (routes.discord.print_runout) {
      const url = getDiscordWebhookUrl(db);
      if (!url) out.discord = "Discord not set up";
      else {
        const r = await postToDiscord(url, discordMessage(notice, env.APP_URL ?? null), deps.fetch);
        out.discord = r.ok ? "sent" : `failed (${r.error})`;
      }
    }
  } catch (e) {
    console.error(`[alerts] run-out warning error: ${describeUnexpectedError(e)}`);
  }
  console.info(`[alerts] run-out warning for print ${notice.jobId} (${notice.slotKey}): push ${out.push}, Discord ${out.discord}`);
  return out;
}

// ---------------------------------------------------------------------------
// Sale alerts
// ---------------------------------------------------------------------------

/**
 * Sends one sale alert (a watched staple dropped in price or came back in stock): push to every
 * device of the people who haven't turned sale pushes off for themselves, Discord when the owner
 * switched it on (group sale). One attempt each. Never throws.
 */
export async function deliverSaleNotice(db: DbLike, notice: SaleNotice, deps: DeliveryDeps = {}): Promise<PrintNoticeOutcome> {
  const now = deps.now ?? Date.now;
  const env = deps.env ?? process.env;
  const out: PrintNoticeOutcome = { push: "skipped", discord: "skipped" };
  try {
    const routes = getAlertRoutes(db);
    if (routes.push.sale) {
      const vapid = vapidStatus(env);
      if (!vapid.ok) out.push = "push not configured";
      else {
        const off = getPushOff(db, SALE_PUSH_OFF_KEY);
        const subs = listAllPushSubscriptions(db).filter((s) => allowsPush(off, s.memberId));
        if (subs.length === 0) out.push = "no devices";
        else {
          const r = await sendPush(db, subs, { title: notice.title, body: notice.body, url: notice.href, tag: notice.tag }, { sender: deps.pushSender, vapid: vapid.config, now });
          out.push = r.sent > 0 ? `sent (${r.detail})` : r.failed > 0 ? `failed (${r.detail})` : "no devices";
        }
      }
    }
    if (routes.discord.sale) {
      const url = getDiscordWebhookUrl(db);
      if (!url) out.discord = "Discord not set up";
      else {
        const r = await postToDiscord(url, discordMessage(notice, env.APP_URL ?? null), deps.fetch);
        out.discord = r.ok ? "sent" : `failed (${r.error})`;
      }
    }
  } catch (e) {
    console.error(`[alerts] sale alert error: ${describeUnexpectedError(e)}`);
  }
  console.info(`[alerts] sale alert for product ${notice.productId}: push ${out.push}, Discord ${out.discord}`);
  return out;
}

// ---------------------------------------------------------------------------
// Weekly summary
// ---------------------------------------------------------------------------

export interface WeeklySummaryOutcome {
  push: string;
  discord: string;
}

/**
 * Sends the weekly summary: push to every device of the people who haven't turned it off for
 * themselves, Discord when the owner switched it on. `ownerTest`: the owner's "Send a test summary
 * now": the owner's own devices only (whatever the switches say), never Discord. One attempt each.
 * Never throws.
 */
export async function deliverWeeklySummary(
  db: DbLike,
  notice: WeeklySummaryNotice,
  deps: DeliveryDeps = {},
  opts: { ownerTest?: boolean } = {},
): Promise<WeeklySummaryOutcome> {
  const now = deps.now ?? Date.now;
  const env = deps.env ?? process.env;
  const out: WeeklySummaryOutcome = { push: "skipped", discord: "skipped" };
  try {
    const routes = getAlertRoutes(db);
    if (opts.ownerTest || routes.push.weekly) {
      const vapid = vapidStatus(env);
      if (!vapid.ok) out.push = "push not configured";
      else {
        const off = getWeeklyPushOff(db);
        const subs = listAllPushSubscriptions(db).filter((s) => (opts.ownerTest ? s.memberId === null : allowsPush(off, s.memberId)));
        if (subs.length === 0) out.push = "no devices";
        else {
          const r = await sendPush(db, subs, { title: notice.title, body: notice.body, url: notice.href, tag: notice.tag }, { sender: deps.pushSender, vapid: vapid.config, now });
          out.push = r.sent > 0 ? `sent (${r.detail})` : r.failed > 0 ? `failed (${r.detail})` : "no devices";
        }
      }
    }
    if (!opts.ownerTest && routes.discord.weekly) {
      const url = getDiscordWebhookUrl(db);
      if (!url) out.discord = "Discord not set up";
      else {
        const r = await postToDiscord(url, discordMessage({ title: notice.title, body: notice.discordBody, href: notice.href }, env.APP_URL ?? null), deps.fetch);
        out.discord = r.ok ? "sent" : `failed (${r.error})`;
      }
    }
  } catch (e) {
    console.error(`[alerts] weekly summary error: ${describeUnexpectedError(e)}`);
  }
  if (!opts.ownerTest) console.info(`[alerts] weekly summary: push ${out.push}, Discord ${out.discord}`);
  return out;
}

// ---------------------------------------------------------------------------
// In-process queue
// ---------------------------------------------------------------------------

const globalForQueue = globalThis as unknown as {
  __spoolroomAlertDelivery?: {
    running: Promise<void> | null;
    again: boolean;
    deps: DeliveryDeps | null;
    getDb: (() => DbLike) | null;
    /** Print-done notifications waiting for their turn (already claimed on their print jobs). */
    notices: PrintNotice[];
    /** Weekly summaries waiting for their turn (already claimed on their week). */
    weekly: WeeklySummaryNotice[];
    /** Run-out warnings waiting for their turn (already claimed on their print slot). */
    runout: RunoutNotice[];
    /** Sale alerts waiting for their turn (their readings already stored). */
    sale: SaleNotice[];
  };
};

/** Notices waiting at most (a burst beyond it is dropped: each was claimed, so none repeats). */
const MAX_QUEUED_NOTICES = 50;

function queue() {
  const q = (globalForQueue.__spoolroomAlertDelivery ??= { running: null, again: false, deps: null, getDb: null, notices: [], weekly: [], runout: [], sale: [] });
  q.notices ??= []; // a queue made by an older module instance (dev hot reload)
  q.weekly ??= [];
  q.runout ??= [];
  q.sale ??= [];
  return q;
}

/** Queues sale alerts and a delivery run; returns at once (never throws). */
export function queueSaleNotices(notices: readonly SaleNotice[]): void {
  if (notices.length === 0) return;
  const q = queue();
  q.sale.push(...notices);
  if (q.sale.length > MAX_QUEUED_NOTICES) q.sale.splice(0, q.sale.length - MAX_QUEUED_NOTICES);
  scheduleAlertDelivery();
}

/** Queues print-done notifications and a delivery run; returns at once (never throws). */
export function queuePrintNotices(notices: readonly PrintNotice[]): void {
  if (notices.length === 0) return;
  const q = queue();
  q.notices.push(...notices);
  if (q.notices.length > MAX_QUEUED_NOTICES) q.notices.splice(0, q.notices.length - MAX_QUEUED_NOTICES);
  scheduleAlertDelivery();
}

/** Queues run-out warnings and a delivery run; returns at once (never throws). */
export function queueRunoutNotices(notices: readonly RunoutNotice[]): void {
  if (notices.length === 0) return;
  const q = queue();
  q.runout.push(...notices);
  if (q.runout.length > MAX_QUEUED_NOTICES) q.runout.splice(0, q.runout.length - MAX_QUEUED_NOTICES);
  scheduleAlertDelivery();
}

/** Queues the weekly summary and a delivery run; returns at once (never throws). */
export function queueWeeklySummary(notice: WeeklySummaryNotice | null): void {
  if (!notice) return;
  const q = queue();
  q.weekly.splice(0, q.weekly.length, notice); // one at a time is all there ever is
  scheduleAlertDelivery();
}

/** Tests / the runner: which database and dependencies the queue uses (default: getDb(), real senders). */
export function configureAlertDelivery(config: { getDb?: () => DbLike; deps?: DeliveryDeps | null }): void {
  const q = queue();
  if (config.getDb) q.getDb = config.getDb;
  if (config.deps !== undefined) q.deps = config.deps;
}

/** Queues a delivery run and returns at once (never throws, never blocks the caller). */
export function scheduleAlertDelivery(): void {
  const q = queue();
  if (q.running) {
    q.again = true;
    return;
  }
  q.running = (async () => {
    try {
      do {
        q.again = false;
        await new Promise((r) => setTimeout(r, 0));
        const db = q.getDb ? q.getDb() : (await import("@/db/client")).getDb();
        await deliverPendingAlerts(db, q.deps ?? {});
        for (let notice = q.notices.shift(); notice; notice = q.notices.shift()) await deliverPrintNotice(db, notice, q.deps ?? {});
        for (let runout = q.runout.shift(); runout; runout = q.runout.shift()) await deliverRunoutNotice(db, runout, q.deps ?? {});
        for (let weekly = q.weekly.shift(); weekly; weekly = q.weekly.shift()) await deliverWeeklySummary(db, weekly, q.deps ?? {});
        for (let sale = q.sale.shift(); sale; sale = q.sale.shift()) await deliverSaleNotice(db, sale, q.deps ?? {});
      } while (q.again || q.notices.length > 0 || q.runout.length > 0 || q.weekly.length > 0 || q.sale.length > 0);
    } catch (e) {
      console.error(`[alerts] delivery run failed: ${describeUnexpectedError(e)}`);
    } finally {
      q.running = null;
    }
  })();
}

/** Resolves when the queued run (if any) has finished (tests). */
export async function alertDeliverySettled(): Promise<void> {
  while (queue().running) await queue().running;
}
