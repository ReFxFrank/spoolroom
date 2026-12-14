// Alerts (Phase 6): dedupe and re-fire, the first-run baseline, sync and label-cap alerts, the in-app
// read state, Discord URL validation and masking, delivery (push 404/410 cleanup, failures recorded,
// channel switches, nothing thrown, the webhook URL never in an error) and push device ownership.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { alertReads, alerts, pushSubscriptions } from "@/db/schema/alerts";
import { printerSyncAccount } from "@/db/schema/printer-sync";
import { createInvite, joinHousehold, removeMember } from "@/lib/auth/household";
import { createOwner } from "@/lib/auth/owner";
import { createProduct, setStaple } from "@/lib/inventory/products";
import { setAlertRoutes, setLabelPhotoSettings } from "@/lib/inventory/settings";
import { changeSpoolStatus, createSpools } from "@/lib/inventory/spools";
import { logLabelPhotoCall } from "@/lib/label-photo/log";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { deliverPendingAlerts } from "../deliver";
import { discordMessage, postToDiscord } from "../discord";
import { evaluateAlerts, resetSyncDownForTests, SYNC_DOWN_AFTER_MS } from "../evaluate";
import { checkDiscordWebhookUrl, deviceLabelFromUserAgent, isPushEndpoint, maskDiscordWebhookUrl } from "../logic";
import { vapidStatus, type PushSender } from "../push";
import {
  dismissAlert,
  getDiscordStatus,
  listOpenAlerts,
  listPushDevices,
  markAlertsRead,
  removePushDevice,
  saveDiscordWebhook,
  savePushSubscription,
  unreadAlertCount,
} from "../service";

const T0 = Date.UTC(2026, 11, 12, 12);
const OFF = { SPOOLROOM_PRINTER_SYNC: "0" };
// Well-formed test values only (a real key pair is never needed: the sender is a fake).
const VAPID_ENV = {
  SPOOLROOM_VAPID_PUBLIC_KEY: `B${"A".repeat(86)}`,
  SPOOLROOM_VAPID_PRIVATE_KEY: "C".repeat(43),
  SPOOLROOM_VAPID_SUBJECT: "mailto:robin@example.com",
  APP_URL: "https://spoolroom.example.test",
};
const WEBHOOK = "https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz_ABCDEFG-123";
const KEY = "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM";
const AUTH = "tBHItJI5svbpez7KI4CCXg";

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
  resetSyncDownForTests();
});
afterEach(() => t.close());

/** A staple that just ran out of sealed spools, after a quiet baseline run. */
function lowStaple(now = T0) {
  const product = createProduct(t.db, { brandName: "Bambu Lab", line: "PLA Basic", material: "PLA", colorName: "Jade White", netWeightG: 1000 });
  setStaple(t.db, product.id, true, { minSealed: 1 });
  const [spool] = createSpools(t.db, { productId: product.id });
  evaluateAlerts(t.db, now - 1000, { env: OFF });
  changeSpoolStatus(t.db, spool.id, "open");
  const result = evaluateAlerts(t.db, now, { env: OFF });
  return { product, spool, alert: result.opened[0] };
}

function subscribe(memberId: number | null, host = "fcm.googleapis.com", n = 1) {
  return savePushSubscription(t.db, { endpoint: `https://${host}/fcm/send/device-${memberId ?? "owner"}-${n}`, keys: { p256dh: KEY, auth: AUTH } }, memberId, "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1");
}

