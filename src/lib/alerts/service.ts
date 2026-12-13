/**
 * Alerts (Phase 6, server-only): the in-app list and its read state, the Discord webhook setting
 * and each person's push devices. Delivery lives in deliver.ts, the evaluator in evaluate.ts.
 *
 * Read state is per person (alert_reads; member_id null = the owner): one person opening the list
 * doesn't clear anyone else's badge. Dismissing is shared by the household (one list, like the
 * shopping list).
 */
import "server-only";
import { and, desc, eq, exists, isNotNull, isNull, not, or, sql, type SQL } from "drizzle-orm";
import { alertConfig, alertReads, alerts, pushSubscriptions, type PushSubscriptionRow } from "@/db/schema/alerts";
import type { DbLike } from "@/lib/inventory/db";
import { InventoryError } from "@/lib/inventory/errors";
import { checkDiscordWebhookUrl, deviceLabelFromUserAgent, isPushEndpoint, maskDiscordWebhookUrl, type AlertView } from "./logic";

// ---------------------------------------------------------------------------
// In-app list (read state per person; dismissal shared by the household)
// ---------------------------------------------------------------------------

/** Whose read state: null = the owner, else household_members.id (actorMemberId(session.actor)). */
export type AlertReader = number | null;

const readerIs = (memberId: AlertReader) =>
  memberId === null ? isNull(alertReads.memberId) : eq(alertReads.memberId, memberId);

/**
 * Has this person seen the alert? Their own alert_reads row, or the legacy shared flag
 * (alerts.read_at, set before 0010: read for everyone).
 */
function readBy(db: DbLike, memberId: AlertReader): SQL {
  const own = db
    .select({ one: sql`1` })
    .from(alertReads)
    .where(and(eq(alertReads.alertId, alerts.id), readerIs(memberId)));
  return or(isNotNull(alerts.readAt), exists(own))!;
}

/** Open alerts nobody dismissed, newest first, with `read` for this person. */
export function listOpenAlerts(db: DbLike, memberId: AlertReader, limit = 50): AlertView[] {
  return db
    .select({ a: alerts, read: sql<number>`case when ${readBy(db, memberId)} then 1 else 0 end` })
    .from(alerts)
    .where(and(isNull(alerts.clearedAt), isNull(alerts.dismissedAt)))
    .orderBy(desc(alerts.openedAt), desc(alerts.id))
    .limit(limit)
    .all()
    .map(({ a, read }) => ({
      id: a.id,
      kind: a.kind,
      severity: a.severity,
      title: a.title,
      body: a.body,
      href: a.href,
      openedAt: a.openedAt,
      read: Number(read) === 1,
      push: { status: a.pushStatus, detail: a.pushDetail },
      discord: { status: a.discordStatus, detail: a.discordDetail },
    }));
}

/** The in-app badge: open, undismissed alerts this person hasn't seen yet. */
export function unreadAlertCount(db: DbLike, memberId: AlertReader): number {
  const row = db
    .select({ n: sql<number>`count(*)` })
    .from(alerts)
    .where(and(isNull(alerts.clearedAt), isNull(alerts.dismissedAt), not(readBy(db, memberId))))
    .get();
  return Number(row?.n ?? 0);
}

/**
 * Marks every alert in the list (open, not dismissed) as seen by this person (opening the Shopping
 * screen); everyone else's badge is unchanged. Returns how many alerts changed for them.
 */
export function markAlertsRead(db: DbLike, memberId: AlertReader, now = Date.now()): number {
  const unread = db
    .select({ id: alerts.id })
    .from(alerts)
    .where(and(isNull(alerts.clearedAt), isNull(alerts.dismissedAt), not(readBy(db, memberId))))
    .all();
  let changed = 0;
  for (const { id } of unread) {
    changed += db.insert(alertReads).values({ alertId: id, memberId, readAt: now }).onConflictDoNothing().run().changes;
  }
  return changed;
}

/** Hides one open alert from the household's list (it stays open, so the same problem doesn't fire again). */
export function dismissAlert(db: DbLike, id: number, now = Date.now()): void {
  const changed = db
    .update(alerts)
    .set({ dismissedAt: now })
    .where(and(eq(alerts.id, id), isNull(alerts.dismissedAt)))
    .run().changes;
  if (changed !== 1) throw new InventoryError("not_found", "That alert is already gone. Reload the page.");
}

// ---------------------------------------------------------------------------
// Discord webhook (owner-only; the actions check requireOwner)
// ---------------------------------------------------------------------------

export interface DiscordStatus {
  /** "Discord webhook …4821" or null when none is saved. Never the URL itself. */
  masked: string | null;
  savedAt: number | null;
  lastTestAt: number | null;
  lastResult: string | null;
}

export function getDiscordStatus(db: DbLike): DiscordStatus {
  const row = db.select().from(alertConfig).where(eq(alertConfig.id, 1)).get();
  return {
    masked: maskDiscordWebhookUrl(row?.discordUrl),
    savedAt: row?.discordSavedAt ?? null,
    lastTestAt: row?.discordLastTestAt ?? null,
    lastResult: row?.discordLastResult ?? null,
  };
}

/** The stored webhook URL (server-side delivery only; never sent to a browser or logged). */
export function getDiscordWebhookUrl(db: DbLike): string | null {
  return db.select({ url: alertConfig.discordUrl }).from(alertConfig).where(eq(alertConfig.id, 1)).get()?.url ?? null;
}

