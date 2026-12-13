// The offline write queue's server side (Phase 7): idempotency, original times, attribution, the
// actor check, refusals, key expiry, and how a late weigh-in meets print bookings and the AMS follow.
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spools, usageEvents } from "@/db/schema/inventory";
import { offlineWrites } from "@/db/schema/offline";
import { printerSyncPrintJobs } from "@/db/schema/printer-sync";
import type { Actor } from "@/lib/auth/actor";
import { createLocation } from "@/lib/inventory/locations";
import { changeSpoolStatus, createSpools, recordAcceptedAmsReading, recordPrintUsage, recordWeighIn } from "@/lib/inventory/spools";
import { amsModeOf } from "@/lib/printer-sync/ams-follow";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { bambuJadeWhite } from "../../inventory/__tests__/fixtures";
import { OFFLINE_MAX_AGE_MS, OFFLINE_OP_NAMES, OFFLINE_SPOOL_STATUSES, type OfflineEnvelope } from "../ops";
import { applyOfflineWrite, expireOfflineKeys } from "../server";
import { SPOOL_STATUSES } from "@/db/schema/inventory";

vi.mock("@/lib/alerts/hooks", () => ({ afterStockChange: vi.fn() }));

const OWNER: Actor = { kind: "owner" };
const ALEX: Actor = { kind: "member", memberId: 7, displayName: "Alex" };
const NOW = Date.UTC(2026, 11, 12, 10, 30);
const MIN = 60_000;

let t: TestDb;
let spoolId: number;
let productId: number;
beforeEach(() => {
  t = openTestDb();
  const product = bambuJadeWhite(t.db);
  productId = product.id;
  [{ id: spoolId }] = createSpools(t.db, { productId: product.id, status: "open" }, new Date(NOW - 24 * 60 * MIN));
});
afterEach(() => t.close());

function env(op: string, payload: unknown, over: Partial<OfflineEnvelope> = {}): OfflineEnvelope {
  return { key: randomUUID(), op, payload, actor: { kind: "owner" }, at: NOW - 28 * MIN, ...over };
}
const weighIn = (grossG: string, over: Partial<OfflineEnvelope> = {}) =>
  env("spool.weigh_in", { spoolId, grossG, emptySpoolG: "", saveEmptySpoolWeightTo: null, note: "" }, over);
const spool = () => t.db.select().from(spools).where(eq(spools.id, spoolId)).get()!;
const events = () => t.db.select().from(usageEvents).where(eq(usageEvents.spoolId, spoolId)).all();
const apply = (e: unknown, actor: Actor = OWNER, now = NOW) => applyOfflineWrite(t.db, e, { actor, now });

describe("idempotency", () => {
  it("applies a key once: a replay returns the stored answer and writes nothing", () => {
    const e = weighIn("850");
    const first = apply(e);
    expect(first).toMatchObject({ status: "applied", message: "Weigh-in saved: 600 g left" });
    const second = apply(e);
    expect(second).toEqual({ ...first, duplicate: true });
    expect(events().filter((x) => x.kind === "weigh_in")).toHaveLength(1);
    expect(t.db.select().from(offlineWrites).all()).toHaveLength(1);
  });

  it("a counted add replayed after a lost answer creates its spools once", () => {
    const e = env("count.add", { productId, quantity: 3, fill: "full", locationId: null });
    const first = apply(e);
    expect(first.status).toBe("applied");
    expect(apply(e)).toMatchObject({ status: "applied", duplicate: true });
    const counted = t.db.select().from(spools).where(eq(spools.productId, productId)).all().filter((s) => s.id !== spoolId);
    expect(counted).toHaveLength(3);
    // Counted at 10:02 on the phone, synced at 10:30: the spools say 10:02.
    expect(counted.every((s) => s.createdAt.getTime() === e.at)).toBe(true);
  });

  it("refuses a key reused for a different change", () => {
    const e = weighIn("850");
    apply(e);
    expect(apply({ ...e, op: "spool.dried", payload: { spoolId } })).toMatchObject({ status: "rejected", code: "key_reused" });
  });

  it("stores no key for a refused change, so it can be retried once fixed", () => {
    const slot = createLocation(t.db, { name: "Box" });
    changeSpoolStatus(t.db, spoolId, "archived", new Date(NOW - 60 * MIN));
    const e = env("spool.move", { spoolId, locationId: slot.id });
    expect(apply(e)).toMatchObject({ status: "rejected", code: "refused" });
    expect(t.db.select().from(offlineWrites).all()).toEqual([]);
    changeSpoolStatus(t.db, spoolId, "open", new Date(NOW - 50 * MIN));
    expect(apply(e)).toMatchObject({ status: "applied" });
    expect(spool().locationId).toBe(slot.id);
  });
});