describe("evaluator", () => {
  it("the first run on a database is a quiet baseline: alerts that are already true are listed but not sent", () => {
    const product = createProduct(t.db, { brandName: "eSUN", material: "PETG", colorName: "Grey", netWeightG: 1000 });
    setStaple(t.db, product.id, true, { minSealed: 1 });
    const first = evaluateAlerts(t.db, T0, { env: OFF });
    expect(first.opened).toEqual([expect.objectContaining({ kind: "low_stock", pushStatus: "skipped", discordStatus: "skipped" })]);
    expect(unreadAlertCount(t.db, null)).toBe(1);
  });

  it("the read state drives the badge; dismiss hides an alert without letting it fire again", () => {
    const { alert } = lowStaple();
    expect(unreadAlertCount(t.db, null)).toBe(1);
    expect(markAlertsRead(t.db, null, T0 + 1)).toBe(1);
    expect(unreadAlertCount(t.db, null)).toBe(0);
    expect(listOpenAlerts(t.db, null)).toEqual([expect.objectContaining({ id: alert.id, read: true, title: "Low stock: Bambu Lab PLA Basic Jade White" })]);
    dismissAlert(t.db, alert.id, T0 + 2);
    expect(listOpenAlerts(t.db, null)).toEqual([]);
    expect(evaluateAlerts(t.db, T0 + 3, { env: OFF }).opened).toEqual([]);
    expect(() => dismissAlert(t.db, alert.id)).toThrow(/already gone/);
  });

  it("a Bambu sign-in that expired or expires soon alerts (sync on), and clears after reconnecting", () => {
    const env = {};
    evaluateAlerts(t.db, T0, { env, syncPhase: "connected" });
    t.db.insert(printerSyncAccount).values({ id: 1, email: "f@example.com", uid: "1234567", tokenCiphertext: "v1.x", tokenObtainedAt: T0 - 85 * 86_400_000, tokenExpiresAt: T0 + 3 * 86_400_000 }).run();
    const soon = evaluateAlerts(t.db, T0 + 1, { env, syncPhase: "connected" });
    expect(soon.opened).toEqual([expect.objectContaining({ kind: "sync_token_expiring", severity: "warning", href: "/settings/printers" })]);
    const expired = evaluateAlerts(t.db, T0 + 4 * 86_400_000, { env, syncPhase: "token_expired" });
    expect(expired.opened).toEqual([expect.objectContaining({ kind: "sync_token_expired", severity: "error" })]);
    expect(expired.cleared).toBe(1);
    t.db.update(printerSyncAccount).set({ tokenExpiresAt: T0 + 90 * 86_400_000 }).run();
    expect(evaluateAlerts(t.db, T0 + 5 * 86_400_000, { env, syncPhase: "connected" }).cleared).toBe(1);
    // Turned off on the server (vitest / CI): no sync alerts at all.
    t.db.update(printerSyncAccount).set({ tokenExpiresAt: T0 }).run();
    expect(evaluateAlerts(t.db, T0 + 6 * 86_400_000, { env: OFF }).opened).toEqual([]);
  });

  it("printer sync down alerts only after 15 minutes", () => {
    const env = {};
    t.db.insert(printerSyncAccount).values({ id: 1, email: "f@example.com", uid: "1234567", tokenCiphertext: "v1.x", tokenObtainedAt: T0, tokenExpiresAt: T0 + 90 * 86_400_000 }).run();
    evaluateAlerts(t.db, T0, { env, syncPhase: "connected" });
    expect(evaluateAlerts(t.db, T0 + 1000, { env, syncPhase: "waiting" }).opened).toEqual([]);
    expect(evaluateAlerts(t.db, T0 + SYNC_DOWN_AFTER_MS - 1000, { env, syncPhase: "waiting" }).opened).toEqual([]);
    const down = evaluateAlerts(t.db, T0 + SYNC_DOWN_AFTER_MS + 1000, { env, syncPhase: "waiting" });
    expect(down.opened).toEqual([expect.objectContaining({ kind: "sync_down", subjectKey: "sync:down" })]);
    expect(evaluateAlerts(t.db, T0 + SYNC_DOWN_AFTER_MS + 2000, { env, syncPhase: "connected" }).cleared).toBe(1);
  });

  it("the label-photo cap reached alerts once per month", () => {
    evaluateAlerts(t.db, T0, { env: OFF });
    setLabelPhotoSettings(t.db, { enabled: "on", capDollars: "1" });
    logLabelPhotoCall(t.db, { model: "claude-opus-5-5", outcome: "ok", inputTokens: 1, outputTokens: 1, estCostCents: 150 }, new Date(T0));
    const r = evaluateAlerts(t.db, T0 + 1, { env: OFF });
    expect(r.opened).toEqual([expect.objectContaining({ kind: "label_photo_cap", subjectKey: "label_photo:cap:2026-12" })]);
    expect(evaluateAlerts(t.db, T0 + 2, { env: OFF }).opened).toEqual([]);
  });
});

