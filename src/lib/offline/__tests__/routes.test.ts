// POST /api/offline/write and GET /api/offline/snapshot (Phase 7): Origin check, session gate
// (401 keeps the phone's queue), the member's own attribution, and a snapshot with no secrets.
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/client";
import { usageEvents } from "@/db/schema/inventory";
import { createSpools } from "@/lib/inventory/spools";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { bambuJadeWhite } from "../../inventory/__tests__/fixtures";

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
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {},
}));
vi.mock("@/lib/alerts/hooks", () => ({ afterStockChange: () => {} }));

const writeRoute = await import("@/app/api/offline/write/route");
const snapshotRoute = await import("@/app/api/offline/snapshot/route");
const { createSession } = await import("@/lib/auth/session-store");
const { sessionCookieName } = await import("@/lib/auth/cookies");
const { createOwner } = await import("@/lib/auth/owner");
const { createInvite, joinHousehold } = await import("@/lib/auth/household");

let t: TestDb;
let spoolId: number;
let alexId: number;
beforeEach(() => {
  vi.stubEnv("APP_URL", "http://localhost:3000");
  t = openTestDb();
  state.db = t.db;
  createOwner(t.db, { passwordHash: "not-a-real-hash" });
  const { token } = createInvite(t.db, { displayName: "Alex" });
  const joined = joinHousehold(t.db, { token, loginName: "alex", passwordHash: "$argon2id$m", passkey: null });
  if (!joined.ok) throw new Error("join failed");
  alexId = joined.member.id;
  const product = bambuJadeWhite(t.db);
  [{ id: spoolId }] = createSpools(t.db, { productId: product.id, status: "open" });
  state.cookies = new Map();
});
afterEach(() => {
  vi.unstubAllEnvs();
  t.close();
});

function signIn(actor: { kind: "owner" } | { kind: "member"; memberId: number; displayName: string }) {
  const { token } = createSession(t.db, { actor });
  state.cookies = new Map([[sessionCookieName(), token]]);
}

function post(body: unknown, origin = "http://localhost:3000") {
  return new Request("http://localhost:3000/api/offline/write", {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const dried = (actor: unknown = { kind: "owner" }) => ({ key: randomUUID(), op: "spool.dried", payload: { spoolId }, actor, at: Date.now() - 60_000 });

describe("POST /api/offline/write", () => {
  it("401 without a session, so the phone keeps the change and asks to sign in", async () => {
    const res = await writeRoute.POST(post(dried()));
    expect(res.status).toBe(401);
  });

  it("403 from a foreign origin, before anything else", async () => {
    signIn({ kind: "owner" });
    const res = await writeRoute.POST(post(dried(), "https://evil.example"));
    expect(res.status).toBe(403);
  });

  it("applies for the owner, with no-store, and answers a replay as a duplicate", async () => {
    signIn({ kind: "owner" });
    const body = dried();
    const res = await writeRoute.POST(post(body));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toMatchObject({ status: "applied" });
    expect(await (await writeRoute.POST(post(body))).json()).toMatchObject({ status: "applied", duplicate: true });
  });

  it("a member's change is attributed to them, and only theirs is accepted", async () => {
    signIn({ kind: "member", memberId: alexId, displayName: "Alex" });
    const own = { key: randomUUID(), op: "spool.set_remaining", payload: { spoolId, remainingG: "300", note: "" }, actor: { kind: "member", memberId: alexId }, at: Date.now() - 1000 };
    expect(await (await writeRoute.POST(post(own))).json()).toMatchObject({ status: "applied" });
    const ev = t.db.select().from(usageEvents).where(eq(usageEvents.spoolId, spoolId)).all().find((e) => e.kind === "manual")!;
    expect(ev.createdByMemberId).toBe(alexId);
    expect(await (await writeRoute.POST(post(dried({ kind: "owner" })))).json()).toMatchObject({ status: "rejected", code: "actor_mismatch" });
  });

  it("400 for a body that isn't JSON", async () => {
    signIn({ kind: "owner" });
    const res = await writeRoute.POST(
      new Request("http://localhost:3000/api/offline/write", { method: "POST", headers: { origin: "http://localhost:3000" }, body: "nope" }),
    );
    expect(res.status).toBe(400);
  });
});

describe("GET /api/offline/snapshot", () => {
  it("401 signed out; signed in: who, when, the spools and locations, nothing else", async () => {
    expect((await snapshotRoute.GET()).status).toBe(401);
    signIn({ kind: "member", memberId: alexId, displayName: "Alex" });
    const res = await snapshotRoute.GET();
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(Object.keys(body).sort()).toEqual(["actor", "at", "displayName", "locations", "spools", "userKey", "version"]);
    expect(body).toMatchObject({ version: 1, userKey: `member:${alexId}`, actor: { kind: "member", memberId: alexId }, displayName: "Alex" });
    expect(body.spools).toHaveLength(1);
    expect(body.spools[0]).toMatchObject({ id: spoolId, code: "S-0001", status: "open", emptySpoolG: 250, emptySpoolSource: "product" });
  });
});
