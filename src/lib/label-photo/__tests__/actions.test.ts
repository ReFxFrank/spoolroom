// Label photo Server Actions and POST /api/label-photo against a real migrated SQLite, session
// and Next cache mocked. The "API" is the test-mode fake (SPOOLROOM_LABEL_PARSE_FAKE) or an
// injected fake client: no test ever calls Claude.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/client";
import { labelPhotoCalls } from "@/db/schema/label-photo";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { AsyncLock } from "../cap";
import type { BetaMessage } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { bambuOutput, fakeClient, jpegBytes, message, pngBytes } from "./helpers";

const state = vi.hoisted(() => ({ db: undefined as unknown as Db, sessionChecks: 0, signedIn: true }));

vi.mock("@/db/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/db/client")>()),
  getDb: () => state.db,
}));
vi.mock("@/lib/auth/session", () => ({
  requireSession: async () => {
    state.sessionChecks++;
    if (!state.signedIn) throw new Error("NEXT_REDIRECT /login");
    return { id: "test-session" };
  },
  // Settings changes are owner-only (members may read labels); the owner-only gate itself is
  // proved against real sessions in src/lib/auth/__tests__/owner-only.test.ts.
  requireOwner: async () => {
    state.sessionChecks++;
    if (!state.signedIn) throw new Error("NEXT_REDIRECT /login");
    return { id: "test-session", actor: { kind: "owner" } };
  },
  getSession: async () => {
    state.sessionChecks++;
    return state.signedIn ? { id: "test-session" } : null;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, refresh: () => {} }));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => {},
}));

const { labelPhotoStatusAction, updateLabelPhotoSettingsAction } = await import("../actions");
const { POST } = await import("@/app/api/label-photo/route");
const { handleLabelPhotoUpload } = await import("../upload");
const { getLabelClient } = await import("../client");
const { readLabelPhoto } = await import("../service");

let t: TestDb;
let dir: string;
const savedEnv = { fake: process.env.SPOOLROOM_LABEL_PARSE_FAKE, key: process.env.ANTHROPIC_API_KEY, appUrl: process.env.APP_URL };
const ORIGIN = "http://localhost:3000";

beforeEach(() => {
  t = openTestDb();
  state.db = t.db;
  state.sessionChecks = 0;
  state.signedIn = true;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "spoolroom-label-actions-"));
  fs.writeFileSync(path.join(dir, "default.json"), JSON.stringify(bambuOutput()));
  process.env.SPOOLROOM_LABEL_PARSE_FAKE = dir;
  process.env.APP_URL = ORIGIN;
  delete process.env.ANTHROPIC_API_KEY;
});
afterEach(() => {
  t.close();
  fs.rmSync(dir, { recursive: true, force: true });
  if (savedEnv.fake === undefined) delete process.env.SPOOLROOM_LABEL_PARSE_FAKE;
  else process.env.SPOOLROOM_LABEL_PARSE_FAKE = savedEnv.fake;
  if (savedEnv.key === undefined) delete process.env.ANTHROPIC_API_KEY;
  else process.env.ANTHROPIC_API_KEY = savedEnv.key;
  if (savedEnv.appUrl === undefined) delete process.env.APP_URL;
  else process.env.APP_URL = savedEnv.appUrl;
});

function photo(bytes: Uint8Array = jpegBytes(), type = "image/jpeg"): FormData {
  const fd = new FormData();
  fd.set("image", new File([bytes as Uint8Array<ArrayBuffer>], "label.jpg", { type }));
  return fd;
}

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, val] of Object.entries(fields)) fd.set(k, val);
  return fd;
}

const calls = () => t.db.select().from(labelPhotoCalls).all();

function upload(body: FormData | string, origin: string | null = ORIGIN): Request {
  const headers = new Headers();
  if (origin) headers.set("origin", origin);
  return new Request(`${ORIGIN}/api/label-photo`, { method: "POST", body, headers });
}

