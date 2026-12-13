// Drying log: sessions (start, finish, cancel, quick "Mark dried"), the "open too long" rule, the
// settings, the offline ops (idempotency, original times, attribution) and the backup round trip.
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dryingSessions, dryingSessionSpools } from "@/db/schema/drying";
import { DEFAULT_APP_SETTINGS, spools } from "@/db/schema/inventory";
import { exportBackup, parseBackup, restoreBackup, wipeInventory } from "@/lib/inventory/backup";
import { createLocation } from "@/lib/inventory/locations";
import { createProduct } from "@/lib/inventory/products";
import { getDryingOpenDays, setDryingOpenDays } from "@/lib/inventory/settings";
import { changeSpoolStatus, createSpools, listSpools, markDried } from "@/lib/inventory/spools";
import { parseOfflineOp, subjectsOf } from "@/lib/offline/ops";
import { applyOfflineWrite } from "@/lib/offline/server";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { bambuJadeWhite } from "../../inventory/__tests__/fixtures";
import {
  DAY_MS,
  dryingProgressText,
  formatDuration,
  openClockStart,
  openTooLong,
  openTooLongText,
  parsePlannedHours,
  parseTemperatureC,
  thresholdDays,
} from "../logic";
import {
  cancelDrying,
  finishDrying,
  listDryingHistory,
  listRunningSessions,
  needsDrying,
  recentDryingMethods,
  runningBySpool,
  runningSessionForSpool,
  startDrying,
} from "../service";

vi.mock("@/lib/alerts/hooks", () => ({ afterStockChange: vi.fn() }));

const NOW = Date.UTC(2026, 11, 12, 15, 0);
const H = 60 * 60_000;

let t: TestDb;
let a: number;
let b: number;
let sealed: number;
let ordered: number;
beforeEach(() => {
  t = openTestDb();
  const product = bambuJadeWhite(t.db);
  const created = new Date(NOW - 100 * DAY_MS);
  [{ id: a }, { id: b }] = createSpools(t.db, { productId: product.id, status: "open", quantity: 2, openedAt: new Date(NOW - 60 * DAY_MS) }, created);
  [{ id: sealed }] = createSpools(t.db, { productId: product.id }, created);
  [{ id: ordered }] = createSpools(t.db, { productId: product.id, status: "ordered" }, created);
});
afterEach(() => t.close());

const spool = (id: number) => t.db.select().from(spools).where(eq(spools.id, id)).get()!;

describe("logic", () => {
  it("formats durations and progress", () => {
    expect(formatDuration(130 * 60_000)).toBe("2 h 10 m");
    expect(formatDuration(45 * 60_000)).toBe("45 m");
    expect(formatDuration(8 * H)).toBe("8 h");
    expect(formatDuration(50 * H)).toBe("2 d 2 h");
    expect(formatDuration(-5)).toBe("0 m");
    expect(dryingProgressText({ startedAt: NOW - 130 * 60_000, plannedMinutes: 480 }, NOW)).toBe("Drying · 2 h 10 m of 8 h");
    expect(dryingProgressText({ startedAt: NOW - 45 * 60_000, plannedMinutes: null }, NOW)).toBe("Drying · 45 m");
    expect(dryingProgressText({ startedAt: NOW - 8 * H - 5 * 60_000, plannedMinutes: 480 }, NOW)).toBe("Drying · 8 h 5 m of 8 h · time's up");
  });

  it("parses planned hours and temperatures from form text", () => {
    expect(parsePlannedHours("8")).toEqual({ ok: true, value: 480 });
    expect(parsePlannedHours("4,5 h")).toEqual({ ok: true, value: 270 });
    expect(parsePlannedHours("")).toEqual({ ok: true, value: null });
    expect(parsePlannedHours("200").ok).toBe(false);
    expect(parsePlannedHours("abc").ok).toBe(false);
    expect(parseTemperatureC("65 °C")).toEqual({ ok: true, value: 65 });
    expect(parseTemperatureC("")).toEqual({ ok: true, value: null });
    expect(parseTemperatureC("300").ok).toBe(false);
    expect(parseTemperatureC("55.5").ok).toBe(false);
  });

  it("starts the clock at the later of opened and dried, else when it was added", () => {
    expect(openClockStart({ openedAt: 10, driedAt: 20, createdAt: 1 })).toEqual({ at: 20, from: "dried" });
    expect(openClockStart({ openedAt: 30, driedAt: 20, createdAt: 1 })).toEqual({ at: 30, from: "opened" });
    expect(openClockStart({ openedAt: null, driedAt: null, createdAt: 5 })).toEqual({ at: 5, from: "added" });
    expect(openClockStart({ openedAt: null, driedAt: new Date(7), createdAt: 5 })).toEqual({ at: 7, from: "dried" });
  });

  it("flags open and loaded spools past their type's threshold only", () => {
    const settings = { defaultDays: 30, byType: { "petg hf": 10 } };
    const base = { status: "open" as const, openedAt: NOW - 45 * DAY_MS, driedAt: null, createdAt: NOW - 90 * DAY_MS, locationType: null, material: "PLA", line: "PLA Basic" };
    expect(openTooLong(base, settings, NOW)).toMatchObject({ days: 45, thresholdDays: 30, from: "opened", type: "PLA" });
    expect(openTooLongText({ days: 45, from: "opened" })).toBe("Open 45 days, not dried");
    expect(openTooLongText({ days: 1, from: "dried" })).toBe("Dried 1 day ago");
    expect(openTooLong({ ...base, status: "loaded" }, settings, NOW)).not.toBeNull();
    for (const status of ["sealed", "ordered", "empty", "archived"] as const) expect(openTooLong({ ...base, status }, settings, NOW)).toBeNull();
    expect(openTooLong({ ...base, openedAt: NOW - 29 * DAY_MS }, settings, NOW)).toBeNull();
    expect(openTooLong({ ...base, openedAt: NOW - 30 * DAY_MS }, settings, NOW)).toMatchObject({ days: 30 });
    // A recent drying restarts the clock; a dry box and a running session exempt it.
    expect(openTooLong({ ...base, driedAt: NOW - 3 * DAY_MS }, settings, NOW)).toBeNull();
    expect(openTooLong({ ...base, locationType: "dry_box" }, settings, NOW)).toBeNull();
    expect(openTooLong(base, settings, NOW, true)).toBeNull();
    // Per type, matched without case: PETG HF flags at 10 days, plain PETG uses the default.
    const petgHf = { ...base, material: "PETG", line: "PETG HF", openedAt: NOW - 12 * DAY_MS };
    expect(thresholdDays(settings, "PETG HF")).toBe(10);
    expect(openTooLong(petgHf, settings, NOW)).toMatchObject({ days: 12, thresholdDays: 10 });
    expect(openTooLong({ ...petgHf, line: null }, settings, NOW)).toBeNull();
  });
});

