// Owner account recovery: links made by the server command (ops/docker/recover-owner.mjs, imported
// here and also run as a real command), checked and used by src/lib/auth/recovery.ts, and the public
// /recover Server Action with Next's request APIs mocked (origin, throttling, session revocation).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/client";
import { knownDevices, loginAttempts, owner, ownerRecoveries, sessions, webauthnCredentials } from "@/db/schema/auth";
import { pushSubscriptions } from "@/db/schema/alerts";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";

const state = vi.hoisted(() => ({
  db: undefined as unknown as Db,
  headers: new Headers(),
  cookies: new Map<string, string>(),
}));

vi.mock("@/db/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/db/client")>()),
  getDb: () => state.db,
}));
vi.mock("next/headers", () => ({
  headers: async () => state.headers,
  cookies: async () => ({
    get: (name: string) => (state.cookies.has(name) ? { name, value: state.cookies.get(name) } : undefined),
    set: (name: string, value: string) => void state.cookies.set(name, value),
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { url });
  },
}));

const script = await import("../../../../ops/docker/recover-owner.mjs");
const { completeRecovery } = await import("@/app/recover/actions");
const { completeOwnerRecovery, findUsableRecovery, INVALID_RECOVERY_MESSAGE, lastOwnerRecovery, RECOVER_RATE_LIMIT, RECOVERY_TTL_MS } =
  await import("../recovery");
const { createOwner, getOwner } = await import("../owner");
const { createSession, validateSessionToken } = await import("../session-store");
const { rememberDevice } = await import("../known-device");
const { savePasskey } = await import("../passkeys");
const { hashPassword, verifyPassword } = await import("../password");
const { sessionCookieName } = await import("../cookies");
const { recordAttempt } = await import("../rate-limit");
const { hashToken } = await import("../tokens");

type Sqlite = TestDb["sqlite"];

const APP = "http://localhost:3000";
const NEW_PASSWORD = "a brand new owner password";
const T0 = new Date("2026-12-13T12:00:00Z");

let sqlite: Sqlite;

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

function issue(at: Date = T0): string {
  return script.issueOwnerRecovery(sqlite, { now: at.getTime() }).token;
}

function addPasskey(id: string, memberId: number | null) {
  savePasskey(state.db, {
    id,
    publicKey: new Uint8Array([1, 2, 3]),
    counter: 0,
    transports: [],
    deviceType: "multiDevice",
    backedUp: true,
    nickname: id,
    memberId,
  } as Parameters<typeof savePasskey>[1]);
}

// The full schema (real migrations): recovery also touches push_subscriptions (alerts).
let handle: TestDb;
afterEach(() => handle?.close());

beforeEach(async () => {
  handle = openTestDb();
  state.db = handle.db;
  sqlite = handle.sqlite;
  state.headers = new Headers({ origin: APP, "x-forwarded-for": "198.51.100.7", "user-agent": "test" });
  state.cookies = new Map();
});

describe("issuing a link on the server (ops/docker/recover-owner.mjs)", () => {
  it("refuses before there is an owner, and names /setup instead", () => {
    expect(script.recoveryProblem(sqlite)).toMatch(/no owner account yet/);
    expect(() => script.issueOwnerRecovery(sqlite)).toThrow(/setup/);
  });

  it("stores only the token's SHA-256, valid for 30 minutes, and agrees with the app's TTL", async () => {
    createOwner(state.db, { passwordHash: await hashPassword("the old owner password") });
    const { token, expiresAt } = script.issueOwnerRecovery(sqlite, { now: T0.getTime() });
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(script.RECOVERY_TTL_MS).toBe(RECOVERY_TTL_MS);
    expect(expiresAt).toBe(T0.getTime() + RECOVERY_TTL_MS);
    const rows = state.db.select().from(ownerRecoveries).all();
    expect(rows).toEqual([expect.objectContaining({ tokenHash: hashToken(token), usedAt: null, revokedAt: null })]);
    expect(JSON.stringify(rows)).not.toContain(token);
    expect(script.recoveryUrl("https://spoolroom.example.com/", token)).toEqual({ url: `https://spoolroom.example.com/recover/${token}`, hasOrigin: true });
    expect(script.recoveryUrl(undefined, token).hasOrigin).toBe(false);
  });

  it("a new link revokes the older unused one; --cancel revokes every unused one", async () => {
    createOwner(state.db, { passwordHash: "$argon2id$x" });
    const first = issue(T0);
    const second = issue(new Date(T0.getTime() + 60_000));
    const at = new Date(T0.getTime() + 2 * 60_000);
    expect(findUsableRecovery(state.db, first, at)).toBeNull();
    expect(findUsableRecovery(state.db, second, at)).not.toBeNull();
    expect(script.cancelOwnerRecoveries(sqlite, { now: at.getTime() })).toBe(1);
    expect(findUsableRecovery(state.db, second, at)).toBeNull();
  });
});

