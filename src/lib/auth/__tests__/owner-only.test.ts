// Owner-only gates: every owner-only Server Action and route refuses a household member (and lets
// the owner through), and a static scan pins the exact list of owner-only entry points so a new
// admin action can't ship without requireOwner() / requireApiOwner().
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/client";
import { householdInvites, householdMembers } from "@/db/schema/auth";
import { appSettings } from "@/db/schema/inventory";
import { printerSyncAccount, printerSyncLog, printerSyncSettings } from "@/db/schema/printer-sync";
import { tvDevices, tvPairings } from "@/db/schema/tv";
import { haTokens } from "@/db/schema/home-assistant";
import { alertConfig, alertReads, alerts, pushSubscriptions } from "@/db/schema/alerts";
import { shoppingItems } from "@/db/schema/shopping";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";

const state = vi.hoisted(() => ({ db: undefined as unknown as Db, cookies: new Map<string, string>() }));

vi.mock("@/db/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/db/client")>()),
  getDb: () => state.db,
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ origin: "http://localhost:3000" }),
  cookies: async () => ({
    get: (name: string) => (state.cookies.has(name) ? { name, value: state.cookies.get(name) } : undefined),
    set: (name: string, value: string) => void state.cookies.set(name, value),
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw Object.assign(new Error(`NEXT_REDIRECT ${url}`), { url });
  },
}));
vi.mock("next/cache", () => ({ refresh: () => {}, revalidatePath: () => {}, updateTag: () => {}, revalidateTag: () => {} }));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {},
}));

const people = await import("@/app/(app)/settings/people/actions");
const labelPhoto = await import("@/lib/label-photo/actions");
const printerSettings = await import("@/app/(app)/settings/printers/actions");
const tvActions = await import("@/app/(app)/settings/people/tv-actions");
const haActions = await import("@/app/(app)/settings/home-assistant/actions");
const { authenticateHaToken, createHaToken } = await import("@/lib/ha/tokens");
const alertSettings = await import("@/app/(app)/settings/alerts/actions");
const shopping = await import("@/app/(app)/shopping/actions");
const dryingSettings = await import("@/app/(app)/settings/drying-actions");
const sampleData = await import("@/app/(app)/sample-data/actions");
const { startPairing } = await import("@/lib/tv/pairing");
const { getSyncSettings } = await import("@/lib/printer-sync/store");
const backupRoute = await import("@/app/api/backup/route");
const restoreRoute = await import("@/app/api/backup/restore/route");
const { createOwner } = await import("../owner");
const { createInvite, joinHousehold } = await import("../household");
const { createSession } = await import("../session-store");
const { sessionCookieName } = await import("../cookies");
const { OWNER_ONLY_REDIRECT } = await import("../session");

let t: TestDb;
let memberId: number;
let inviteId: number;
let pairCode: string;
let tvId: number;
let haTokenId: number;
const WEBHOOK = "https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz_ABCDEFG-123";

function signInAs(kind: "owner" | "member") {
  const actor = kind === "owner" ? ({ kind: "owner" } as const) : ({ kind: "member", memberId, displayName: "Alex" } as const);
  const { token } = createSession(t.db, { actor });
  state.cookies = new Map([[sessionCookieName(), token]]);
}

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

async function redirectOf(run: () => Promise<unknown>): Promise<string | null> {
  try {
    await run();
    return null;
  } catch (e) {
    return (e as { url?: string }).url ?? `threw ${(e as Error).message}`;
  }
}

