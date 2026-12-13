// The password and setup Server Actions with Next's request APIs mocked: proves the honest origin
// message, record-before-verify under concurrency, and the known-device exemption end to end.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/client";
import { knownDevices, loginAttempts } from "@/db/schema/auth";
import { createTestDb } from "./test-db";

const state = vi.hoisted(() => ({
  db: undefined as unknown as Db,
  headers: new Headers(),
  cookies: new Map<string, string>(),
  pendingVerifications: [] as ((ok: boolean) => void)[],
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
// argon2 replaced by a promise the test resolves, so attempts can be held "in flight".
vi.mock("@/lib/auth/password", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/password")>()),
  verifyPassword: () => new Promise<boolean>((resolve) => state.pendingVerifications.push(resolve)),
  verifyAgainstDummy: async () => false,
}));

const { passwordLogin } = await import("@/app/login/actions");
const { completeSetup } = await import("@/app/setup/actions");
const { createOwner } = await import("../owner");
const { rememberDevice } = await import("../known-device");
const { DEFAULT_RATE_LIMIT, recordAttempt } = await import("../rate-limit");
const { knownDeviceCookieName } = await import("../cookies");

const APP = "http://localhost:3000";

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

describe("password sign-in action", () => {
  beforeEach(async () => {
    state.db = (await createTestDb()).db;
    state.headers = new Headers({ origin: APP, "x-forwarded-for": "198.51.100.7", "user-agent": "test" });
    state.cookies = new Map();
    state.pendingVerifications = [];
    createOwner(state.db, { passwordHash: "$argon2id$irrelevant" });
  });

  it("says the address is wrong, not the password, for a foreign origin", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    state.headers.set("origin", "http://192.168.1.103:3000");
    expect(await passwordLogin({ error: null }, form({ password: "whatever password" }))).toEqual({
      error: "This page was opened from an address SPOOLROOM isn't configured for.",
    });
    expect(warn.mock.calls[0][0]).toContain('"http://192.168.1.103:3000"');
    warn.mockRestore();
  });

  it("records each attempt before awaiting argon2, so concurrent guesses can't exceed the per-IP limit", async () => {
    const inFlight = Array.from({ length: DEFAULT_RATE_LIMIT.perIpMaxFailures }, () =>
      passwordLogin({ error: null }, form({ password: "guess guess guess" })),
    );
    // Let the five actions reach their argon2 await.
    await vi.waitFor(() => expect(state.pendingVerifications).toHaveLength(DEFAULT_RATE_LIMIT.perIpMaxFailures));
    expect(state.db.select().from(loginAttempts).all()).toHaveLength(DEFAULT_RATE_LIMIT.perIpMaxFailures);

    // A sixth concurrent guess is refused before any of the first five has finished.
    const sixth = await passwordLogin({ error: null }, form({ password: "guess guess guess" }));
    expect(sixth.error).toMatch(/^Too many attempts/);
    expect(state.pendingVerifications).toHaveLength(DEFAULT_RATE_LIMIT.perIpMaxFailures);

    for (const resolve of state.pendingVerifications) resolve(false);
    for (const result of await Promise.all(inFlight)) expect(result).toMatchObject({ error: "That password didn't work." });
  });

  it("flips the pending row to success and remembers the device on a correct password", async () => {
    const pending = passwordLogin({ error: null }, form({ password: "correct horse battery", next: "/inventory" }));
    await vi.waitFor(() => expect(state.pendingVerifications).toHaveLength(1));
    expect(state.db.select().from(loginAttempts).get()?.success).toBe(false);
    state.pendingVerifications[0](true);
    // No passkey yet, so it redirects to the add-passkey offer.
    await expect(pending).rejects.toMatchObject({ url: "/setup/passkey?next=%2Finventory" });
    expect(state.db.select().from(loginAttempts).get()?.success).toBe(true);
    expect(state.cookies.get(knownDeviceCookieName())).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(state.db.select().from(knownDevices).all()).toHaveLength(1);
  });

  it("lets a known device through a global password-spraying lockout", async () => {
    for (let i = 0; i < DEFAULT_RATE_LIMIT.globalMaxFailures; i++) {
      recordAttempt(state.db, { ip: `10.9.0.${i}`, kind: "password", success: false });
    }
    // A stranger is locked out by the global cap...
    expect((await passwordLogin({ error: null }, form({ password: "correct horse battery" }))).error).toMatch(/^Too many attempts/);

    // ...the owner's known browser is not.
    state.cookies.set(knownDeviceCookieName(), rememberDevice(state.db));
    state.headers.set("x-forwarded-for", "198.51.100.8");
    const pending = passwordLogin({ error: null }, form({ password: "correct horse battery" }));
    await vi.waitFor(() => expect(state.pendingVerifications).toHaveLength(1));
    state.pendingVerifications[0](true);
    await expect(pending).rejects.toMatchObject({ url: "/setup/passkey?next=%2F" });
  });
});

describe("setup action", () => {
  beforeEach(async () => {
    state.db = (await createTestDb()).db;
    state.headers = new Headers({ origin: APP, "x-forwarded-for": "198.51.100.7" });
    state.cookies = new Map();
    vi.stubEnv("SETUP_TOKEN", "a".repeat(64));
  });

  const setupForm = (token: string) => form({ token, password: "a long enough password", confirm: "a long enough password" });

  it("uses the honest origin message", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    state.headers.set("origin", "https://evil.example");
    expect((await completeSetup({ error: null, fieldErrors: {} }, setupForm("x"))).error).toBe(
      "This page was opened from an address SPOOLROOM isn't configured for.",
    );
    warn.mockRestore();
  });

  it("records a wrong token as a failure and is not blocked by other IPs' failures", async () => {
    expect((await completeSetup({ error: null, fieldErrors: {} }, setupForm("wrong"))).fieldErrors.token).toBeDefined();
    expect(state.db.select().from(loginAttempts).all()).toEqual([expect.objectContaining({ kind: "setup", success: false })]);
    for (let i = 0; i < 100; i++) recordAttempt(state.db, { ip: `10.8.0.${i}`, kind: "setup", success: false });
    state.headers.set("x-forwarded-for", "198.51.100.9");
    await expect(completeSetup({ error: null, fieldErrors: {} }, setupForm("a".repeat(64)))).rejects.toMatchObject({
      url: "/setup/passkey?welcome=1",
    });
    expect(state.db.select().from(knownDevices).all()).toHaveLength(1);
  });
});