describe("checking and using a link", () => {
  beforeEach(async () => {
    createOwner(state.db, { passwordHash: await hashPassword("the old owner password") });
  });

  it("works until it expires, never after", () => {
    const token = issue();
    expect(findUsableRecovery(state.db, token, new Date(T0.getTime() + RECOVERY_TTL_MS - 1))).not.toBeNull();
    expect(findUsableRecovery(state.db, token, new Date(T0.getTime() + RECOVERY_TTL_MS))).toBeNull();
    const result = completeOwnerRecovery(state.db, {
      token,
      passwordHash: "$argon2id$new",
      removePasskeys: false,
      now: new Date(T0.getTime() + RECOVERY_TTL_MS + 1),
    });
    expect(result).toEqual({ ok: false, reason: "invalid_link" });
    expect(getOwner(state.db)?.passwordHash).not.toBe("$argon2id$new");
  });

  it("refuses unknown and malformed tokens", () => {
    issue();
    for (const t of ["", "short", "x".repeat(43), "x".repeat(44), null, 42, `${"a".repeat(42)}!`]) {
      expect(findUsableRecovery(state.db, t, T0)).toBeNull();
    }
  });

  it("sets the password, signs every owner session out, forgets the owner's devices, keeps members' and works once", async () => {
    const token = issue();
    sqlite
      .prepare("insert into household_members (id, display_name, login_name, webauthn_user_id, created_at) values (7, ?, ?, ?, ?)")
      .run("Alex", "alex", "member-handle", T0.getTime());
    const ownerA = createSession(state.db).token;
    const ownerB = createSession(state.db).token;
    const member = createSession(state.db, { actor: { kind: "member", memberId: 7, displayName: "Alex" } }).token;
    rememberDevice(state.db, { memberId: null });
    rememberDevice(state.db, { memberId: 7 });
    addPasskey("owner-key", null);
    addPasskey("member-key", 7);

    const at = new Date(T0.getTime() + 5 * 60_000);
    const passwordHash = await hashPassword(NEW_PASSWORD);
    expect(completeOwnerRecovery(state.db, { token, passwordHash, removePasskeys: false, now: at })).toEqual({ ok: true, passkeysRemoved: 0 });

    expect(await verifyPassword(getOwner(state.db)!.passwordHash, NEW_PASSWORD)).toBe(true);
    expect(validateSessionToken(state.db, ownerA)).toBeNull();
    expect(validateSessionToken(state.db, ownerB)).toBeNull();
    expect(validateSessionToken(state.db, member)?.actor).toMatchObject({ kind: "member", memberId: 7 });
    expect(state.db.select({ memberId: knownDevices.memberId }).from(knownDevices).all()).toEqual([{ memberId: 7 }]);
    // Passkeys stay unless asked.
    expect(state.db.select({ id: webauthnCredentials.id }).from(webauthnCredentials).all()).toHaveLength(2);
    expect(lastOwnerRecovery(state.db)).toEqual({ usedAt: at, passkeysRemoved: 0 });
    expect(lastOwnerRecovery(state.db, { since: new Date(at.getTime() + 1) })).toBeNull();

    // Single use.
    expect(findUsableRecovery(state.db, token, at)).toBeNull();
    expect(completeOwnerRecovery(state.db, { token, passwordHash: "$argon2id$again", removePasskeys: false, now: at })).toEqual({
      ok: false,
      reason: "invalid_link",
    });
    expect(state.db.select({ hash: owner.passwordHash }).from(owner).get()?.hash).toBe(passwordHash);
  });

  it("deletes the owner's push subscriptions (a lost phone stops getting alerts) and keeps members'", () => {
    const token = issue();
    const sub = (endpoint: string, memberId: number | null) =>
      state.db.insert(pushSubscriptions).values({ endpoint, p256dh: "p", auth: "a", memberId }).run();
    sub("https://push.example.com/owner-phone", null);
    sub("https://push.example.com/owner-laptop", null);
    sub("https://push.example.com/member-phone", 7);
    expect(completeOwnerRecovery(state.db, { token, passwordHash: "$argon2id$new", removePasskeys: false, now: T0 }).ok).toBe(true);
    expect(state.db.select({ endpoint: pushSubscriptions.endpoint, memberId: pushSubscriptions.memberId }).from(pushSubscriptions).all()).toEqual([
      { endpoint: "https://push.example.com/member-phone", memberId: 7 },
    ]);
  });

  it("removes only the owner's passkeys when asked, and revokes any other unused link", () => {
    const token = issue();
    // A second open link (as if two were made at once): it must not survive the recovery.
    const other = "b".repeat(43);
    sqlite
      .prepare("insert into owner_recoveries (token_hash, created_at, expires_at) values (?, ?, ?)")
      .run(hashToken(other), T0.getTime(), T0.getTime() + RECOVERY_TTL_MS);
    addPasskey("owner-1", null);
    addPasskey("owner-2", null);
    addPasskey("member-key", 7);
    expect(completeOwnerRecovery(state.db, { token, passwordHash: "$argon2id$new", removePasskeys: true, now: T0 })).toEqual({
      ok: true,
      passkeysRemoved: 2,
    });
    expect(state.db.select({ id: webauthnCredentials.id }).from(webauthnCredentials).all()).toEqual([{ id: "member-key" }]);
    expect(findUsableRecovery(state.db, other, T0)).toBeNull();
    expect(lastOwnerRecovery(state.db)?.passkeysRemoved).toBe(2);
  });
});