/** Every owner-only Server Action, called with input that would change something. */
const OWNER_ONLY_ACTIONS: Record<string, () => Promise<unknown>> = {
  "people.saveOwnerNameAction": () => people.saveOwnerNameAction({ ok: false }, form({ ownerName: "Mallory" })),
  "people.createInviteAction": () => people.createInviteAction({ ok: false }, form({ displayName: "Eve" })),
  "people.reissueInviteAction": () => people.reissueInviteAction({ ok: false }, form({ inviteId: String(inviteId) })),
  "people.revokeInviteAction": () => people.revokeInviteAction({ ok: false }, form({ inviteId: String(inviteId) })),
  "people.removeMemberAction": () => people.removeMemberAction({ ok: false }, form({ memberId: String(memberId) })),
  "labelPhoto.updateLabelPhotoSettingsAction": () =>
    labelPhoto.updateLabelPhotoSettingsAction({ ok: false }, form({ enabled: "on", capDollars: "20" })),
  // Phase 5: the Bambu account connection (none of these reach Bambu: the gate comes first).
  "printerSettings.sendBambuCodeAction": () => printerSettings.sendBambuCodeAction({ email: "robin@example.com" }),
  "printerSettings.connectBambuAction": () => printerSettings.connectBambuAction({ email: "robin@example.com", code: "123456" }),
  "printerSettings.disconnectBambuAction": () => printerSettings.disconnectBambuAction(),
  "printerSettings.refreshBambuPrintersAction": () => printerSettings.refreshBambuPrintersAction(),
  "printerSettings.setStatusRequestsAction": () => printerSettings.setStatusRequestsAction({ enabled: true }),
  // Roku TV pairing (Settings › People › TVs).
  "tvActions.lookupTvCodeAction": () => tvActions.lookupTvCodeAction({ ok: false }, form({ code: pairCode })),
  "tvActions.approveTvAction": () => tvActions.approveTvAction({ ok: false }, form({ code: pairCode, name: "Mallory TV" })),
  "tvActions.declineTvAction": () => tvActions.declineTvAction({ ok: false }, form({ code: pairCode })),
  "tvActions.renameTvAction": () => tvActions.renameTvAction({ ok: false }, form({ tvId: String(tvId), name: "Mallory TV" })),
  "tvActions.revokeTvAction": () => tvActions.revokeTvAction({ ok: false }, form({ tvId: String(tvId) })),
  "tvActions.cancelPendingTvCodesAction": () => tvActions.cancelPendingTvCodesAction(),
  // Home Assistant tokens (Settings › Home Assistant).
  "haActions.createHaTokenAction": () => haActions.createHaTokenAction({ ok: false }, form({ name: "Mallory HA" })),
  "haActions.renameHaTokenAction": () => haActions.renameHaTokenAction({ ok: false }, form({ tokenId: String(haTokenId), name: "Mallory HA" })),
  "haActions.revokeHaTokenAction": () => haActions.revokeHaTokenAction({ ok: false }, form({ tokenId: String(haTokenId) })),
  // Phase 6: Discord webhook and the alert channel switches (Settings › Alerts).
  "alertSettings.saveDiscordWebhookAction": () => alertSettings.saveDiscordWebhookAction({ ok: false }, form({ webhookUrl: WEBHOOK })),
  "alertSettings.removeDiscordWebhookAction": () => alertSettings.removeDiscordWebhookAction(),
  "alertSettings.testDiscordWebhookAction": () => alertSettings.testDiscordWebhookAction(),
  "alertSettings.setAlertRoutesAction": () =>
    alertSettings.setAlertRoutesAction({ routes: { push: { stock: false, sync: false, spend: false, drying: false, print_done: false, print_failed: false, print_runout: false, weekly: false, sale: false }, discord: { stock: false, sync: false, spend: false, drying: false, print_done: false, print_failed: false, print_runout: false, weekly: false, sale: false } } }),
  // Weekly summary: day and hour, and the test send (Settings › Alerts).
  "alertSettings.saveWeeklyScheduleAction": () => alertSettings.saveWeeklyScheduleAction({ day: 3, hour: 9 }),
  "alertSettings.sendTestWeeklySummaryAction": () => alertSettings.sendTestWeeklySummaryAction(),
  // Drying log: the "open too long" thresholds (Settings › Drying).
  "dryingSettings.saveDryingSettingsAction": () => dryingSettings.saveDryingSettingsAction({ ok: false }, form({ defaultDays: "5" })),
  // Try-it sample data (Home empty state, Settings › Sample data).
  "sampleData.loadSampleDataAction": () => sampleData.loadSampleDataAction(),
  "sampleData.removeSampleDataAction": () => sampleData.removeSampleDataAction(),
};