describe("sessions", () => {
  it("starts a session for two spools, shows it running, and finishing marks both dried", () => {
    const { session, codes } = startDrying(t.db, { spoolIds: [a, b], temperatureC: "65", plannedHours: "8", method: " Sunlu S4 ", note: "" }, 7, NOW - 3 * H);
    expect(codes).toEqual(["S-0001", "S-0002"]);
    expect(session).toMatchObject({ startedAt: NOW - 3 * H, endedAt: null, temperatureC: 65, plannedMinutes: 480, method: "Sunlu S4", note: null, startedByMemberId: 7, quick: false });
    expect([...runningBySpool(t.db).keys()].sort()).toEqual([a, b]);
    expect(listRunningSessions(t.db)).toEqual([expect.objectContaining({ key: session.key, spools: [expect.objectContaining({ code: "S-0001", colorName: "Jade White", storeHex: "#FFFFFF" }), expect.objectContaining({ code: "S-0002" })] })]);
    expect(runningSessionForSpool(t.db, b)?.key).toBe(session.key);
    expect(runningSessionForSpool(t.db, sealed)).toBeNull();

    const done = finishDrying(t.db, session.key, null, NOW);
    expect(done.session).toMatchObject({ endedAt: NOW, endedByMemberId: null });
    expect(spool(a).driedAt).toEqual(new Date(NOW));
    expect(spool(b).driedAt).toEqual(new Date(NOW));
    expect(listRunningSessions(t.db)).toEqual([]);
    expect(listDryingHistory(t.db, { spoolId: a })).toEqual([expect.objectContaining({ key: session.key, endedAt: NOW })]);
    expect(recentDryingMethods(t.db)).toEqual(["Sunlu S4"]);
  });

  it("refuses ordered spools, spools already drying, a finished session and bad numbers", () => {
    expect(() => startDrying(t.db, { spoolIds: [ordered] }, null, NOW)).toThrow(/S-0004 is ordered/);
    expect(() => startDrying(t.db, { spoolIds: [] }, null, NOW)).toThrow(/at least one/);
    expect(() => startDrying(t.db, { spoolIds: [a], temperatureC: "400" }, null, NOW)).toThrow(/between 20 and 150/);
    expect(() => startDrying(t.db, { spoolIds: [9999] }, null, NOW)).toThrow(/no longer exists/);
    const { session } = startDrying(t.db, { spoolIds: [a, sealed] }, null, NOW - H);
    expect(() => startDrying(t.db, { spoolIds: [b, a] }, null, NOW)).toThrow(/S-0001 is already drying/);
    finishDrying(t.db, session.key, null, NOW);
    expect(() => finishDrying(t.db, session.key, null, NOW)).toThrow(/already finished/);
    expect(() => cancelDrying(t.db, session.key)).toThrow(/already finished/);
    // A sealed spool may dry (a damp new spool); it stays sealed.
    expect(spool(sealed)).toMatchObject({ status: "sealed", driedAt: new Date(NOW) });
  });

  it("never moves a newer dried date back, and never ends before the start", () => {
    const { session } = startDrying(t.db, { spoolIds: [a, b] }, null, NOW - 5 * H);
    markDried(t.db, b, new Date(NOW - H));
    finishDrying(t.db, session.key, null, NOW - 2 * H);
    expect(spool(a).driedAt).toEqual(new Date(NOW - 2 * H));
    expect(spool(b).driedAt).toEqual(new Date(NOW - H));
    const late = startDrying(t.db, { spoolIds: [a] }, null, NOW);
    expect(finishDrying(t.db, late.session.key, null, NOW - 10 * H).session.endedAt).toBe(NOW);
  });

  it("cancel removes a running session without touching dried dates", () => {
    const { session } = startDrying(t.db, { spoolIds: [a] }, null, NOW - H);
    expect(cancelDrying(t.db, session.key)).toEqual({ codes: ["S-0001"] });
    expect(t.db.select().from(dryingSessions).all()).toEqual([]);
    expect(t.db.select().from(dryingSessionSpools).all()).toEqual([]);
    expect(spool(a).driedAt).toBeNull();
  });

  it("Mark dried records an instant session by the person who tapped it", () => {
    markDried(t.db, a, new Date(NOW), 3);
    const [quick] = listDryingHistory(t.db, { spoolId: a });
    expect(quick).toMatchObject({ quick: true, startedAt: NOW, endedAt: NOW, startedByMemberId: 3, spools: [expect.objectContaining({ id: a })] });
    expect(spool(a).driedAt).toEqual(new Date(NOW));
  });
});

