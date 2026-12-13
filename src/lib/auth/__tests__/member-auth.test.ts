// Household member sign-in end to end: the join routes (passkey and password), password sign-in
// with the optional Name field (owner unchanged when blank), passkey sign-in deciding owner vs
// member from the credential row, the join rate limit, and per-person passkey management. Next's
// request APIs are mocked; argon2, SimpleWebAuthn and SQLite (real migrations) are real.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/client";
import { householdMembers, sessions, webauthnCredentials } from "@/db/schema/auth";
import { FakeAuthenticator } from "../../../../test/auth/fake-authenticator";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";

const state = vi.hoisted(() => ({
  db: undefined as unknown as Db,
  headers: new Headers(),
  cookies: new Map<string, string>(),
  /** Path attribute each cookie was set with; the mock only sends a cookie to paths under it. */
  cookiePaths: new Map<string, string>(),
  /** Path of the request being handled (route handlers: the URL; Server Actions: "/login"). */
  requestPath: "/",
}));

vi.mock("@/db/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/db/client")>()),
  getDb: () => state.db,
}));
vi.mock("next/headers", () => ({
  headers: async () => state.headers,
  cookies: async () => ({
    get: (name: string) => {
      const value = state.cookies.get(name);
      // Like a browser: a cookie set with Path=/x is only sent to /x and below.
      const path = state.cookiePaths.get(name) ?? "/";
      const sent = state.requestPath === path || state.requestPath.startsWith(path.endsWith("/") ? path : `${path}/`);
      return value !== undefined && value !== "" && sent ? { name, value } : undefined;
    },
    set: (name: string, value: string, options?: { path?: string }) => {
      state.cookies.set(name, value);
      state.cookiePaths.set(name, options?.path ?? "/");
    },
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { url });
  },
}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {},
}));

const { passwordLogin } = await import("@/app/login/actions");
const joinOptions = await import("@/app/api/auth/join/options/route");
const joinComplete = await import("@/app/api/auth/join/complete/route");
const authOptions = await import("@/app/api/auth/passkey/authenticate/options/route");
const authVerify = await import("@/app/api/auth/passkey/authenticate/verify/route");
const regOptions = await import("@/app/api/auth/passkey/register/options/route");
const regVerify = await import("@/app/api/auth/passkey/register/verify/route");
const passkeysRoute = await import("@/app/api/auth/passkeys/route");
const passkeyRoute = await import("@/app/api/auth/passkeys/[id]/route");
const { changePasswordAction } = await import("@/app/(app)/settings/security-actions");
const { createOwner } = await import("../owner");
const { hashPassword } = await import("../password");
const { createInvite, removeMember, revokeInvite } = await import("../household");
const { validateSessionToken } = await import("../session-store");
const { sessionCookieName } = await import("../cookies");
const { INVALID_INVITE_MESSAGE, JOIN_RATE_LIMIT } = await import("../join");
const { HOUR_MS } = await import("../constants");

const ORIGIN = "http://localhost:3000";
const OWNER_PASSWORD = "owner password long enough";
const MEMBER_PASSWORD = "member password long enough";

let t: TestDb;

function setIp(ip: string) {
  state.headers = new Headers({ origin: ORIGIN, "x-forwarded-for": ip, "user-agent": "Mozilla/5.0 (iPhone)" });
}