describe("Discord webhook URL", () => {
  it("accepts only Discord webhook URLs", () => {
    expect(checkDiscordWebhookUrl(WEBHOOK)).toMatchObject({ ok: true, webhookId: "123456789012345678" });
    expect(checkDiscordWebhookUrl(WEBHOOK.replace("discord.com", "discordapp.com")).ok).toBe(true);
    for (const bad of [
      "",
      "http://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz",
      "https://discord.com.evil.example/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz",
      "https://evil.example/https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz",
      `${WEBHOOK}?wait=true`,
      "https://discord.com/api/webhooks/123456789012345678",
      "https://user@discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz",
    ]) {
      expect(checkDiscordWebhookUrl(bad).ok, bad).toBe(false);
    }
  });

  it("is never shown back in full after saving", () => {
    expect(maskDiscordWebhookUrl(WEBHOOK)).toBe("Discord webhook …5678");
    saveDiscordWebhook(t.db, `  ${WEBHOOK}  `, T0);
    const status = getDiscordStatus(t.db);
    expect(status.masked).toBe("Discord webhook …5678");
    expect(JSON.stringify(status)).not.toContain("abcdefghij");
    expect(() => saveDiscordWebhook(t.db, "https://example.com/hook")).toThrow(/isn't a Discord webhook/);
  });

  it("posts without mentions and never puts the URL in an error", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const ok = await postToDiscord(WEBHOOK, "hi @everyone", async (url, init) => {
      calls.push({ url, init });
      return { ok: true, status: 204 };
    });
    expect(ok).toEqual({ ok: true });
    expect(JSON.parse(String(calls[0].init.body))).toMatchObject({ content: "hi @everyone", allowed_mentions: { parse: [] } });
    const failed = await postToDiscord(WEBHOOK, "x", async () => {
      throw new Error(`connect ECONNREFUSED ${WEBHOOK}`);
    });
    expect(failed).toEqual({ ok: false, error: "no answer from Discord" });
    expect(await postToDiscord(WEBHOOK, "x", async () => ({ ok: false, status: 404 }))).toMatchObject({ ok: false, error: expect.stringMatching(/^HTTP 404/) });
    expect(discordMessage({ title: "Low stock: **X**", body: "0 sealed", href: "/shopping" }, "https://spoolroom.example.test/")).toBe(
      "**Low stock: X**\n0 sealed\nhttps://spoolroom.example.test/shopping",
    );
  });
});