/** POST /api/label-photo as the browser sends it. */
async function parseLabelPhoto(fd: FormData) {
  const res = await POST(upload(fd));
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toBe("no-store");
  return (await res.json()) as import("../types").ParseLabelPhotoResponse;
}

describe("requireSession", () => {
  it("every action and the upload route check the session first and do nothing when signed out", async () => {
    state.signedIn = false;
    const res = await POST(upload(photo()));
    expect(res.status).toBe(401);
    await expect(labelPhotoStatusAction()).rejects.toThrow(/NEXT_REDIRECT/);
    await expect(updateLabelPhotoSettingsAction({ ok: false }, form({ enabled: "", capDollars: "5" }))).rejects.toThrow(/NEXT_REDIRECT/);
    expect(state.sessionChecks).toBe(3);
    expect(calls()).toEqual([]);
    state.signedIn = true;
    expect((await labelPhotoStatusAction()).enabled).toBe(true);
  });
});

describe("POST /api/label-photo", () => {
  it("refuses a foreign or missing Origin before anything else", async () => {
    expect((await POST(upload(photo(), "https://evil.example"))).status).toBe(403);
    expect((await POST(upload(photo(), null))).status).toBe(403);
    expect(state.sessionChecks).toBe(0);
    expect(calls()).toEqual([]);
  });

  it("refuses a body that isn't a multipart form, or is too large, before reading it all", async () => {
    expect(await handleLabelPhotoUpload(upload("hello"), { db: t.db, client: getLabelClient() })).toMatchObject({ ok: false, code: "bad_image" });
    // Serialized first, as it arrives from the network (an in-memory FormData stream would keep
    // producing after the handler stops reading).
    const multipart = new Request(`${ORIGIN}/api/label-photo`, { method: "POST", body: photo(jpegBytes(4 * 1024 * 1024 + 64 * 1024)) });
    const big = new Request(`${ORIGIN}/api/label-photo`, {
      method: "POST",
      body: await multipart.arrayBuffer(),
      headers: { "content-type": multipart.headers.get("content-type") ?? "" },
    });
    expect(await handleLabelPhotoUpload(big, { db: t.db, client: getLabelClient() })).toMatchObject({ ok: false, code: "too_large" });
    expect(calls()).toEqual([]);
  });

  it("one read at a time: a second upload while one runs is refused, not queued", async () => {
    let finish!: (m: BetaMessage) => void;
    const slow = fakeClient(() => new Promise<BetaMessage>((resolve) => (finish = resolve)));
    const lock = new AsyncLock();
    const deps = { db: t.db, client: slow, lock };
    // Both start together: neither has entered the lock when the other checks.
    const both = Promise.all([handleLabelPhotoUpload(upload(photo()), deps), handleLabelPhotoUpload(upload(photo()), deps)]);
    await vi.waitFor(() => expect(slow.calls).toHaveLength(1));
    finish(message(bambuOutput()));
    const results = await both;
    expect(results.map((r) => (r.ok ? "ok" : r.code)).sort()).toEqual(["ok", "rate_limited"]);
    expect(slow.calls).toHaveLength(1);
    expect(calls()).toHaveLength(1);
    expect(lock.busy).toBe(false);
  });

  it("a read already in the lock (e.g. a cancelled one still finishing) refuses new uploads", async () => {
    let finish!: (m: BetaMessage) => void;
    const lock = new AsyncLock();
    const slow = fakeClient(() => new Promise<BetaMessage>((resolve) => (finish = resolve)));
    const running = readLabelPhoto({ db: t.db, client: slow, lock }, { mediaType: "image/jpeg", base64: "" });
    expect(lock.busy).toBe(true);
    expect(await handleLabelPhotoUpload(upload(photo()), { db: t.db, client: slow, lock })).toMatchObject({ ok: false, code: "rate_limited" });
    await vi.waitFor(() => expect(slow.calls).toHaveLength(1));
    finish(message(bambuOutput()));
    await running;
    expect(lock.busy).toBe(false);
  });
});

