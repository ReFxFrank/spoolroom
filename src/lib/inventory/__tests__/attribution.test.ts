// "Who did it": created_by_member_id on spools, purchases and usage events, set from the session
// (null = the owner) by the services and by the Server Actions that call them.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/client";
import { purchases, spools, usageEvents } from "@/db/schema/inventory";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { createPurchase } from "../purchases";
import { changeSpoolStatus, createSpools, recordWeighIn, setRemainingManually } from "../spools";
import { bambuJadeWhite } from "./fixtures";

const state = vi.hoisted(() => ({
  db: undefined as unknown as Db,
  session: { sessionId: "s", expiresAt: new Date(), actor: { kind: "owner" } } as {
    sessionId: string;
    expiresAt: Date;
    actor: { kind: "owner" } | { kind: "member"; memberId: number; displayName: string };
  },
}));

vi.mock("@/db/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/db/client")>()),
  getDb: () => state.db,
}));
vi.mock("@/lib/auth/session", () => ({
  requireSession: async () => state.session,
  getSession: async () => state.session,
  requireOwner: async () => state.session,
}));
vi.mock("next/cache", () => ({ refresh: () => {}, revalidatePath: () => {}, updateTag: () => {}, revalidateTag: () => {} }));

const spoolActions = await import("@/app/(app)/inventory/[code]/actions");

let t: TestDb;
let productId: number;
beforeEach(() => {
  t = openTestDb();
  state.db = t.db;
  productId = bambuJadeWhite(t.db).id;
  state.session = { ...state.session, actor: { kind: "owner" } };
});
afterEach(() => t.close());

const eventsOf = (spoolId: number) =>
  t.db.select().from(usageEvents).where(eq(usageEvents.spoolId, spoolId)).all().map((e) => [e.kind, e.createdByMemberId]);

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

describe("services", () => {
  it("default to the owner (null) so existing callers are unchanged", () => {
    const [spool] = createSpools(t.db, { productId });
    expect(spool.createdByMemberId).toBeNull();
    expect(createPurchase(t.db, { vendor: "Store" }).createdByMemberId).toBeNull();
    expect(eventsOf(spool.id)).toEqual([["initial", null]]);
  });

  it("store the member on new spools, their initial events and purchases", () => {
    const made = createSpools(t.db, { productId, quantity: 2 }, new Date(), 7);
    expect(made.map((s) => s.createdByMemberId)).toEqual([7, 7]);
    for (const s of made) expect(eventsOf(s.id)).toEqual([["initial", 7]]);
    const purchase = createPurchase(t.db, { vendor: "Store" }, 7);
    expect(t.db.select().from(purchases).where(eq(purchases.id, purchase.id)).get()?.createdByMemberId).toBe(7);
  });

  it("attribute each usage event to whoever made it", () => {
    const [spool] = createSpools(t.db, { productId }, new Date(), null);
    recordWeighIn(t.db, { spoolId: spool.id, grossG: 900 }, new Date(), 4);
    setRemainingManually(t.db, { spoolId: spool.id, remainingG: 100 }, new Date(), null);
    // Marking it empty writes a "manual" event down to 0 g.
    changeSpoolStatus(t.db, spool.id, "open", new Date(), 3); // no weight change, no event
    changeSpoolStatus(t.db, spool.id, "empty", new Date(), 3);
    expect(eventsOf(spool.id)).toEqual([
      ["initial", null],
      ["weigh_in", 4],
      ["manual", null],
      ["manual", 3],
    ]);
    // The spool row keeps who added it, not who last touched it.
    expect(t.db.select().from(spools).where(eq(spools.id, spool.id)).get()?.createdByMemberId).toBeNull();
  });
});

describe("Server Actions take the actor from the session", () => {
  it("weigh-in and status changes by a member are attributed to them; by the owner to null", async () => {
    const [spool] = createSpools(t.db, { productId });
    state.session = { ...state.session, actor: { kind: "member", memberId: 12, displayName: "Alex" } };
    expect(await spoolActions.weighInAction({ ok: false }, form({ spoolId: String(spool.id), grossG: "800" }))).toMatchObject({ ok: true });
    state.session = { ...state.session, actor: { kind: "owner" } };
    expect(await spoolActions.setRemainingAction({ ok: false }, form({ spoolId: String(spool.id), remainingG: "300" }))).toMatchObject({ ok: true });
    state.session = { ...state.session, actor: { kind: "member", memberId: 12, displayName: "Alex" } };
    expect(await spoolActions.changeStatusAction({ ok: false }, form({ spoolId: String(spool.id), to: "open" }))).toMatchObject({ ok: true });
    expect(await spoolActions.changeStatusAction({ ok: false }, form({ spoolId: String(spool.id), to: "empty" }))).toMatchObject({ ok: true });
    expect(eventsOf(spool.id)).toEqual([
      ["initial", null],
      ["weigh_in", 12],
      ["manual", null],
      ["manual", 12],
    ]);
  });
});