describe("needs drying and settings", () => {
  it("lists open spools past the threshold, oldest first, minus drying, dry box and sealed", () => {
    const box = createLocation(t.db, { name: "Dry box", type: "dry_box" });
    const product = createProduct(t.db, { brandName: "Polymaker", material: "PETG", line: "PETG HF", colorName: "Teal", netWeightG: 1000 });
    const [{ id: petg }] = createSpools(t.db, { productId: product.id, status: "open", openedAt: new Date(NOW - 12 * DAY_MS) }, new Date(NOW - 20 * DAY_MS));
    const [{ id: boxed }] = createSpools(t.db, { productId: product.id, status: "open", openedAt: new Date(NOW - 90 * DAY_MS), locationId: box.id }, new Date(NOW - 90 * DAY_MS));
    expect(needsDrying(t.db, NOW).map((n) => n.spool.id)).toEqual([a, b]);
    expect(needsDrying(t.db, NOW)[0]!.flag).toMatchObject({ days: 60, from: "opened" });
    setDryingOpenDays(t.db, { defaultDays: 30, byType: { "PETG HF": 10 } });
    expect(needsDrying(t.db, NOW).map((n) => n.spool.id)).toEqual([a, b, petg]);
    startDrying(t.db, { spoolIds: [a] }, null, NOW - H);
    expect(needsDrying(t.db, NOW).map((n) => n.spool.id)).toEqual([b, petg]);
    changeSpoolStatus(t.db, b, "empty", new Date(NOW));
    expect(needsDrying(t.db, NOW).map((n) => n.spool.id)).toEqual([petg]);
    expect(boxed).toBeGreaterThan(0);
    // listSpools items feed the same rule (Inventory cards).
    expect(listSpools(t.db).some((s) => s.id === boxed && s.locationType === "dry_box")).toBe(true);
  });

  it("settings default to SPOOLROOM's 30 days, validate, and merge duplicate type names", () => {
    expect(getDryingOpenDays(t.db)).toEqual(DEFAULT_APP_SETTINGS.drying_open_days);
    expect(DEFAULT_APP_SETTINGS.drying_open_days).toEqual({ defaultDays: 30, byType: {} });
    expect(setDryingOpenDays(t.db, { defaultDays: 45, byType: { " pla ": 20, PLA: 25, "PETG  HF": 7 } })).toEqual({ defaultDays: 45, byType: { PLA: 25, "PETG HF": 7 } });
    expect(() => setDryingOpenDays(t.db, { defaultDays: 0, byType: {} })).toThrow(/whole days from 1 to 365/);
    expect(() => setDryingOpenDays(t.db, { defaultDays: 30, byType: { PLA: 400 } })).toThrow();
  });
});