describe("delivery", () => {
  it("sends pending alerts to push and Discord once, and deletes subscriptions the push service says are gone", async () => {
    createOwner(t.db, { passwordHash: "$argon2id$x" });
    const keep = subscribe(null, "fcm.googleapis.com", 1);
    const gone = subscribe(null, "web.push.apple.com", 2);
    const broken = subscribe(null, "updates.push.services.mozilla.com", 3);
    saveDiscordWebhook(t.db, WEBHOOK);
    const { alert } = lowStaple();
    const pushed: string[] = [];
    const sender: PushSender = async (sub, payload) => {
      pushed.push(payload);
      if (sub.endpoint.includes("apple")) throw Object.assign(new Error("Received unexpected response code"), { statusCode: 410 });
      if (sub.endpoint.includes("mozilla")) throw Object.assign(new Error("Received unexpected response code"), { statusCode: 500 });
    };
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 204 }));

    expect(await deliverPendingAlerts(t.db, { env: VAPID_ENV, pushSender: sender, fetch: fetchImpl, now: () => T0 + 10 })).toBe(1);

    const row = t.db.select().from(alerts).all().find((a) => a.id === alert.id)!;
    expect(row).toMatchObject({ pushStatus: "sent", discordStatus: "sent", pushAt: T0 + 10 });
    expect(row.pushDetail).toBe("1 of 3 devices; HTTP 500; 1 old removed");
    expect(JSON.parse(pushed[0])).toEqual({ title: "SPOOLROOM: low stock", body: expect.stringContaining("Jade White"), url: "/shopping", tag: alert.subjectKey });
    const left = t.db.select().from(pushSubscriptions).all();
    expect(left.map((s) => s.id).sort()).toEqual([keep.id, broken.id].sort());
    expect(left.find((s) => s.id === broken.id)!.lastError).toBe("HTTP 500");
    expect(left.find((s) => s.id === keep.id)!.lastSuccessAt).toBe(T0 + 10);
    expect(gone.id).not.toBe(keep.id);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0]).toBeDefined();

    // Nothing pending any more: a second run sends nothing (no retries).
    expect(await deliverPendingAlerts(t.db, { env: VAPID_ENV, pushSender: sender, fetch: fetchImpl })).toBe(0);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("records failures and skips on the alert instead of throwing", async () => {
    subscribe(null);
    saveDiscordWebhook(t.db, WEBHOOK);
    lowStaple();
    // Delivery's clock pinned next to the alert (it skips alerts older than 24 h by the real clock).
    const r = await deliverPendingAlerts(t.db, {
      now: () => T0 + 10,
      env: VAPID_ENV,
      pushSender: async () => {
        throw Object.assign(new Error("Socket timeout"), {});
      },
      fetch: async () => {
        throw Object.assign(new Error("timeout"), { name: "TimeoutError" });
      },
    });
    expect(r).toBe(1);
    const [row] = t.db.select().from(alerts).all();
    expect(row).toMatchObject({ pushStatus: "failed", pushDetail: "timed out", discordStatus: "failed", discordDetail: "timed out" });
    expect(JSON.stringify(row)).not.toContain("abcdefghij");
  });

  it("follows the owner's channel switches and skips what isn't set up", async () => {
    lowStaple();
    setAlertRoutes(t.db, {
      push: { stock: false, sync: true, spend: true, drying: true, print_done: true, print_failed: true, print_runout: true, weekly: true, sale: true },
      discord: { stock: true, sync: true, spend: true, drying: true, print_done: false, print_failed: false, print_runout: false, weekly: false, sale: false },
    });
    const sender = vi.fn<PushSender>(async () => undefined);
    await deliverPendingAlerts(t.db, { env: VAPID_ENV, pushSender: sender, fetch: async () => ({ ok: true, status: 204 }), now: () => T0 + 10 });
    const [row] = t.db.select().from(alerts).all();
    expect(row).toMatchObject({ pushStatus: "skipped", pushDetail: "Push is off for this kind", discordStatus: "skipped", discordDetail: "Discord not set up" });
    expect(sender).not.toHaveBeenCalled();
  });

  it("push without VAPID keys is 'Not configured' and sends nothing", async () => {
    expect(vapidStatus({})).toMatchObject({ ok: false, message: expect.stringMatching(/^Not configured/) });
    expect(vapidStatus({ ...VAPID_ENV, SPOOLROOM_VAPID_PUBLIC_KEY: "short" }).ok).toBe(false);
    expect(vapidStatus({ ...VAPID_ENV, SPOOLROOM_VAPID_SUBJECT: "robin" }).ok).toBe(false);
    expect(vapidStatus(VAPID_ENV).ok).toBe(true);
    subscribe(null);
    lowStaple();
    const sender = vi.fn<PushSender>(async () => undefined);
    await deliverPendingAlerts(t.db, { env: {}, pushSender: sender, now: () => T0 + 10 });
    expect(t.db.select().from(alerts).all()[0]).toMatchObject({ pushStatus: "skipped", pushDetail: "Push not configured" });
    expect(sender).not.toHaveBeenCalled();
  });

  it("an alert that cleared before its turn is skipped", async () => {
    const { product } = lowStaple();
    createSpools(t.db, { productId: product.id });
    evaluateAlerts(t.db, T0 + 5, { env: OFF });
    subscribe(null);
    const sender = vi.fn<PushSender>(async () => undefined);
    await deliverPendingAlerts(t.db, { env: VAPID_ENV, pushSender: sender, now: () => T0 + 10 });
    expect(t.db.select().from(alerts).all()[0]).toMatchObject({ pushStatus: "skipped", pushDetail: "Cleared before it was sent" });
    expect(sender).not.toHaveBeenCalled();
  });
});