function upsertConfig(db: DbLike, set: Partial<typeof alertConfig.$inferInsert>, now: number): void {
  db.insert(alertConfig)
    .values({ id: 1, ...set, updatedAt: now })
    .onConflictDoUpdate({ target: alertConfig.id, set: { ...set, updatedAt: now } })
    .run();
}

/** Saves the webhook URL after checking it is a Discord webhook. Throws InventoryError("invalid"). */
export function saveDiscordWebhook(db: DbLike, raw: unknown, now = Date.now()): DiscordStatus {
  const check = checkDiscordWebhookUrl(raw);
  if (!check.ok) throw new InventoryError("invalid", check.message, "webhookUrl");
  upsertConfig(db, { discordUrl: check.url, discordSavedAt: now, discordLastTestAt: null, discordLastResult: null }, now);
  return getDiscordStatus(db);
}

export function removeDiscordWebhook(db: DbLike, now = Date.now()): void {
  upsertConfig(db, { discordUrl: null, discordSavedAt: null, discordLastTestAt: null, discordLastResult: null }, now);
}

export function recordDiscordTest(db: DbLike, result: string, now = Date.now()): void {
  upsertConfig(db, { discordLastTestAt: now, discordLastResult: result.slice(0, 200) }, now);
}

// ---------------------------------------------------------------------------
// Push devices (each person manages their own)
// ---------------------------------------------------------------------------

export interface PushDeviceView {
  id: number;
  label: string;
  createdAt: number;
  lastSuccessAt: number | null;
  lastError: string | null;
  /** The endpoint, so the browser can tell which row is itself (only ever sent to its owner). */
  endpoint: string;
}

/** Who a subscription belongs to: null = the owner. */
const ownerIs = (memberId: number | null) =>
  memberId === null ? isNull(pushSubscriptions.memberId) : eq(pushSubscriptions.memberId, memberId);

export function listPushDevices(db: DbLike, memberId: number | null): PushDeviceView[] {
  return db
    .select()
    .from(pushSubscriptions)
    .where(ownerIs(memberId))
    .orderBy(pushSubscriptions.createdAt)
    .all()
    .map((s) => ({ id: s.id, label: s.deviceLabel, createdAt: s.createdAt, lastSuccessAt: s.lastSuccessAt, lastError: s.lastError, endpoint: s.endpoint }));
}

export function listAllPushSubscriptions(db: DbLike): PushSubscriptionRow[] {
  return db.select().from(pushSubscriptions).all();
}

export function listPushSubscriptionsOf(db: DbLike, memberId: number | null): PushSubscriptionRow[] {
  return db.select().from(pushSubscriptions).where(ownerIs(memberId)).all();
}

export interface PushSubscriptionInput {
  endpoint?: unknown;
  keys?: { p256dh?: unknown; auth?: unknown } | null;
}

const KEY = /^[A-Za-z0-9_-]{16,200}={0,2}$/;

/**
 * Stores this browser's push subscription for the signed-in person. The same endpoint signed in as
 * someone else moves to them (one browser = one person's device).
 */
export function savePushSubscription(
  db: DbLike,
  input: PushSubscriptionInput,
  memberId: number | null,
  userAgent: string | null,
  now = Date.now(),
): PushDeviceView {
  const endpoint = input?.endpoint;
  const p256dh = input?.keys?.p256dh;
  const auth = input?.keys?.auth;
  if (!isPushEndpoint(endpoint) || typeof p256dh !== "string" || typeof auth !== "string" || !KEY.test(p256dh) || !KEY.test(auth)) {
    throw new InventoryError("invalid", "This browser sent a push subscription SPOOLROOM can't use.");
  }
  const label = deviceLabelFromUserAgent(userAgent);
  db.insert(pushSubscriptions)
    .values({ memberId, endpoint, p256dh, auth, deviceLabel: label, createdAt: now })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: { memberId, p256dh, auth, deviceLabel: label, lastError: null, lastErrorAt: null },
    })
    .run();
  return listPushDevices(db, memberId).find((d) => d.endpoint === endpoint)!;
}

/** Removes one of the caller's own devices, by id or endpoint. Someone else's is "not found". */
export function removePushDevice(db: DbLike, memberId: number | null, which: { id?: number; endpoint?: string }): boolean {
  const match =
    which.id !== undefined
      ? eq(pushSubscriptions.id, which.id)
      : typeof which.endpoint === "string"
        ? eq(pushSubscriptions.endpoint, which.endpoint)
        : null;
  if (!match) return false;
  return db.delete(pushSubscriptions).where(and(match, ownerIs(memberId))).run().changes > 0;
}

/** A member was removed: their devices stop getting pushes. */
export function removeMemberPushDevices(db: DbLike, memberId: number): void {
  db.delete(pushSubscriptions).where(eq(pushSubscriptions.memberId, memberId)).run();
}

export function deletePushSubscription(db: DbLike, id: number): void {
  db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, id)).run();
}

export function recordPushResult(db: DbLike, id: number, result: { ok: true } | { ok: false; error: string }, now = Date.now()): void {
  db.update(pushSubscriptions)
    .set(result.ok ? { lastSuccessAt: now, lastError: null, lastErrorAt: null } : { lastError: result.error.slice(0, 200), lastErrorAt: now })
    .where(eq(pushSubscriptions.id, id))
    .run();
}

/** Alerts still waiting for push or Discord, oldest first. */
export function pendingDeliveries(db: DbLike, limit = 20) {
  return db
    .select()
    .from(alerts)
    .where(or(eq(alerts.pushStatus, "pending"), eq(alerts.discordStatus, "pending")))
    .orderBy(alerts.id)
    .limit(limit)
    .all();
}