describe("offline ops", () => {
  const OWNER = { kind: "owner" } as const;
  const ALEX = { kind: "member", memberId: 7, displayName: "Alex" } as const;
  const apply = (e: unknown, actor: typeof OWNER | typeof ALEX = OWNER, now = NOW) => applyOfflineWrite(t.db, e, { actor, now });

  it("start and finish queue offline: original times, attribution, applied once", () => {
    const sessionKey = randomUUID();
    const start = { key: randomUUID(), op: "drying.start", payload: { sessionKey, spoolIds: [a, b], temperatureC: "70", plannedHours: "6", method: "AMS 2 Pro", note: "" }, actor: { kind: "member", memberId: 7 }, at: NOW - 6 * H };
    expect(apply(start, ALEX)).toMatchObject({ status: "applied", message: "Drying S-0001 and S-0002", data: { sessionKey } });
    expect(apply(start, ALEX)).toMatchObject({ status: "applied", duplicate: true });
    expect(t.db.select().from(dryingSessions).all()).toEqual([expect.objectContaining({ key: sessionKey, startedAt: NOW - 6 * H, startedByMemberId: 7, temperatureC: 70, plannedMinutes: 360 })]);
    const finish = { key: randomUUID(), op: "drying.finish", payload: { sessionKey }, actor: { kind: "owner" }, at: NOW - 10 * 60_000 };
    expect(apply(finish)).toMatchObject({ status: "applied", message: "Done drying: S-0001 and S-0002 marked dried" });
    expect(apply(finish)).toMatchObject({ duplicate: true });
    expect(spool(a).driedAt).toEqual(new Date(NOW - 10 * 60_000));
    expect(t.db.select().from(dryingSessions).get()).toMatchObject({ endedAt: NOW - 10 * 60_000, endedByMemberId: null });
  });

  it("refuses a start for an ordered spool and a finish of an unknown session, storing no key", () => {
    const bad = { key: randomUUID(), op: "drying.start", payload: { sessionKey: randomUUID(), spoolIds: [ordered], temperatureC: "", plannedHours: "", method: "", note: "" }, actor: { kind: "owner" }, at: NOW };
    expect(apply(bad)).toMatchObject({ status: "rejected", code: "refused", message: expect.stringMatching(/ordered/) });
    expect(apply({ key: randomUUID(), op: "drying.finish", payload: { sessionKey: randomUUID() }, actor: { kind: "owner" }, at: NOW })).toMatchObject({ status: "rejected", code: "refused" });
    expect(apply({ key: randomUUID(), op: "drying.cancel", payload: { sessionKey: "nope" }, actor: { kind: "owner" }, at: NOW })).toMatchObject({ status: "rejected", code: "not_offline" });
  });

  it("the old spool.dried op still works and now logs a quick session by the member", () => {
    expect(apply({ key: randomUUID(), op: "spool.dried", payload: { spoolId: a }, actor: { kind: "member", memberId: 7 }, at: NOW - H }, ALEX)).toMatchObject({ status: "applied" });
    expect(listDryingHistory(t.db)).toEqual([expect.objectContaining({ quick: true, startedByMemberId: 7, endedAt: NOW - H })]);
  });

  it("orders a finish behind its start (same subject) and a start behind earlier changes to its spools", () => {
    const sessionKey = randomUUID();
    const start = parseOfflineOp("drying.start", { sessionKey, spoolIds: [a, b], temperatureC: "", plannedHours: "", method: "", note: "" })!;
    const finish = parseOfflineOp("drying.finish", { sessionKey })!;
    expect(subjectsOf(start)).toEqual([`drying:${sessionKey}`, `spool:${a}`, `spool:${b}`]);
    expect(subjectsOf(finish)).toEqual([`drying:${sessionKey}`]);
  });
});

describe("backup", () => {
  it("round-trips sessions and links; a backup without them restores as empty", () => {
    const { session } = startDrying(t.db, { spoolIds: [a, b], method: "oven" }, null, NOW - 2 * H);
    finishDrying(t.db, session.key, null, NOW);
    markDried(t.db, sealed, new Date(NOW));
    const backup = exportBackup(t.db);
    expect(backup.tables.drying_sessions).toHaveLength(2);
    expect(backup.tables.drying_session_spools).toHaveLength(3);
    wipeInventory(t.db);
    expect(t.db.select().from(dryingSessions).all()).toEqual([]);
    restoreBackup(t.db, parseBackup(JSON.parse(JSON.stringify(backup))));
    expect(exportBackup(t.db).tables).toEqual(backup.tables);
    const old = JSON.parse(JSON.stringify(backup));
    delete old.tables.drying_sessions;
    delete old.tables.drying_session_spools;
    const counts = restoreBackup(t.db, parseBackup(old));
    expect(counts.drying_sessions).toBe(0);
    expect(t.db.select().from(dryingSessionSpools).all()).toEqual([]);
  });
});