describe("push devices", () => {
  it("accepts only browser push service endpoints", () => {
    expect(isPushEndpoint("https://fcm.googleapis.com/fcm/send/abc")).toBe(true);
    expect(isPushEndpoint("https://web.push.apple.com/QGx")).toBe(true);
    expect(isPushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/x")).toBe(true);
    expect(isPushEndpoint("https://wns2-par02p.notify.windows.com/w/?token=x")).toBe(true);
    for (const bad of ["http://fcm.googleapis.com/x", "https://localhost/x", "https://127.0.0.1/x", "https://evil.example/fcm.googleapis.com", "https://fcm.googleapis.com:8443/x", "x"]) {
      expect(isPushEndpoint(bad), bad).toBe(false);
    }
    expect(() => savePushSubscription(t.db, { endpoint: "https://169.254.169.254/latest", keys: { p256dh: KEY, auth: AUTH } }, null, null)).toThrow(/can't use/);
    expect(deviceLabelFromUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36")).toBe("Chrome on Windows");
  });

  it("each person sees and removes only their own devices; removing a member drops theirs", () => {
    createOwner(t.db, { passwordHash: "$argon2id$x" });
    const { token } = createInvite(t.db, { displayName: "Alex" });
    const joined = joinHousehold(t.db, { token, loginName: "alex", passwordHash: "$argon2id$m", passkey: null });
    if (!joined.ok) throw new Error("join failed");
    const alexId = joined.member.id;
    const mine = subscribe(null);
    const theirs = subscribe(alexId);
    expect(mine.label).toBe("iPhone");
    expect(listPushDevices(t.db, null).map((d) => d.id)).toEqual([mine.id]);
    expect(listPushDevices(t.db, alexId).map((d) => d.id)).toEqual([theirs.id]);
    expect(removePushDevice(t.db, alexId, { id: mine.id })).toBe(false);
    expect(listPushDevices(t.db, null)).toHaveLength(1);
    removeMember(t.db, alexId);
    expect(t.db.select().from(pushSubscriptions).all().map((s) => s.id)).toEqual([mine.id]);
    expect(removePushDevice(t.db, null, { endpoint: mine.endpoint })).toBe(true);
  });
});

describe("per-person read state", () => {
  function household() {
    createOwner(t.db, { passwordHash: "$argon2id$x" });
    const ids: number[] = [];
    for (const [name, login] of [["Alex", "alex"], ["Sam", "sam"]] as const) {
      const { token } = createInvite(t.db, { displayName: name });
      const joined = joinHousehold(t.db, { token, loginName: login, passwordHash: "$argon2id$m", passkey: null });
      if (!joined.ok) throw new Error("join failed");
      ids.push(joined.member.id);
    }
    return { alex: ids[0]!, sam: ids[1]! };
  }
  const readFlags = (reader: number | null) => listOpenAlerts(t.db, reader).map((a) => a.read);

  it("one person reading leaves everyone else's badge and list unchanged (owner, then a member)", () => {
    const { alex, sam } = household();
    lowStaple();
    for (const who of [null, alex, sam]) expect(unreadAlertCount(t.db, who)).toBe(1);

    expect(markAlertsRead(t.db, null, T0 + 1)).toBe(1);
    expect(unreadAlertCount(t.db, null)).toBe(0);
    expect(readFlags(null)).toEqual([true]);
    expect(unreadAlertCount(t.db, alex)).toBe(1);
    expect(readFlags(alex)).toEqual([false]);

    expect(markAlertsRead(t.db, alex, T0 + 2)).toBe(1);
    expect(unreadAlertCount(t.db, alex)).toBe(0);
    expect(unreadAlertCount(t.db, sam)).toBe(1);
    // Marking again changes nothing and adds no duplicate rows (the owner's null member_id included).
    expect(markAlertsRead(t.db, null, T0 + 3)).toBe(0);
    expect(markAlertsRead(t.db, alex, T0 + 3)).toBe(0);
    expect(t.db.select().from(alertReads).all()).toEqual([
      expect.objectContaining({ memberId: null, readAt: T0 + 1 }),
      expect.objectContaining({ memberId: alex, readAt: T0 + 2 }),
    ]);
  });

  it("the database refuses a second read row for the same alert and person, the owner included", () => {
    const { alex } = household();
    const { alert } = lowStaple();
    t.db.insert(alertReads).values({ alertId: alert.id, memberId: null, readAt: T0 }).run();
    expect(() => t.db.insert(alertReads).values({ alertId: alert.id, memberId: null, readAt: T0 + 1 }).run()).toThrow(/UNIQUE/);
    t.db.insert(alertReads).values({ alertId: alert.id, memberId: alex, readAt: T0 }).run();
    expect(() => t.db.insert(alertReads).values({ alertId: alert.id, memberId: alex, readAt: T0 + 1 }).run()).toThrow(/UNIQUE/);
  });

  it("mark all covers every open alert for that person only; a new alert is unread again for everyone", () => {
    const { alex } = household();
    lowStaple();
    const other = createProduct(t.db, { brandName: "eSUN", material: "PETG", colorName: "Grey", netWeightG: 1000 });
    setStaple(t.db, other.id, true, { minSealed: 1 });
    evaluateAlerts(t.db, T0 + 1, { env: OFF });
    expect(unreadAlertCount(t.db, alex)).toBe(2);
    expect(markAlertsRead(t.db, alex, T0 + 2)).toBe(2);
    expect(unreadAlertCount(t.db, alex)).toBe(0);
    expect(unreadAlertCount(t.db, null)).toBe(2);

    const third = createProduct(t.db, { brandName: "Polymaker", material: "PLA", colorName: "Teal", netWeightG: 1000 });
    setStaple(t.db, third.id, true, { minSealed: 1 });
    evaluateAlerts(t.db, T0 + 3, { env: OFF });
    expect(unreadAlertCount(t.db, alex)).toBe(1);
    expect(unreadAlertCount(t.db, null)).toBe(3);
  });

  it("dismissing stays shared and doesn't count as unread for anyone", () => {
    const { alex } = household();
    const { alert } = lowStaple();
    dismissAlert(t.db, alert.id, T0 + 1);
    expect(unreadAlertCount(t.db, null)).toBe(0);
    expect(unreadAlertCount(t.db, alex)).toBe(0);
    expect(listOpenAlerts(t.db, alex)).toEqual([]);
  });

  it("an alert read under the old shared flag (before 0010) stays read for everyone", () => {
    const { alex } = household();
    lowStaple();
    t.db.update(alerts).set({ readAt: T0 }).run();
    expect(unreadAlertCount(t.db, null)).toBe(0);
    expect(unreadAlertCount(t.db, alex)).toBe(0);
    expect(readFlags(alex)).toEqual([true]);
    expect(markAlertsRead(t.db, alex, T0 + 1)).toBe(0);
  });

  it("removing a member deletes their read rows and leaves the others'", () => {
    const { alex, sam } = household();
    lowStaple();
    markAlertsRead(t.db, null, T0 + 1);
    markAlertsRead(t.db, alex, T0 + 1);
    markAlertsRead(t.db, sam, T0 + 1);
    expect(removeMember(t.db, alex)).toBe(true);
    expect(t.db.select().from(alertReads).all().map((r) => r.memberId)).toEqual([null, sam]);
    expect(unreadAlertCount(t.db, null)).toBe(0);
    expect(unreadAlertCount(t.db, sam)).toBe(0);
  });
});
