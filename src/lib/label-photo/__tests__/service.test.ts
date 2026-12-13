// The read pipeline against a real migrated SQLite: settings, the hourly limit, the hard monthly
// cap (reservation, UTC month rollover, over_cap logging), the lock, and the spend log.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { labelPhotoCalls } from "@/db/schema/label-photo";
import { getLabelPhotoSettings, setLabelPhotoSettings } from "@/lib/inventory/settings";
import { replaceCatalog } from "@/lib/catalog/store";
import * as fx from "@/lib/catalog/__tests__/catalog-fixtures";
import { AsyncLock, checkCap, formatResetDay, monthWindowUtc } from "../cap";
import { worstCaseReservationCents } from "../cost";
import { callsInLastHour, logLabelPhotoCall, monthToDate } from "../log";
import { labelPhotoStatus, readLabelPhoto } from "../service";
import { bambuOutput, fakeClient, message, TEST_IMAGE } from "./helpers";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
});
afterEach(() => t.close());

const DEC_12 = new Date("2026-12-12T15:00:00Z");
const rows = () => t.db.select().from(labelPhotoCalls).all();

function spend(cents: number, at: Date, outcome: "ok" | "over_cap" = "ok") {
  logLabelPhotoCall(t.db, { model: "claude-opus-5-5", inputTokens: 1, outputTokens: 1, estCostCents: cents, outcome }, at);
}

describe("month window (UTC)", () => {
  it("is the calendar month in UTC", () => {
    expect(monthWindowUtc(DEC_12)).toEqual({ start: Date.UTC(2026, 11, 1), end: Date.UTC(2027, 0, 1) });
    // 23:30 on Nov 30 in New York is already December in UTC.
    expect(monthWindowUtc(new Date("2026-12-01T04:30:00Z")).start).toBe(Date.UTC(2026, 11, 1));
    expect(monthWindowUtc(new Date("2026-11-30T23:59:59.999Z")).end).toBe(Date.UTC(2026, 11, 1));
    expect(formatResetDay(Date.UTC(2027, 0, 1))).toBe("January 1");
  });

  it("month-to-date only sums this UTC month", () => {
    spend(100, new Date("2026-11-30T23:59:59.999Z"));
    spend(7.5, new Date("2026-12-01T00:00:00Z"));
    spend(2.5, DEC_12);
    spend(0, DEC_12, "over_cap");
    expect(monthToDate(t.db, DEC_12)).toEqual({ spentCents: 10, calls: 2 });
    expect(monthToDate(t.db, new Date("2026-11-15T00:00:00Z"))).toEqual({ spentCents: 100, calls: 1 });
  });

  it("checkCap allows only when spent + reservation fits", () => {
    expect(checkCap({ spentCents: 4975, reservationCents: 25, capCents: 5000, now: DEC_12 }).allowed).toBe(true);
    expect(checkCap({ spentCents: 4975.01, reservationCents: 25, capCents: 5000, now: DEC_12 })).toMatchObject({
      allowed: false,
      resetsAt: Date.UTC(2027, 0, 1),
    });
  });
});