describe("original times and attribution", () => {
  it("records the time the change was made, not the time it synced, by whoever made it", () => {
    const at = NOW - 28 * MIN;
    apply(weighIn("850", { at, actor: { kind: "member", memberId: 7 } }), ALEX);
    const ev = events().find((x) => x.kind === "weigh_in")!;
    expect(ev.occurredAt.getTime()).toBe(at);
    expect(ev.createdAt.getTime()).toBe(NOW);
    expect(ev.createdByMemberId).toBe(7);
    expect(spool().remainingUpdatedAt?.getTime()).toBe(at);
  });

  it("marks empty and moves at their own times", () => {
    const shelf = createLocation(t.db, { name: "Shelf" });
    apply(env("spool.move", { spoolId, locationId: shelf.id }, { at: NOW - 20 * MIN }));
    apply(env("spool.status", { spoolId, to: "empty" }, { at: NOW - 10 * MIN }));
    expect(spool()).toMatchObject({ status: "empty", locationId: shelf.id });
    expect(spool().emptiedAt?.getTime()).toBe(NOW - 10 * MIN);
    const marked = events().find((x) => x.note === "Marked empty")!;
    expect(marked.occurredAt.getTime()).toBe(NOW - 10 * MIN);
  });

  it("never stores a time in the server's future (a fast phone clock)", () => {
    apply(weighIn("850", { at: NOW + 60 * MIN }));
    expect(events().find((x) => x.kind === "weigh_in")!.occurredAt.getTime()).toBe(NOW);
  });

  it("refuses a change made more than 30 days ago", () => {
    expect(apply(weighIn("850", { at: NOW - OFFLINE_MAX_AGE_MS - MIN }))).toMatchObject({ status: "rejected", code: "too_old" });
    expect(events().filter((x) => x.kind === "weigh_in")).toEqual([]);
  });
});

describe("who may replay", () => {
  it("refuses a change queued by someone else than the signed-in person", () => {
    expect(apply(weighIn("850", { actor: { kind: "member", memberId: 7 } }), OWNER)).toMatchObject({ status: "rejected", code: "actor_mismatch" });
    expect(apply(weighIn("850"), ALEX)).toMatchObject({ status: "rejected", code: "actor_mismatch" });
    expect(apply(weighIn("850", { actor: { kind: "member", memberId: 8 } }), ALEX)).toMatchObject({ status: "rejected", code: "actor_mismatch" });
    expect(events().filter((x) => x.kind === "weigh_in")).toEqual([]);
  });

  it("queues only everyday writes: owner-only and online-only actions are refused", () => {
    expect(OFFLINE_OP_NAMES.sort()).toEqual(
      [
        "count.add",
        "drying.cancel",
        "drying.finish",
        "drying.start",
        "maintenance.done",
        "shopping.check",
        "spool.dried",
        "spool.move",
        "spool.receive",
        "spool.set_remaining",
        "spool.status",
        "spools.move",
        "spool.weigh_in",
      ].sort(),
    );
    for (const op of ["settings.update", "people.invite", "printer.connect", "label_photo.read", "catalog.add", "order.import", "backup.restore", "toString", "__proto__"]) {
      expect(apply(env(op, {})), op).toMatchObject({ status: "rejected", code: "not_offline" });
    }
  });

  it("refuses an unreadable envelope or payload", () => {
    expect(apply({ op: "spool.dried" })).toMatchObject({ status: "rejected", code: "invalid" });
    expect(apply(env("spool.dried", { spoolId: "x" }))).toMatchObject({ status: "rejected", code: "not_offline" });
  });

  it("keeps the status list in step with the schema", () => {
    expect([...OFFLINE_SPOOL_STATUSES]).toEqual([...SPOOL_STATUSES]);
  });
});

