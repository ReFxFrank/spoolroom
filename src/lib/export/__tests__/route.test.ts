// The export routes: refuse without a session, answer CSV with download headers for the owner and
// for a household member, and 404 an unknown kind.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/client";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { isPublicPath } from "@/lib/auth/public-paths";

const state = vi.hoisted(() => ({ db: undefined as unknown as Db, cookies: new Map<string, string>() }));

vi.mock("@/db/client", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/db/client")>()), getDb: () => state.db }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ origin: "http://localhost:3000" }),
  cookies: async () => ({
    get: (name: string) => (state.cookies.has(name) ? { name, value: state.cookies.get(name) } : undefined),
    set: (name: string, value: string) => void state.cookies.set(name, value),
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  },
}));
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), connection: async () => {} }));

const route = await import("@/app/api/export/[kind]/route");
const { createOwner } = await import("@/lib/auth/owner");
const { createInvite, joinHousehold } = await import("@/lib/auth/household");
const { createSession } = await import("@/lib/auth/session-store");
const { sessionCookieName } = await import("@/lib/auth/cookies");

let t: TestDb;
let memberId: number;
beforeEach(() => {
  t = openTestDb();
  state.db = t.db;
  state.cookies = new Map();
  createOwner(t.db, { passwordHash: "$argon2id$owner" });
  const { token } = createInvite(t.db, { displayName: "Alex" });
  const joined = joinHousehold(t.db, { token, loginName: "alex", passwordHash: "$argon2id$m", passkey: null });
  if (!joined.ok) throw new Error("join failed");
  memberId = joined.member.id;
});
afterEach(() => t.close());

const get = (kind: string) => route.GET(new Request(`http://localhost:3000/api/export/${kind}`), { params: Promise.resolve({ kind }) } as never);

function signIn(kind: "owner" | "member") {
  const actor = kind === "owner" ? ({ kind: "owner" } as const) : ({ kind: "member", memberId, displayName: "Alex" } as const);
  state.cookies = new Map([[sessionCookieName(), createSession(t.db, { actor }).token]]);
}

describe("export routes", () => {
  it("are not public paths", () => {
    expect(isPublicPath("/api/export/spools")).toBe(false);
  });

  it("refuse without a session", async () => {
    for (const kind of ["spools", "purchases", "prints", "usage"]) {
      expect((await get(kind)).status).toBe(401);
    }
  });

  it("serve CSV to the owner and to a member, never cached", async () => {
    for (const who of ["owner", "member"] as const) {
      signIn(who);
      const res = await get("spools.csv");
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="spoolroom-spools-\d{4}-\d{2}-\d{2}\.csv"$/);
      const bytes = new Uint8Array(await res.arrayBuffer());
      expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
      expect(new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)).toContain("code,status,brand");
    }
  });

  it("404s an unknown kind", async () => {
    signIn("owner");
    expect((await get("secrets")).status).toBe(404);
  });
});