describe("label reads through the route (fake mode)", () => {
  it("reads a photo (fake mode) and returns fields, candidates and cost; logs one call", async () => {
    const r = await parseLabelPhoto(photo());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.result.fields.brand).toEqual({ value: "Bambu Lab", confidence: 0.95 });
    expect(r.result.fields.makerCode.value).toBe("99101");
    expect(r.result.candidates).toEqual([]); // no catalog loaded in this test
    expect(r.result.model).toBe("claude-opus-5-5");
    expect(r.result.estCostCents).toBeGreaterThan(0);
    expect(calls()).toHaveLength(1);
    expect(state.sessionChecks).toBe(1);
  });

  it("refuses bad uploads before any call", async () => {
    expect(await parseLabelPhoto(new FormData())).toMatchObject({ ok: false, code: "bad_image" });
    expect(await parseLabelPhoto(photo(pngBytes(), "image/jpeg"))).toMatchObject({ ok: false, code: "bad_image" });
    expect(await parseLabelPhoto(photo(jpegBytes(4 * 1024 * 1024 + 1)))).toMatchObject({ ok: false, code: "too_large" });
    expect(calls()).toEqual([]);
  });

  it("not configured without a key (and without the fake)", async () => {
    delete process.env.SPOOLROOM_LABEL_PARSE_FAKE;
    expect(await parseLabelPhoto(photo())).toMatchObject({ ok: false, code: "not_configured" });
    expect((await labelPhotoStatusAction()).configured).toBe(false);
  });

  it("disabled in settings", async () => {
    await updateLabelPhotoSettingsAction({ ok: false }, form({ capDollars: "50" }));
    expect(await parseLabelPhoto(photo())).toMatchObject({ ok: false, code: "disabled" });
  });

  it("a refusal is a friendly message, not an error", async () => {
    fs.writeFileSync(path.join(dir, "default.json"), JSON.stringify({ stopReason: "refusal" }));
    expect(await parseLabelPhoto(photo())).toMatchObject({ ok: false, code: "refused", message: expect.stringMatching(/^Couldn't read this label/) });
  });
});

describe("labelPhotoStatusAction", () => {
  it("reports month-to-date spend and the cap", async () => {
    await parseLabelPhoto(photo());
    const s = await labelPhotoStatusAction();
    expect(s).toMatchObject({ configured: true, enabled: true, capCents: 5000, calls: 1, lastError: null });
    expect(s.spentCents).toBeGreaterThan(0);
    expect(new Date(s.resetsAt).getUTCDate()).toBe(1);
  });
});

describe("updateLabelPhotoSettingsAction", () => {
  it("saves on/off and the cap in dollars", async () => {
    expect(await updateLabelPhotoSettingsAction({ ok: false }, form({ enabled: "on", capDollars: "$25.50" }))).toEqual({
      ok: true,
      message: "Label photo settings saved",
    });
    expect(await labelPhotoStatusAction()).toMatchObject({ enabled: true, capCents: 2550 });
    await updateLabelPhotoSettingsAction({ ok: false }, form({ capDollars: "500" }));
    expect(await labelPhotoStatusAction()).toMatchObject({ enabled: false, capCents: 50000 });
  });

  it("refuses a cap outside $1 to $500 or not a number, keeping what was typed", async () => {
    for (const capDollars of ["0", "0.99", "501", "abc", "", "-5", "12,50"]) {
      const r = await updateLabelPhotoSettingsAction({ ok: false }, form({ enabled: "on", capDollars }));
      expect(r.ok, capDollars).toBe(false);
      expect(r.fieldErrors?.capDollars, capDollars).toBeTruthy();
      expect(r.values?.capDollars).toBe(capDollars);
    }
    expect((await labelPhotoStatusAction()).capCents).toBe(5000);
  });
});