describe("the /recover Server Action", () => {
  const initial = { error: null, fieldErrors: {} };
  const recoverForm = (token: string, extra: Record<string, string> = {}) =>
    form({ token, password: NEW_PASSWORD, confirm: NEW_PASSWORD, ...extra });

  beforeEach(async () => {
    createOwner(state.db, { passwordHash: await hashPassword("the old owner password") });
  });

  it("uses the honest origin message and touches nothing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const token = issue(new Date());
    state.headers.set("origin", "https://evil.example");
    expect((await completeRecovery(initial, recoverForm(token))).error).toBe("This page was opened from an address SPOOLROOM isn't configured for.");
    expect(findUsableRecovery(state.db, token)).not.toBeNull();
    expect(state.db.select().from(loginAttempts).all()).toEqual([]);
    warn.mockRestore();
  });

  it("checks the password fields without counting an attempt", async () => {
    const token = issue(new Date());
    const short = await completeRecovery(initial, form({ token, password: "short", confirm: "short" }));
    expect(short.fieldErrors.password).toMatch(/at least 12/);
    const mismatch = await completeRecovery(initial, form({ token, password: NEW_PASSWORD, confirm: "something else entirely" }));
    expect(mismatch.fieldErrors.confirm).toBe("Passwords don't match.");
    expect(state.db.select().from(loginAttempts).all()).toEqual([]);
  });

  it("gives one generic answer for a bad link and throttles per IP, even for a then-valid link", async () => {
    for (let i = 0; i < RECOVER_RATE_LIMIT.perIpMaxFailures; i++) {
      expect(await completeRecovery(initial, recoverForm("x".repeat(43)))).toEqual({ error: INVALID_RECOVERY_MESSAGE, invalid: true, fieldErrors: {} });
    }
    const token = issue(new Date());
    expect((await completeRecovery(initial, recoverForm(token))).error).toMatch(/^Too many attempts/);
    expect(findUsableRecovery(state.db, token)).not.toBeNull();
    // Another IP is not blocked, and other kinds' failures never count here.
    for (let i = 0; i < 20; i++) recordAttempt(state.db, { ip: "198.51.100.9", kind: "password", success: false });
    state.headers.set("x-forwarded-for", "198.51.100.9");
    await expect(completeRecovery(initial, recoverForm(token))).rejects.toMatchObject({ url: "/setup/passkey?recovered=1" });
  });

  it("signs this browser in as the owner and every other owner session out", async () => {
    const elsewhere = createSession(state.db).token;
    rememberDevice(state.db, { memberId: null });
    addPasskey("lost-phone", null);
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    const token = issue(new Date());
    await expect(completeRecovery(initial, recoverForm(token, { removePasskeys: "on" }))).rejects.toMatchObject({
      url: "/setup/passkey?recovered=1",
    });
    log.mockRestore();
    expect(validateSessionToken(state.db, elsewhere)).toBeNull();
    const cookie = state.cookies.get(sessionCookieName());
    expect(validateSessionToken(state.db, cookie)?.actor).toEqual({ kind: "owner" });
    expect(state.db.select().from(sessions).all()).toHaveLength(1);
    // Only this browser is a known device now, and the lost passkey is gone.
    expect(state.db.select().from(knownDevices).all()).toHaveLength(1);
    expect(state.db.select().from(webauthnCredentials).all()).toEqual([]);
    expect(await verifyPassword(getOwner(state.db)!.passwordHash, NEW_PASSWORD)).toBe(true);
    expect(state.db.select({ kind: loginAttempts.kind, success: loginAttempts.success }).from(loginAttempts).all()).toEqual([
      { kind: "recover", success: true },
    ]);
    // The link is used up.
    expect(await completeRecovery(initial, recoverForm(token))).toMatchObject({ invalid: true, error: INVALID_RECOVERY_MESSAGE });
  });
});