describe("readLabelPhoto", () => {
  it("ok: returns normalized fields, logs the cost, saves nothing else", async () => {
    replaceCatalog(t.db, fx.ALL_TEST_RECORDS, { versions: fx.ALL_VERSIONS });
    const client = fakeClient(message(bambuOutput()));
    const r = await readLabelPhoto({ db: t.db, client, now: () => DEC_12 }, TEST_IMAGE);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.result.fields.brand).toEqual({ value: "Bambu Lab", confidence: 0.95 });
    expect(r.result.fields.hexOnLabel).toEqual({ value: null, confidence: 0 });
    expect(r.result.model).toBe("claude-opus-5-5");
    expect(r.result.estCostCents).toBeCloseTo(1.8, 4);
    expect(r.result.candidates[0]).toMatchObject({ kind: "catalog", makerCode: "99101", colorName: "Test Teal" });
    expect(rows()).toEqual([
      expect.objectContaining({ model: "claude-opus-5-5", inputTokens: 2500, outputTokens: 400, outcome: "ok", errorCode: null }),
    ]);
    expect(rows()[0].estCostCents).toBeCloseTo(1.8, 8);
  });

  it("disabled and not configured never call or log", async () => {
    const client = fakeClient(message(bambuOutput()));
    expect(await readLabelPhoto({ db: t.db, client: null }, TEST_IMAGE)).toMatchObject({ ok: false, code: "not_configured" });
    setLabelPhotoSettings(t.db, { enabled: "", capDollars: "50" });
    expect(await readLabelPhoto({ db: t.db, client }, TEST_IMAGE)).toMatchObject({ ok: false, code: "disabled" });
    expect(client.calls).toHaveLength(0);
    expect(rows()).toHaveLength(0);
  });

  it("refusal: friendly message, one call (no retry loop), cost logged", async () => {
    const client = fakeClient(message(null, { stop_reason: "refusal", usage: { output_tokens: 10 } }));
    const r = await readLabelPhoto({ db: t.db, client, now: () => DEC_12 }, TEST_IMAGE);
    expect(r).toEqual({ ok: false, code: "refused", message: expect.stringMatching(/^Couldn't read this label/) });
    expect(client.calls).toHaveLength(1);
    expect(rows()).toEqual([expect.objectContaining({ outcome: "refusal", errorCode: "refusal", outputTokens: 10 })]);
    expect(rows()[0].estCostCents).toBeGreaterThan(0);
  });

  it("max_tokens and unreadable answers are logged with their cost", async () => {
    expect(
      await readLabelPhoto({ db: t.db, client: fakeClient(message(null, { stop_reason: "max_tokens" })), now: () => DEC_12 }, TEST_IMAGE),
    ).toMatchObject({ ok: false, code: "cut_off" });
    await readLabelPhoto({ db: t.db, client: fakeClient(message(null, { text: "nope" })), now: () => DEC_12 }, TEST_IMAGE);
    expect(rows().map((r) => [r.outcome, r.errorCode])).toEqual([
      ["max_tokens", "max_tokens"],
      ["error", "unreadable"],
    ]);
    expect(rows().every((r) => r.estCostCents > 0)).toBe(true);
  });

  it("an API error is logged as an error with no cost", async () => {
    const { RateLimitError } = await import("@anthropic-ai/sdk");
    const client = fakeClient(new RateLimitError(429, { type: "error" }, "x", new Headers()));
    expect(await readLabelPhoto({ db: t.db, client, now: () => DEC_12 }, TEST_IMAGE)).toMatchObject({ ok: false, code: "rate_limited" });
    expect(rows()).toEqual([expect.objectContaining({ outcome: "error", errorCode: "rate_limit", estCostCents: 0 })]);
    expect(labelPhotoStatus(t.db, true, DEC_12).lastError).toMatch(/rate limit/);
  });

  it("a timeout (Anthropic may have run the read) is logged at one worst-case read, never 0", async () => {
    const { APIConnectionTimeoutError } = await import("@anthropic-ai/sdk");
    const client = fakeClient(new APIConnectionTimeoutError());
    expect(await readLabelPhoto({ db: t.db, client, now: () => DEC_12 }, TEST_IMAGE)).toMatchObject({ ok: false, code: "api_error" });
    expect(rows()).toEqual([expect.objectContaining({ outcome: "error", errorCode: "timeout" })]);
    expect(rows()[0].estCostCents).toBeCloseTo(worstCaseReservationCents(), 6);
    expect(labelPhotoStatus(t.db, true, DEC_12).spentCents).toBeGreaterThan(0);
  });

  it("an error mid-stream or a dropped connection counts as possibly billed; a definite refusal by the API doesn't", async () => {
    const { APIConnectionError, APIError, BadRequestError, OverloadedError } = await import("@anthropic-ai/sdk");
    const errors = [
      new APIError(undefined, { type: "error", error: { type: "overloaded_error" } }, undefined, new Headers()),
      new APIConnectionError({ message: "reset" }),
      new APIError(500, { type: "error" }, "x", new Headers()),
      new BadRequestError(400, { type: "error" }, "x", new Headers()),
      new OverloadedError(529, { type: "error" }, "x", new Headers()),
    ];
    for (const e of errors) await readLabelPhoto({ db: t.db, client: fakeClient(e), now: () => DEC_12 }, TEST_IMAGE);
    const worst = worstCaseReservationCents();
    expect(rows().map((r) => [r.errorCode, r.estCostCents === worst ? "worst" : r.estCostCents])).toEqual([
      ["stream_error", "worst"],
      ["connection", "worst"],
      ["http_500", "worst"],
      ["bad_request", 0],
      ["overloaded", 0],
    ]);
  });

  it("the reservation blocks a call that could cross the cap; over_cap is logged at cost 0", async () => {
    expect(getLabelPhotoSettings(t.db).capCents).toBe(5000);
    spend(5000 - worstCaseReservationCents() + 0.01, DEC_12);
    const client = fakeClient(message(bambuOutput()));
    const r = await readLabelPhoto({ db: t.db, client, now: () => DEC_12 }, TEST_IMAGE);
    expect(r).toEqual({ ok: false, code: "over_cap", message: "Monthly limit reached — label reading is off until January 1." });
    expect(client.calls).toHaveLength(0);
    expect(rows().at(-1)).toMatchObject({ outcome: "over_cap", estCostCents: 0, inputTokens: 0, outputTokens: 0 });
  });

  it("just under the reservation still runs", async () => {
    spend(5000 - worstCaseReservationCents() - 0.01, DEC_12);
    const r = await readLabelPhoto({ db: t.db, client: fakeClient(message(bambuOutput())), now: () => DEC_12 }, TEST_IMAGE);
    expect(r.ok).toBe(true);
  });

  it("rolls over on the 1st (UTC): last month's spend no longer counts", async () => {
    spend(5000, new Date("2026-11-30T23:00:00Z"));
    const client = fakeClient(message(bambuOutput()));
    const late = await readLabelPhoto({ db: t.db, client, now: () => new Date("2026-11-30T23:59:00Z") }, TEST_IMAGE);
    expect(late).toMatchObject({ ok: false, code: "over_cap", message: expect.stringContaining("December 1") });
    const next = await readLabelPhoto({ db: t.db, client, now: () => new Date("2026-12-01T00:00:00Z") }, TEST_IMAGE);
    expect(next.ok).toBe(true);
    expect(client.calls).toHaveLength(1);
  });

  it("a raised cap takes effect at once", async () => {
    spend(4990, DEC_12);
    const client = fakeClient(message(bambuOutput()));
    expect((await readLabelPhoto({ db: t.db, client, now: () => DEC_12 }, TEST_IMAGE)).ok).toBe(false);
    setLabelPhotoSettings(t.db, { enabled: "on", capDollars: "$60" });
    expect((await readLabelPhoto({ db: t.db, client, now: () => DEC_12 }, TEST_IMAGE)).ok).toBe(true);
  });

  it("20 calls per hour, then hourly_limit without calling", async () => {
    for (let i = 0; i < 20; i++) spend(0.5, new Date(DEC_12.getTime() - i * 60_000));
    spend(0, DEC_12, "over_cap"); // cap refusals don't count
    expect(callsInLastHour(t.db, DEC_12)).toBe(20);
    const client = fakeClient(message(bambuOutput()));
    expect(await readLabelPhoto({ db: t.db, client, now: () => DEC_12 }, TEST_IMAGE)).toMatchObject({ ok: false, code: "hourly_limit" });
    expect(client.calls).toHaveLength(0);
    const later = new Date(DEC_12.getTime() + 61 * 60_000);
    expect((await readLabelPhoto({ db: t.db, client, now: () => later }, TEST_IMAGE)).ok).toBe(true);
  });

  it("the lock serializes calls: the second sees the first's cost and is refused by the cap", async () => {
    const reservation = worstCaseReservationCents();
    // Room for exactly one call's reservation.
    spend(5000 - reservation - 1, DEC_12);
    const lock = new AsyncLock();
    let release!: () => void;
    let started = 0;
    const gate = new Promise<void>((r) => (release = r));
    // The first answer costs 2 cents (a huge input), which leaves no room for a second reservation.
    const client = fakeClient(async () => {
      started++;
      await gate;
      return message(bambuOutput(), { usage: { input_tokens: 5000, output_tokens: 0 } });
    });
    const deps = { db: t.db, client, now: () => DEC_12, lock };
    const first = readLabelPhoto(deps, TEST_IMAGE);
    const second = readLabelPhoto(deps, TEST_IMAGE);
    await new Promise((r) => setTimeout(r, 10));
    expect(lock.busy).toBe(true);
    expect(started).toBe(1); // the second waits for the lock instead of passing the check too
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(a.ok).toBe(true);
    expect(b).toMatchObject({ ok: false, code: "over_cap" });
    expect(client.calls).toHaveLength(1);
    expect(lock.busy).toBe(false);
  });
});

describe("AsyncLock", () => {
  it("runs holders one at a time in order and releases after a throw", async () => {
    const lock = new AsyncLock();
    const log: string[] = [];
    const job = (name: string, ms: number) =>
      lock.runExclusive(async () => {
        log.push(`${name}+`);
        await new Promise((r) => setTimeout(r, ms));
        log.push(`${name}-`);
      });
    const failing = () =>
      lock.runExclusive(async () => {
        log.push("x+");
        throw new Error("x");
      });
    const results = await Promise.allSettled([job("a", 15), job("b", 1), failing(), job("c", 1)]);
    expect(log).toEqual(["a+", "a-", "b+", "b-", "x+", "c+", "c-"]);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled", "rejected", "fulfilled"]);
    expect(lock.busy).toBe(false);
  });
});

describe("labelPhotoStatus", () => {
  it("reports configured, enabled, cap, month-to-date spend and reset time", () => {
    spend(12.345, DEC_12);
    expect(labelPhotoStatus(t.db, false, DEC_12)).toEqual({
      configured: false,
      enabled: true,
      capCents: 5000,
      spentCents: 12.345,
      calls: 1,
      resetsAt: Date.UTC(2027, 0, 1),
      lastError: null,
    });
  });
});