beforeEach(() => {
  t = openTestDb();
  state.db = t.db;
  createOwner(t.db, { passwordHash: "$argon2id$owner" });
  const { token } = createInvite(t.db, { displayName: "Alex" });
  const joined = joinHousehold(t.db, { token, loginName: "alex", passwordHash: "$argon2id$m", passkey: null });
  if (!joined.ok) throw new Error("join failed");
  memberId = joined.member.id;
  inviteId = createInvite(t.db, { displayName: "Sam" }).invite.id;
  // A paired TV (row only) and a TV waiting with a code, for the TV actions.
  tvId = t.db.insert(tvDevices).values({ name: "Bedroom TV", pairedAt: Date.now() }).returning().get().id;
  const started = startPairing(t.db, { deviceName: "Living room Roku" }, { ip: "203.0.113.9" });
  if (!started.ok) throw new Error("pair/start failed");
  pairCode = started.pairCode;
  haTokenId = createHaToken(t.db, "Home Assistant").summary.id;
});
afterEach(() => t.close());

describe("owner-only Server Actions", () => {
  for (const [name, run] of Object.entries(OWNER_ONLY_ACTIONS)) {
    it(`${name} refuses a household member and changes nothing`, async () => {
      signInAs("member");
      const snapshot = () => ({
        members: t.db.select().from(householdMembers).all(),
        invites: t.db.select().from(householdInvites).all(),
        settings: t.db.select().from(appSettings).all(),
        printerSync: t.db.select().from(printerSyncSettings).all(),
        printerAccount: t.db.select().from(printerSyncAccount).all(),
        printerLog: t.db.select().from(printerSyncLog).all(),
        tvDevices: t.db.select().from(tvDevices).all(),
        tvPairings: t.db.select().from(tvPairings).all(),
        haTokens: t.db.select().from(haTokens).all(),
        alertConfig: t.db.select().from(alertConfig).all(),
      });
      const before = snapshot();
      expect(await redirectOf(run)).toBe(OWNER_ONLY_REDIRECT);
      expect(snapshot()).toEqual(before);
    });

    it(`${name} sends a signed-out caller to /login`, async () => {
      state.cookies = new Map();
      expect(await redirectOf(run)).toBe("/login");
    });
  }

  it("the owner gets through", async () => {
    signInAs("owner");
    expect(await people.saveOwnerNameAction({ ok: false }, form({ ownerName: "Robin" }))).toMatchObject({ ok: true });
    const invite = await people.createInviteAction({ ok: false }, form({ displayName: "Eve" }));
    expect(invite).toMatchObject({ ok: true, url: expect.stringMatching(/\/join\/[A-Za-z0-9_-]{43}$/) });
    expect(await people.revokeInviteAction({ ok: false }, form({ inviteId: String(inviteId) }))).toMatchObject({ ok: true });
    expect(await people.removeMemberAction({ ok: false }, form({ memberId: String(memberId) }))).toMatchObject({ ok: true });
    expect(t.db.select().from(householdMembers).get()?.removedAt).not.toBeNull();
  });

  it("the owner can flip the status request switch", async () => {
    signInAs("owner");
    expect(await printerSettings.setStatusRequestsAction({ enabled: true })).toMatchObject({ ok: true });
    expect(getSyncSettings(t.db).statusRequestsEnabled).toBe(true);
  });

  it("members may still ask a printer for a full status (allowlisted, rate-limited, owner's switch)", async () => {
    signInAs("member");
    // No worker runs in tests, so the requester answers "not connected"; the point is no owner gate.
    const r = await printerSettings.refreshFromPrinterAction({ serial: "01P00A000000001" });
    expect(r).toMatchObject({ ok: false, message: expect.any(String) });
  });

  it("the owner can look up, approve, rename and revoke a TV", async () => {
    signInAs("owner");
    const found = await tvActions.lookupTvCodeAction({ ok: false }, form({ code: pairCode.toLowerCase() }));
    expect(found).toMatchObject({ ok: true, pairing: { deviceName: "Living room Roku", pairCode } });
    expect(await tvActions.approveTvAction({ ok: false }, form({ code: pairCode, name: "Living room" }))).toMatchObject({ ok: true });
    const approved = t.db.select().from(tvDevices).all().find((d) => d.name === "Living room")!;
    expect(approved).toMatchObject({ tokenHash: null, revokedAt: null, approvedByMemberId: null });
    expect(await tvActions.renameTvAction({ ok: false }, form({ tvId: String(approved.id), name: "Den" }))).toMatchObject({ ok: true });
    expect(await tvActions.revokeTvAction({ ok: false }, form({ tvId: String(approved.id) }))).toMatchObject({ ok: true });
    expect(t.db.select().from(tvDevices).all().find((d) => d.id === approved.id)).toMatchObject({ name: "Den", revokedReason: "owner" });
  });

  it("the owner can make, rename and revoke a Home Assistant token; the token is shown once", async () => {
    signInAs("owner");
    const made = await haActions.createHaTokenAction({ ok: false }, form({ name: "Kitchen HA" }));
    expect(made).toMatchObject({ ok: true, name: "Kitchen HA", token: expect.stringMatching(/^spha_[A-Za-z0-9_-]{43}$/) });
    const row = t.db.select().from(haTokens).all().find((r) => r.name === "Kitchen HA")!;
    expect(row.tokenHash).not.toContain(made.token!);
    expect(JSON.stringify(t.db.select().from(haTokens).all())).not.toContain(made.token!);
    expect(authenticateHaToken(t.db, made.token)).not.toBeNull();
    expect(await haActions.renameHaTokenAction({ ok: false }, form({ tokenId: String(row.id), name: "Living room HA" }))).toMatchObject({ ok: true });
    expect(await haActions.revokeHaTokenAction({ ok: false }, form({ tokenId: String(row.id) }))).toMatchObject({ ok: true });
    expect(t.db.select().from(haTokens).all().find((r) => r.id === row.id)).toMatchObject({ name: "Living room HA", revokedAt: expect.any(Number) });
    expect(authenticateHaToken(t.db, made.token)).toBeNull();
    expect(await haActions.revokeHaTokenAction({ ok: false }, form({ tokenId: String(row.id) }))).toMatchObject({ ok: false });
  });

  it("the owner can cancel every waiting TV code at once", async () => {
    signInAs("owner");
    expect(await tvActions.cancelPendingTvCodesAction()).toMatchObject({ ok: true, message: expect.stringMatching(/^Cancelled 1 waiting code/) });
    expect(t.db.select().from(tvPairings).all().map((p) => p.status)).toEqual(["declined"]);
    expect(await tvActions.cancelPendingTvCodesAction()).toMatchObject({ ok: true, message: "No codes were waiting." });
  });

  it("the owner saves the Discord webhook (masked afterwards) and the channel switches", async () => {
    signInAs("owner");
    expect(await alertSettings.saveDiscordWebhookAction({ ok: false }, form({ webhookUrl: "https://evil.example/hook" }))).toMatchObject({ ok: false });
    const saved = await alertSettings.saveDiscordWebhookAction({ ok: false }, form({ webhookUrl: WEBHOOK }));
    expect(saved).toMatchObject({ ok: true });
    expect(JSON.stringify(saved)).not.toContain("abcdefghij");
    expect(t.db.select().from(alertConfig).get()?.discordUrl).toBe(WEBHOOK);
    const routes = {
      push: { stock: true, sync: false, spend: true, drying: false, print_done: false, print_failed: true, print_runout: true, weekly: true, sale: true },
      discord: { stock: false, sync: true, spend: false, drying: true, print_done: true, print_failed: false, print_runout: false, weekly: false, sale: false },
    };
    expect(await alertSettings.setAlertRoutesAction({ routes })).toMatchObject({ ok: true });
    expect(t.db.select().from(appSettings).all().find((r) => r.key === "alert_routes")?.value).toEqual(routes);
    expect(await alertSettings.saveWeeklyScheduleAction({ day: 6, hour: 9 })).toMatchObject({ ok: true, message: "The weekly summary goes out Saturdays at 9 am." });
    expect(t.db.select().from(appSettings).all().find((r) => r.key === "weekly_summary")?.value).toEqual({ day: 6, hour: 9 });
    expect(await alertSettings.saveWeeklyScheduleAction({ day: 7, hour: 9 })).toMatchObject({ ok: false });
    // The test summary: no push keys in vitest, so it answers with the text only (and once a minute).
    expect(await alertSettings.sendTestWeeklySummaryAction()).toMatchObject({ ok: true, preview: { title: "Your week in SPOOLROOM" } });
    expect(await alertSettings.sendTestWeeklySummaryAction()).toMatchObject({ ok: false });
    expect(await alertSettings.removeDiscordWebhookAction()).toMatchObject({ ok: true });
    expect(t.db.select().from(alertConfig).get()?.discordUrl).toBeNull();
  });

  it("members use the whole shopping list and manage only their own push devices", async () => {
    signInAs("member");
    expect(await shopping.addShoppingItemAction({ ok: false }, form({ title: "Glue sticks", quantity: "2" }))).toMatchObject({ ok: true });
    const item = t.db.select().from(shoppingItems).get()!;
    expect(item).toMatchObject({ title: "Glue sticks", quantity: 2, createdByMemberId: memberId });
    expect(await shopping.setShoppingCheckedAction({ id: item.id, checked: true })).toMatchObject({ ok: true });
    expect(t.db.select().from(shoppingItems).get()).toMatchObject({ checkedByMemberId: memberId });
    expect(await shopping.setShoppingQuantityAction({ id: item.id, quantity: 4 })).toMatchObject({ ok: true });
    expect(await shopping.clearCheckedShoppingAction()).toMatchObject({ ok: true });
    expect(t.db.select().from(shoppingItems).get()).toMatchObject({ quantity: 4, doneReason: "cleared" });
    expect(await shopping.markAlertsReadAction()).toEqual({ ok: true, changed: 0 });
    // Someone else's device can't be removed by a member.
    const owners = t.db.insert(pushSubscriptions).values({ memberId: null, endpoint: "https://fcm.googleapis.com/fcm/send/owner", p256dh: "k", auth: "a" }).returning().get();
    expect(await alertSettings.removePushDeviceAction({ id: owners.id })).toMatchObject({ ok: true, message: "That device was already removed." });
    expect(t.db.select().from(pushSubscriptions).all()).toHaveLength(1);
    // Print-done pushes: each person turns them off for themselves only.
    expect(await alertSettings.setMyPrintPushAction({ on: false })).toMatchObject({ ok: true });
    expect(await alertSettings.setMyPrintPushAction({ on: "no" })).toMatchObject({ ok: false });
    expect(t.db.select().from(appSettings).all().find((r) => r.key === "print_push_off")?.value).toEqual({ owner: false, members: [memberId] });
    // The weekly summary: the same, per person.
    expect(await alertSettings.setMyWeeklyPushAction({ on: false })).toMatchObject({ ok: true });
    expect(await alertSettings.setMyWeeklyPushAction({ on: 1 })).toMatchObject({ ok: false });
    expect(t.db.select().from(appSettings).all().find((r) => r.key === "weekly_push_off")?.value).toEqual({ owner: false, members: [memberId] });
  });

  it("the owner saves the drying thresholds", async () => {
    signInAs("owner");
    const fd = form({ defaultDays: "45" });
    fd.append("typeName", "PETG HF");
    fd.append("typeDays", "10");
    fd.append("typeName", "");
    fd.append("typeDays", "");
    expect(await dryingSettings.saveDryingSettingsAction({ ok: false }, fd)).toMatchObject({ ok: true });
    expect(t.db.select().from(appSettings).all().find((r) => r.key === "drying_open_days")?.value).toEqual({ defaultDays: 45, byType: { "PETG HF": 10 } });
    expect(await dryingSettings.saveDryingSettingsAction({ ok: false }, form({ defaultDays: "0" }))).toMatchObject({ ok: false, fieldErrors: { defaultDays: expect.any(String) } });
  });

  it("the owner can load and remove sample data", async () => {
    signInAs("owner");
    expect(await sampleData.loadSampleDataAction()).toMatchObject({ ok: true, message: "Sample data loaded." });
    expect(await sampleData.loadSampleDataAction()).toMatchObject({ ok: true, message: "Sample data is already loaded." });
    expect(await sampleData.removeSampleDataAction()).toMatchObject({ ok: true, message: "Sample data removed." });
    expect(await sampleData.removeSampleDataAction()).toMatchObject({ ok: true });
  });

  it("members still read the label-photo status", async () => {
    signInAs("member");
    await expect(labelPhoto.labelPhotoStatusAction()).resolves.toMatchObject({ enabled: expect.any(Boolean) });
  });
});