describe("the recover-owner command", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  async function fileDb() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spoolroom-recover-"));
    dirs.push(dir);
    const file = path.join(dir, "spoolroom.db");
    const { sqlite: s, db } = (await import("@/db/client")).openDatabase(file);
    const { generateSQLiteDrizzleJson, generateSQLiteMigration } = await import("drizzle-kit/api");
    const authSchema = await import("@/db/schema/auth");
    const ddl = await generateSQLiteMigration(await generateSQLiteDrizzleJson({}), await generateSQLiteDrizzleJson(authSchema as unknown as Record<string, unknown>));
    for (const stmt of ddl) s.exec(stmt);
    return { file, sqlite: s, db };
  }

  function run(file: string, args: string[] = []) {
    return spawnSync(process.execPath, [path.join(process.cwd(), "ops", "docker", "recover-owner.mjs"), ...args], {
      env: { ...process.env, DATABASE_PATH: file, APP_URL: "https://spoolroom.example.com" },
      encoding: "utf8",
      timeout: 30_000,
    });
  }

  it("prints a working link once while the app holds the database open, and --cancel revokes it", async () => {
    const { file, sqlite: s, db } = await fileDb();
    try {
      const before = run(file);
      expect(before.status).toBe(1);
      expect(before.stderr).toMatch(/no owner account yet/);

      createOwner(db, { passwordHash: "$argon2id$x" });
      const out = run(file);
      expect(out.status, out.stderr).toBe(0);
      const token = /https:\/\/spoolroom\.example\.com\/recover\/([A-Za-z0-9_-]{43})/.exec(out.stdout)?.[1];
      expect(token).toBeDefined();
      expect(findUsableRecovery(db, token)).not.toBeNull();

      const cancelled = run(file, ["--cancel"]);
      expect(cancelled.status).toBe(0);
      expect(cancelled.stdout).toMatch(/Cancelled 1 unused recovery link/);
      expect(findUsableRecovery(db, token)).toBeNull();
      expect(run(file, ["--nope"]).status).toBe(1);
    } finally {
      s.close();
    }
  });
});