function post(path: string, body?: unknown, method = "POST"): NextRequest {
  state.requestPath = path;
  return new NextRequest(`${ORIGIN}${path}`, {
    method,
    headers: { origin: ORIGIN, "content-type": "application/json", "x-forwarded-for": state.headers.get("x-forwarded-for") ?? "" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

/** A fresh browser: no cookies. */
function newBrowser(ip = "198.51.100.7") {
  state.cookies = new Map();
  state.cookiePaths = new Map();
  setIp(ip);
}

function currentActor() {
  const token = state.cookies.get(sessionCookieName());
  return token ? (validateSessionToken(state.db, token)?.actor ?? null) : null;
}

async function signInWithPassword(name: string, password: string) {
  state.requestPath = "/login";
  try {
    return await passwordLogin({ error: null }, form({ name, password, next: "/inventory" }));
  } catch (e) {
    return { redirect: (e as { url?: string }).url };
  }
}

async function joinWithPassword(token: string, loginName: string) {
  return joinComplete.POST(post("/api/auth/join/complete", { token, loginName, password: MEMBER_PASSWORD, confirm: MEMBER_PASSWORD }));
}

async function joinWithPasskey(token: string, loginName: string, device: FakeAuthenticator) {
  const optionsRes = await joinOptions.POST(post("/api/auth/join/options", { token, loginName }));
  expect(optionsRes.status).toBe(200);
  const options = await optionsRes.json();
  return joinComplete.POST(post("/api/auth/join/complete", { token, loginName, passkey: { response: device.register(options), nickname: "Alex's iPhone" } }));
}

async function signInWithPasskey(device: FakeAuthenticator, opts: { userHandle?: string | null } = {}) {
  const optionsRes = await authOptions.POST(post("/api/auth/passkey/authenticate/options"));
  expect(optionsRes.status).toBe(200);
  const options = await optionsRes.json();
  return authVerify.POST(post("/api/auth/passkey/authenticate/verify", { response: device.authenticate(options, opts), next: "/" }));
}

beforeEach(async () => {
  t = openTestDb();
  state.db = t.db;
  newBrowser();
  createOwner(t.db, { passwordHash: await hashPassword(OWNER_PASSWORD) });
});
afterEach(() => t.close());

describe("owner password sign-in (unchanged with a blank Name)", () => {
  it("signs the owner in with a blank Name, or the old saved username", async () => {
    expect(await signInWithPassword("", OWNER_PASSWORD)).toEqual({ redirect: "/setup/passkey?next=%2Finventory" });
    expect(currentActor()).toEqual({ kind: "owner" });

    newBrowser();
    expect(await signInWithPassword("spoolroom", OWNER_PASSWORD)).toEqual({ redirect: "/setup/passkey?next=%2Finventory" });
    expect(currentActor()).toEqual({ kind: "owner" });

    newBrowser("198.51.100.8");
    expect(await signInWithPassword("", "wrong wrong wrong")).toMatchObject({ error: "That password didn't work." });
    expect(currentActor()).toBeNull();
  });

  it("a member's name with the owner's password is refused", async () => {
    const { token } = createInvite(t.db, { displayName: "Alex" });
    expect((await joinWithPassword(token, "alex")).status).toBe(200);
    newBrowser();
    expect(await signInWithPassword("alex", OWNER_PASSWORD)).toMatchObject({ error: "That name and password didn't match." });
  });
});

describe("joining with a password, then signing in by name", () => {
  it("creates the member, signs them in, and their Name + password works later", async () => {
    const { token } = createInvite(t.db, { displayName: "Alex" });
    const res = await joinWithPassword(token, "Alex");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, redirectTo: "/" });
    const member = t.db.select().from(householdMembers).get()!;
    expect(member).toMatchObject({ displayName: "Alex", loginName: "alex" });
    expect(member.passwordHash).toMatch(/^\$argon2id\$/);
    expect(currentActor()).toEqual({ kind: "member", memberId: member.id, displayName: "Alex" });

    // Used up: the same link never works again.
    newBrowser("198.51.100.20");
    const reuse = await joinWithPassword(token, "alex2");
    expect(reuse.status).toBe(404);
    expect(await reuse.json()).toEqual({ error: INVALID_INVITE_MESSAGE });

    newBrowser();
    expect(await signInWithPassword("ALEX", MEMBER_PASSWORD)).toEqual({ redirect: "/setup/passkey?next=%2Finventory" });
    expect(currentActor()).toEqual({ kind: "member", memberId: member.id, displayName: "Alex" });
    expect(t.db.select().from(sessions).all().filter((s) => s.memberId === member.id)).toHaveLength(2);

    newBrowser("198.51.100.9");
    expect(await signInWithPassword("alex", "not the password")).toMatchObject({ error: "That name and password didn't match." });
    expect(await signInWithPassword("nobody", MEMBER_PASSWORD)).toMatchObject({ error: "That name and password didn't match." });
  });

  it("validates the form before creating anyone, and keeps the invite usable", async () => {
    const { token } = createInvite(t.db, { displayName: "Alex" });
    const bad = async (body: Record<string, unknown>) => {
      const res = await joinComplete.POST(post("/api/auth/join/complete", { token, ...body }));
      return { status: res.status, body: await res.json() };
    };
    expect(await bad({ loginName: "a b", password: MEMBER_PASSWORD, confirm: MEMBER_PASSWORD })).toMatchObject({ status: 400, body: { field: "loginName" } });
    expect(await bad({ loginName: "alex", password: "short", confirm: "short" })).toMatchObject({ status: 400, body: { field: "password" } });
    expect(await bad({ loginName: "alex", password: MEMBER_PASSWORD, confirm: "different" })).toMatchObject({ status: 400, body: { field: "confirm" } });
    expect(await bad({ loginName: "alex" })).toMatchObject({ status: 400, body: { field: "password" } });
    expect(t.db.select().from(householdMembers).all()).toEqual([]);
    expect((await joinWithPassword(token, "alex")).status).toBe(200);
  });

  it("a removed member can't sign in and is signed out at once", async () => {
    const { token } = createInvite(t.db, { displayName: "Alex" });
    await joinWithPassword(token, "alex");
    const sessionToken = state.cookies.get(sessionCookieName())!;
    const member = t.db.select().from(householdMembers).get()!;
    removeMember(t.db, member.id);
    expect(validateSessionToken(t.db, sessionToken)).toBeNull();
    newBrowser();
    expect(await signInWithPassword("alex", MEMBER_PASSWORD)).toMatchObject({ error: "That name and password didn't match." });
  });
});

describe("joining with a passkey, then passkey sign-in", () => {
  it("the credential row decides who signs in: member or owner", async () => {
    const alexPhone = new FakeAuthenticator(ORIGIN, "localhost");
    const { token } = createInvite(t.db, { displayName: "Alex" });
    const res = await joinWithPasskey(token, "alex", alexPhone);
    expect(res.status).toBe(200);
    const member = t.db.select().from(householdMembers).get()!;
    expect(member.passwordHash).toBeNull();
    expect(alexPhone.userHandle).toBe(member.webauthnUserId);
    expect(t.db.select().from(webauthnCredentials).all()).toEqual([
      expect.objectContaining({ id: alexPhone.id, memberId: member.id, nickname: "Alex's iPhone" }),
    ]);
    expect(currentActor()).toMatchObject({ kind: "member", memberId: member.id });

    // The owner registers their own passkey while signed in as the owner.
    newBrowser();
    await signInWithPassword("", OWNER_PASSWORD);
    const ownerLaptop = new FakeAuthenticator(ORIGIN, "localhost");
    const regRes = await regOptions.POST(post("/api/auth/passkey/register/options"));
    const regOpts = await regRes.json();
    // The owner's options exclude only the owner's passkeys, never a member's.
    expect(regOpts.excludeCredentials).toEqual([]);
    expect((await regVerify.POST(post("/api/auth/passkey/register/verify", { response: ownerLaptop.register(regOpts) }))).status).toBe(201);

    newBrowser();
    expect((await signInWithPasskey(alexPhone)).status).toBe(200);
    expect(currentActor()).toEqual({ kind: "member", memberId: member.id, displayName: "Alex" });

    newBrowser();
    expect((await signInWithPasskey(ownerLaptop)).status).toBe(200);
    expect(currentActor()).toEqual({ kind: "owner" });

    // A member's passkey presenting the owner's user handle is refused.
    newBrowser();
    const owner = (await import("../owner")).getOwner(t.db)!;
    expect((await signInWithPasskey(alexPhone, { userHandle: owner.webauthnUserId })).status).toBe(401);
    expect(currentActor()).toBeNull();

    // Removed: the passkey is gone and no longer signs anyone in.
    removeMember(t.db, member.id);
    expect((await signInWithPasskey(alexPhone)).status).toBe(401);
  });

  it("a signed-in member adds a passkey of their own", async () => {
    const { token } = createInvite(t.db, { displayName: "Alex" });
    await joinWithPassword(token, "alex");
    const member = t.db.select().from(householdMembers).get()!;
    const device = new FakeAuthenticator(ORIGIN, "localhost");
    const opts = await (await regOptions.POST(post("/api/auth/passkey/register/options"))).json();
    expect(opts.user).toMatchObject({ id: member.webauthnUserId, name: "alex", displayName: "Alex" });
    expect((await regVerify.POST(post("/api/auth/passkey/register/verify", { response: device.register(opts) }))).status).toBe(201);
    expect(t.db.select().from(webauthnCredentials).get()).toMatchObject({ id: device.id, memberId: member.id });
  });
});

describe("invite links are guarded", () => {
  it("used, revoked, expired and made-up tokens all get the same answer", async () => {
    const expired = createInvite(t.db, { displayName: "Old", now: new Date(Date.now() - 25 * HOUR_MS) });
    const revoked = createInvite(t.db, { displayName: "Revoked" });
    revokeInvite(t.db, revoked.invite.id);
    const used = createInvite(t.db, { displayName: "Used" });
    await joinWithPassword(used.token, "used");
    for (const [i, token] of [expired.token, revoked.token, used.token, "A".repeat(43)].entries()) {
      newBrowser(`203.0.113.${i + 1}`);
      const res = await joinWithPassword(token, `person${i}`);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: INVALID_INVITE_MESSAGE });
      const opt = await joinOptions.POST(post("/api/auth/join/options", { token, loginName: `person${i}` }));
      expect(opt.status).toBe(404);
    }
  });

  it("rate limits bad tokens per IP, even for a valid one afterwards", async () => {
    const { token } = createInvite(t.db, { displayName: "Alex" });
    newBrowser("192.0.2.50");
    for (let i = 0; i < JOIN_RATE_LIMIT.perIpMaxFailures; i++) {
      expect((await joinWithPassword(`${"B".repeat(42)}${i}`, "alex")).status).toBe(404);
    }
    const blocked = await joinWithPassword(token, "alex");
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toMatch(/^\d+$/);
    expect((await joinOptions.POST(post("/api/auth/join/options", { token, loginName: "alex" }))).status).toBe(429);

    newBrowser("192.0.2.51");
    expect((await joinWithPassword(token, "alex")).status).toBe(200);
  });

  it("refuses a foreign origin", async () => {
    const { token } = createInvite(t.db, { displayName: "Alex" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const req = new NextRequest(`${ORIGIN}/api/auth/join/complete`, {
      method: "POST",
      headers: { origin: "https://evil.example", "content-type": "application/json" },
      body: JSON.stringify({ token, loginName: "alex", password: MEMBER_PASSWORD, confirm: MEMBER_PASSWORD }),
    });
    expect((await joinComplete.POST(req)).status).toBe(403);
    warn.mockRestore();
    expect(t.db.select().from(householdMembers).all()).toEqual([]);
  });
});

describe("passkey management is per person", () => {
  it("a member sees and changes only their own passkeys and can't delete their last way in", async () => {
    // Owner passkey, stored directly.
    const { savePasskey } = await import("../passkeys");
    savePasskey(t.db, { id: "owner-key", publicKey: new Uint8Array([1]), counter: 0, transports: [], deviceType: "singleDevice", backedUp: false, nickname: "Owner Mac" });

    const alexPhone = new FakeAuthenticator(ORIGIN, "localhost");
    const { token } = createInvite(t.db, { displayName: "Alex" });
    await joinWithPasskey(token, "alex", alexPhone);

    const list = await (await passkeysRoute.GET()).json();
    expect(list.passkeys.map((p: { id: string }) => p.id)).toEqual([alexPhone.id]);

    const ctx = (id: string) => ({ params: Promise.resolve({ id }) }) as never;
    expect((await passkeyRoute.PATCH(post("/api/auth/passkeys/owner-key", { nickname: "Mine now" }, "PATCH"), ctx("owner-key"))).status).toBe(404);
    expect((await passkeyRoute.DELETE(post("/api/auth/passkeys/owner-key", undefined, "DELETE"), ctx("owner-key"))).status).toBe(404);
    expect(t.db.select().from(webauthnCredentials).all().map((c) => c.id).sort()).toEqual([alexPhone.id, "owner-key"].sort());

    // Passkey-only: deleting the only passkey would lock Alex out.
    const last = await passkeyRoute.DELETE(post(`/api/auth/passkeys/${alexPhone.id}`, undefined, "DELETE"), ctx(alexPhone.id));
    expect(last.status).toBe(409);
    expect((await passkeyRoute.PATCH(post(`/api/auth/passkeys/${alexPhone.id}`, { nickname: "Phone" }, "PATCH"), ctx(alexPhone.id))).status).toBe(200);
  });
});

describe("own password in Settings", () => {
  it("a passkey-only member sets a password and can then sign in with it", async () => {
    const device = new FakeAuthenticator(ORIGIN, "localhost");
    const { token } = createInvite(t.db, { displayName: "Alex" });
    await joinWithPasskey(token, "alex", device);
    const NEW = "brand new member password";
    expect(await changePasswordAction({ ok: false }, form({ newPassword: NEW, confirmPassword: NEW }))).toMatchObject({ ok: true, message: "Password set." });
    // From now on the current password is required.
    expect(await changePasswordAction({ ok: false }, form({ newPassword: NEW + "!", confirmPassword: NEW + "!" }))).toMatchObject({
      ok: false,
      fieldErrors: { currentPassword: expect.any(String) },
    });
    newBrowser();
    expect(await signInWithPassword("alex", NEW)).toEqual({ redirect: "/inventory" });
  });

  it("the owner's change signs out the owner's other devices only", async () => {
    const { token } = createInvite(t.db, { displayName: "Alex" });
    await joinWithPassword(token, "alex");
    const memberToken = state.cookies.get(sessionCookieName())!;
    newBrowser();
    await signInWithPassword("", OWNER_PASSWORD);
    const otherOwnerToken = state.cookies.get(sessionCookieName())!;
    newBrowser();
    await signInWithPassword("", OWNER_PASSWORD);
    const thisOwnerToken = state.cookies.get(sessionCookieName())!;

    const NEW = "a different owner password";
    expect(
      await changePasswordAction({ ok: false }, form({ currentPassword: OWNER_PASSWORD, newPassword: NEW, confirmPassword: NEW })),
    ).toMatchObject({ ok: true });
    expect(validateSessionToken(t.db, thisOwnerToken)?.actor).toEqual({ kind: "owner" });
    expect(validateSessionToken(t.db, otherOwnerToken)).toBeNull();
    expect(validateSessionToken(t.db, memberToken)?.actor).toMatchObject({ kind: "member" });
    newBrowser("198.51.100.99");
    expect(await signInWithPassword("", NEW)).toMatchObject({ redirect: expect.any(String) });
  });
});

describe("sign-in throttling is per account", () => {
  async function joinAlex() {
    const { token } = createInvite(t.db, { displayName: "Alex" });
    expect((await joinWithPassword(token, "alex")).status).toBe(200);
  }

  it("a member's own successes never reset failures against the owner's password", async () => {
    await joinAlex();
    newBrowser("192.0.2.80");
    // Five guesses at the owner's password (Name blank), each followed by the member's own correct
    // sign-in from the same IP, which used to clear them.
    for (let i = 0; i < 5; i++) {
      expect(await signInWithPassword("", `guess ${i} long enough`)).toMatchObject({ error: "That password didn't work." });
      expect(await signInWithPassword("alex", MEMBER_PASSWORD)).toMatchObject({ redirect: expect.any(String) });
    }
    // The owner's account is now locked for this IP, even with the right password.
    expect(await signInWithPassword("", OWNER_PASSWORD)).toMatchObject({ error: expect.stringMatching(/^Too many attempts/) });
    // The member's own account is unaffected.
    expect(await signInWithPassword("alex", MEMBER_PASSWORD)).toMatchObject({ redirect: expect.any(String) });
  });

  it("a member's password change doesn't reset owner failures either", async () => {
    await joinAlex();
    setIp("192.0.2.81");
    for (let i = 0; i < 5; i++) await signInWithPassword("", `owner guess ${i} long enough`);
    // Still signed in as Alex (failed sign-ins keep the session): change Alex's own password.
    expect(currentActor()).toMatchObject({ kind: "member" });
    const NEW = "alex has a new password now";
    expect(
      await changePasswordAction({ ok: false }, form({ currentPassword: MEMBER_PASSWORD, newPassword: NEW, confirmPassword: NEW })),
    ).toMatchObject({ ok: true });
    expect(await signInWithPassword("", OWNER_PASSWORD)).toMatchObject({ error: expect.stringMatching(/^Too many attempts/) });
  });

  it("a member's known device is no exemption from the global cap for the owner's password", async () => {
    await joinAlex(); // this browser is now Alex's known device
    const { recordAttempt, DEFAULT_RATE_LIMIT, ownerAttemptTarget } = await import("../rate-limit");
    for (let i = 0; i < DEFAULT_RATE_LIMIT.globalMaxFailures; i++) {
      recordAttempt(t.db, { ip: `10.9.${Math.floor(i / 200)}.${i % 200}`, kind: "password", target: ownerAttemptTarget(), success: false });
    }
    setIp("192.0.2.82");
    expect(await signInWithPassword("", OWNER_PASSWORD)).toMatchObject({ error: expect.stringMatching(/^Too many attempts/) });
    // On the owner's own known device the owner still gets in during a flood.
    newBrowser("192.0.2.83");
    const { rememberDevice } = await import("../known-device");
    const { knownDeviceCookieName } = await import("../cookies");
    state.cookies.set(knownDeviceCookieName(), rememberDevice(t.db, { memberId: null }));
    expect(await signInWithPassword("", OWNER_PASSWORD)).toMatchObject({ redirect: expect.any(String) });
  });

  it("one person's typos and invite probing don't block anybody else's sign-in", async () => {
    await joinAlex();
    const ownerLaptop = new FakeAuthenticator(ORIGIN, "localhost");
    newBrowser("192.0.2.90");
    await signInWithPassword("", OWNER_PASSWORD);
    const regOpts = await (await regOptions.POST(post("/api/auth/passkey/register/options"))).json();
    expect((await regVerify.POST(post("/api/auth/passkey/register/verify", { response: ownerLaptop.register(regOpts) }))).status).toBe(201);

    newBrowser("192.0.2.91"); // the household's shared IP
    for (let i = 0; i < 6; i++) await signInWithPassword("alex", `typo ${i} long enough`);
    for (let i = 0; i < JOIN_RATE_LIMIT.perIpMaxFailures; i++) {
      expect((await joinWithPassword(`${"C".repeat(42)}${i}`, "bob")).status).toBe(404);
    }
    expect(await signInWithPassword("alex", MEMBER_PASSWORD)).toMatchObject({ error: expect.stringMatching(/^Too many attempts/) });
    // The owner's passkey and password still work from the same IP.
    expect((await signInWithPasskey(ownerLaptop)).status).toBe(200);
    newBrowser("192.0.2.91");
    expect(await signInWithPassword("", OWNER_PASSWORD)).toMatchObject({ redirect: expect.any(String) });
    // And a real invitee on that IP isn't blocked by the password typos (only by join failures).
    newBrowser("192.0.2.92");
    for (let i = 0; i < 6; i++) await signInWithPassword("", `owner typo ${i} long enough`);
    const { token } = createInvite(t.db, { displayName: "Sam" });
    expect((await joinWithPassword(token, "sam")).status).toBe(200);
  });

  it("a failed sign-in hands the typed Name back, so the form keeps it", async () => {
    expect(await signInWithPassword("  Alex ", "wrong wrong wrong")).toEqual({ error: "That name and password didn't match.", name: "Alex" });
    expect(await signInWithPassword("", "wrong wrong wrong")).toEqual({ error: "That password didn't work.", name: "" });
  });
});

describe("joining with a passkey on the join page", () => {
  it("the join challenge cookie reaches /api/auth/join/complete", async () => {
    const { token } = createInvite(t.db, { displayName: "Alex" });
    const res = await joinOptions.POST(post("/api/auth/join/options", { token, loginName: "alex" }));
    expect(res.status).toBe(200);
    const { joinChallengeCookieName } = await import("../cookies");
    const path = state.cookiePaths.get(joinChallengeCookieName());
    expect(path).toBeDefined();
    expect("/api/auth/join/complete".startsWith(`${path}/`)).toBe(true);
  });

  it("refuses before the passkey ceremony when the invite's name is taken", async () => {
    const { token } = createInvite(t.db, { displayName: "Alex" });
    // The owner later calls themself Alex: the invite can't be used under that name any more.
    const { setOwnerDisplayName } = await import("@/lib/inventory/settings");
    setOwnerDisplayName(t.db, "alex");
    const res = await joinOptions.POST(post("/api/auth/join/options", { token, loginName: "alex" }));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ field: "displayName" });
  });
});