describe("alert read state per person (badge route and mark-read action)", () => {
  it("the badge counts for the signed-in person; one person reading leaves the other's count alone", async () => {
    const badge = (await import("@/app/api/alerts/badge/route")).GET;
    const count = async () => ((await (await badge()).json()) as { alerts: number }).alerts;
    const now = Date.now();
    t.db
      .insert(alerts)
      .values([
        { kind: "low_stock", subjectKey: "product:1", severity: "warning", title: "Low stock: one", openedAt: now },
        { kind: "low_stock", subjectKey: "product:2", severity: "warning", title: "Low stock: two", openedAt: now },
      ])
      .run();

    state.cookies = new Map();
    expect((await badge()).status).toBe(401);

    signInAs("member");
    expect(await count()).toBe(2);
    expect(await shopping.markAlertsReadAction()).toEqual({ ok: true, changed: 2 });
    expect(await count()).toBe(0);

    signInAs("owner");
    expect(await count()).toBe(2);
    expect(await shopping.markAlertsReadAction()).toEqual({ ok: true, changed: 2 });
    expect(await count()).toBe(0);
    expect(t.db.select().from(alertReads).all().map((r) => r.memberId).sort()).toEqual([memberId, memberId, null, null].sort());
  });
});

describe("owner-only routes", () => {
  it("backup download: 403 for a member, 401 signed out, 200 for the owner", async () => {
    signInAs("member");
    const member = await backupRoute.GET();
    expect(member.status).toBe(403);
    expect(await member.json()).toEqual({ error: "Only the owner can do that." });
    state.cookies = new Map();
    expect((await backupRoute.GET()).status).toBe(401);
    signInAs("owner");
    expect((await backupRoute.GET()).status).toBe(200);
  });

  it("restore: 403 for a member before the upload is read", async () => {
    signInAs("member");
    const req = new NextRequest("http://localhost:3000/api/backup/restore", {
      method: "POST",
      headers: { origin: "http://localhost:3000", "content-type": "application/json" },
      body: "{}",
    });
    expect((await restoreRoute.POST(req)).status).toBe(403);
  });
});