describe("key expiry", () => {
  it("deletes keys 30 days after they were processed", () => {
    const old = weighIn("900", { at: NOW - 40 * 24 * 60 * MIN });
    apply(old, OWNER, NOW - 31 * 24 * 60 * MIN);
    const recent = weighIn("850");
    apply(recent);
    const keys = t.db.select({ key: offlineWrites.key }).from(offlineWrites).all().map((r) => r.key);
    expect(keys).toEqual([recent.key]);
    expect(expireOfflineKeys(t.db, NOW + OFFLINE_MAX_AGE_MS + 1)).toBe(1);
  });

  it("an applied change replayed weeks later is still answered as applied, never as too old", () => {
    const DAY = 24 * 60 * MIN;
    // Made 29 days ago, synced a day later, its answer lost; replayed 30.5 days after it was made.
    const e = weighIn("850", { at: NOW - 29 * DAY });
    expect(apply(e, OWNER, NOW - 28 * DAY)).toMatchObject({ status: "applied" });
    expect(apply(e, OWNER, NOW + 1.5 * DAY)).toMatchObject({ status: "applied", duplicate: true });
    // Once its key has expired the same change is refused, not applied a second time.
    expect(expireOfflineKeys(t.db, NOW + 3 * DAY)).toBe(1);
    expect(apply(e, OWNER, NOW + 3 * DAY)).toMatchObject({ status: "rejected", code: "too_old" });
    expect(events().filter((x) => x.kind === "weigh_in")).toHaveLength(1);
  });
});

describe("conflicts", () => {
  it("a late weigh-in loses to a newer weigh-in for remaining, but stays in the history", () => {
    recordWeighIn(t.db, { spoolId, grossG: "700" }, new Date(NOW - 5 * MIN));
    const r = apply(weighIn("900", { at: NOW - 28 * MIN }));
    expect(r).toMatchObject({ status: "applied" });
    expect(r.status === "applied" && r.message).toMatch(/history/);
    expect(spool().remainingG).toBe(450);
    expect(events().filter((x) => x.kind === "weigh_in").map((x) => x.remainingG).sort()).toEqual([450, 650]);
  });

  it("a late weigh-in older than an AMS value doesn't stop the AMS follow; a newer one anchors", () => {
    recordAcceptedAmsReading(t.db, { spoolId, remainingG: 500, amsPercent: 50 }, new Date(NOW - 10 * MIN), "printer");
    apply(weighIn("900", { at: NOW - 28 * MIN }));
    expect(spool().remainingG).toBe(500);
    expect(amsModeOf(t.db, spoolId).mode).toBe("follow");
    apply(weighIn("800", { at: NOW - 2 * MIN }));
    expect(spool().remainingG).toBe(550);
    expect(amsModeOf(t.db, spoolId).mode).toBe("anchored");
  });

  it("archived spools refuse moves, and the reason comes back", () => {
    const shelf = createLocation(t.db, { name: "Shelf" });
    changeSpoolStatus(t.db, spoolId, "archived", new Date(NOW - 60 * MIN));
    const r = apply(env("spool.move", { spoolId, locationId: shelf.id }));
    expect(r).toMatchObject({ status: "rejected", code: "refused" });
    expect(r.status === "rejected" && r.message).toMatch(/archived/);
  });

  it("a status step the spool can't take any more is refused (opened on the server meanwhile)", () => {
    expect(apply(env("spool.status", { spoolId, to: "sealed" }))).toMatchObject({ status: "rejected", code: "refused" });
    expect(spool().status).toBe("open");
  });
});

describe("a late weigh-in and print bookings", () => {
  function bookPrint(taskId: string, startedAt: number, endedAt: number, grams: number) {
    t.db.insert(printerSyncPrintJobs).values({ serial: "P1S-1", taskId, status: "booked", startedAt, endedAt }).run();
    recordPrintUsage(t.db, { spoolId, grams, printTaskId: taskId, note: "print", occurredAt: new Date(endedAt) }, new Date(endedAt), "printer");
  }

  it("keeps a print that started after the weigh-in on top of it", () => {
    bookPrint("task-after", NOW - 20 * MIN, NOW - 5 * MIN, 30);
    expect(spool().remainingG).toBe(970);
    apply(weighIn("850", { at: NOW - 28 * MIN })); // 600 g on the scale at 10:02
    expect(spool().remainingG).toBe(570);
    expect(spool().remainingSource).toBe("weigh_in");
  });

  it("skips a print that had already started when the scale saw the spool (never counted twice)", () => {
    bookPrint("task-during", NOW - 40 * MIN, NOW - 5 * MIN, 30);
    apply(weighIn("850", { at: NOW - 28 * MIN }));
    expect(spool().remainingG).toBe(600);
  });

  it("a weigh-in on time is unchanged by any of this", () => {
    bookPrint("task-before", NOW - 90 * MIN, NOW - 60 * MIN, 30);
    apply(weighIn("850", { at: NOW }));
    expect(spool().remainingG).toBe(600);
    expect(spool().remainingUpdatedAt?.getTime()).toBe(NOW);
  });
});