// ---------------------------------------------------------------------------------- static scan

const SRC = path.resolve(import.meta.dirname, "../../..");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return name === "__tests__" || name === "node_modules" ? [] : walk(full);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [full] : [];
  });
}

/** Exported async functions of a file with their bodies (up to the next export). */
function exportedFunctions(source: string): { name: string; body: string }[] {
  const parts = source.split(/^export async function /m).slice(1);
  return parts.map((part) => ({ name: part.slice(0, part.search(/[(<]/)), body: part }));
}

const files = walk(SRC);
const actionFiles = files.filter((f) => /^\s*["']use server["'];?/m.test(readFileSync(f, "utf8").split("\n").slice(0, 3).join("\n")));
const routeFiles = files.filter((f) => /[\\/]app[\\/]api[\\/].*[\\/]route\.ts$/.test(f));
const rel = (f: string) => path.relative(SRC, f).replaceAll("\\", "/");

/** The complete list of owner-only entry points. Add to it (and to the tests above) deliberately. */
const EXPECTED_OWNER_ONLY = [
  "app/(app)/sample-data/actions.ts#loadSampleDataAction",
  "app/(app)/sample-data/actions.ts#removeSampleDataAction",
  "app/(app)/settings/alerts/actions.ts#removeDiscordWebhookAction",
  "app/(app)/settings/alerts/actions.ts#saveDiscordWebhookAction",
  "app/(app)/settings/alerts/actions.ts#saveWeeklyScheduleAction",
  "app/(app)/settings/alerts/actions.ts#sendTestWeeklySummaryAction",
  "app/(app)/settings/alerts/actions.ts#setAlertRoutesAction",
  "app/(app)/settings/alerts/actions.ts#testDiscordWebhookAction",
  "app/(app)/settings/drying-actions.ts#saveDryingSettingsAction",
  "app/(app)/settings/home-assistant/actions.ts#createHaTokenAction",
  "app/(app)/settings/home-assistant/actions.ts#renameHaTokenAction",
  "app/(app)/settings/home-assistant/actions.ts#revokeHaTokenAction",
  "app/(app)/settings/people/actions.ts#createInviteAction",
  "app/(app)/settings/people/actions.ts#reissueInviteAction",
  "app/(app)/settings/people/actions.ts#removeMemberAction",
  "app/(app)/settings/people/actions.ts#revokeInviteAction",
  "app/(app)/settings/people/actions.ts#saveOwnerNameAction",
  "app/(app)/settings/people/tv-actions.ts#approveTvAction",
  "app/(app)/settings/people/tv-actions.ts#cancelPendingTvCodesAction",
  "app/(app)/settings/people/tv-actions.ts#declineTvAction",
  "app/(app)/settings/people/tv-actions.ts#lookupTvCodeAction",
  "app/(app)/settings/people/tv-actions.ts#renameTvAction",
  "app/(app)/settings/people/tv-actions.ts#revokeTvAction",
  "app/(app)/settings/printers/actions.ts#connectBambuAction",
  "app/(app)/settings/printers/actions.ts#disconnectBambuAction",
  "app/(app)/settings/printers/actions.ts#refreshBambuPrintersAction",
  "app/(app)/settings/printers/actions.ts#sendBambuCodeAction",
  "app/(app)/settings/printers/actions.ts#setStatusRequestsAction",
  "app/api/backup/restore/route.ts#POST",
  "app/api/backup/route.ts#GET",
  "lib/label-photo/actions.ts#updateLabelPhotoSettingsAction",
  "lib/translate/actions.ts#setTranslateEnabledAction",
];

/** Entry points that are deliberately reachable without a session (they authenticate people). */
const PUBLIC_ENTRY_POINTS = new Set([
  "app/login/actions.ts#passwordLogin",
  "app/setup/actions.ts#completeSetup",
  // Owner recovery: the one-time link made on the server is the credential (src/lib/auth/recovery.ts).
  "app/recover/actions.ts#completeRecovery",
  "app/api/auth/join/complete/route.ts#POST",
  "app/api/auth/join/options/route.ts#POST",
  "app/api/auth/logout/route.ts#POST",
  "app/api/auth/passkey/authenticate/options/route.ts#POST",
  "app/api/auth/passkey/authenticate/verify/route.ts#POST",
  "app/api/health/route.ts#GET",
  // Roku TV API: the TV's own bearer token / poll token, never a session (docs/tv-api.md).
  "app/api/tv/dashboard/route.ts#GET",
  "app/api/tv/hello/route.ts#GET",
  "app/api/tv/pair/poll/route.ts#POST",
  "app/api/tv/pair/start/route.ts#POST",
  "app/api/tv/pictures/[key]/route.ts#GET",
  "app/api/tv/unpair/route.ts#POST",
  // Home Assistant feed: its own read-only bearer token, never a session (docs/home-assistant.md).
  "app/api/ha/v1/state/route.ts#GET",
]);

describe("static scan of Server Actions and routes", () => {
  const entries = [...actionFiles, ...routeFiles].flatMap((f) =>
    exportedFunctions(readFileSync(f, "utf8")).map((fn) => ({ id: `${rel(f)}#${fn.name}`, body: fn.body })),
  );

  it("finds the action and route files", () => {
    expect(actionFiles.length).toBeGreaterThanOrEqual(17);
    expect(routeFiles.length).toBeGreaterThanOrEqual(17);
  });

  it("exactly the expected entry points are owner-only", () => {
    const ownerOnly = entries.filter((e) => /\brequire(Api)?Owner\(\)/.test(e.body)).map((e) => e.id).sort();
    expect(ownerOnly).toEqual(EXPECTED_OWNER_ONLY);
  });

  it("every other entry point checks for a session, unless it is a sign-in endpoint", () => {
    const unchecked = entries
      .filter((e) => !PUBLIC_ENTRY_POINTS.has(e.id))
      .filter((e) => !/\brequire(Api)?(Session|Owner)\(\)|\bgetSession\(\)/.test(e.body))
      .map((e) => e.id);
    expect(unchecked).toEqual([]);
  });

  it("the public entry points still exist (the allow-list isn't stale)", () => {
    const ids = new Set(entries.map((e) => e.id));
    for (const id of PUBLIC_ENTRY_POINTS) expect(ids.has(id), id).toBe(true);
  });
});
