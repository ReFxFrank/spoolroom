// The order read pipeline against a real migrated SQLite: settings, the hard monthly cap and the
// hourly limit shared with label photos, the shared lock, the spend log, matching and duplicates.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { labelPhotoCalls } from "@/db/schema/label-photo";
import { replaceCatalog } from "@/lib/catalog/store";
import * as fx from "@/lib/catalog/__tests__/catalog-fixtures";
import { createPurchase } from "@/lib/inventory/purchases";
import { setLabelPhotoSettings } from "@/lib/inventory/settings";
import { AsyncLock } from "@/lib/label-photo/cap";
import { worstCaseReservationCents } from "@/lib/label-photo/cost";
import { lastLabelPhotoError, logLabelPhotoCall, monthToDate } from "@/lib/label-photo/log";
import { readLabelPhoto } from "@/lib/label-photo/service";
import { bambuOutput, fakeClient, message, TEST_IMAGE } from "@/lib/label-photo/__tests__/helpers";
import { orderReservationCents } from "../cost";
import { readOrder } from "../service";
import type { OrderDocument } from "../parser";
import { bambuOrder, orderMessage } from "./helpers";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
  replaceCatalog(t.db, fx.ALL_TEST_RECORDS, { versions: fx.ALL_VERSIONS });
});
afterEach(() => t.close());

const DEC_12 = new Date("2026-12-12T15:00:00Z");
const now = () => DEC_12;
const rows = () => t.db.select().from(labelPhotoCalls).all();
const DOC: OrderDocument = { kind: "text", text: "Bambu Lab US Store order #US-TEST-1001 ... (a pasted email)" };
const RESERVE = orderReservationCents({ kind: "text", chars: DOC.kind === "text" ? DOC.text.length : 0 });

function spend(cents: number) {
  logLabelPhotoCall(t.db, { model: "claude-opus-5-5", inputTokens: 1, outputTokens: 1, estCostCents: cents, outcome: "ok" }, DEC_12);
}

describe("readOrder", () => {
  it("ok: header, matched lines, cost logged in the shared spend log, nothing else saved", async () => {
    const client = fakeClient(orderMessage(bambuOrder()));
    const r = await readOrder({ db: t.db, client, now }, DOC);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.result.header).toMatchObject({ vendor: "Bambu Lab US Store", orderNumber: "US-TEST-1001", totalCents: 13151 });
    expect(r.result.lines.map((l) => l.match.level)).toEqual(["high", "high", "none", "none"]);
    expect(r.result.lines[0].match.candidates[0]).toMatchObject({ kind: "catalog", makerCode: "99101" });
    expect(r.result.duplicate).toBeNull();
    expect(rows()).toEqual([expect.objectContaining({ outcome: "ok", errorCode: null, model: "claude-opus-5-5" })]);
    expect(monthToDate(t.db, DEC_12).spentCents).toBeCloseTo(r.result.estCostCents, 3);
    expect(client.calls).toHaveLength(1);
  });

  it("over the cap: refused before any call, logged at cost 0 as an order row", async () => {
    setLabelPhotoSettings(t.db, { enabled: "on", capDollars: "5" });
    spend(500 - RESERVE + 0.01);
    const client = fakeClient(orderMessage(bambuOrder()));
    const r = await readOrder({ db: t.db, client, now }, DOC);
    expect(r).toMatchObject({ ok: false, code: "over_cap" });
    if (!r.ok) expect(r.message).toMatch(/^Monthly limit reached — order imports and label reading are off until January 1\.$/);
    expect(client.calls).toHaveLength(0);
    expect(rows().at(-1)).toMatchObject({ outcome: "over_cap", estCostCents: 0, errorCode: "order_over_cap" });
  });

  it("exactly at the cap with this document's reservation: allowed", async () => {
    setLabelPhotoSettings(t.db, { enabled: "on", capDollars: "5" });
    spend(500 - RESERVE);
    const r = await readOrder({ db: t.db, client: fakeClient(orderMessage(bambuOrder())), now }, DOC);
    expect(r.ok).toBe(true);
  });

  it("the cap is shared both ways: order spend blocks label photos, label spend blocks orders", async () => {
    setLabelPhotoSettings(t.db, { enabled: "on", capDollars: "5" });
    // Four expensive order reads (150k in, 30k out: 60 + 60 cents each) use up $4.80 of the $5.
    const big = orderMessage(bambuOrder(), { usage: { input_tokens: 150_000, output_tokens: 30_000 } });
    for (let i = 0; i < 4; i++) expect((await readOrder({ db: t.db, client: fakeClient(big), now }, DOC)).ok).toBe(true);
    expect(monthToDate(t.db, DEC_12).spentCents).toBeCloseTo(480, 5);
    // A label read reserves ~26 cents: 480 + 26 > 500.
    expect(480 + worstCaseReservationCents()).toBeGreaterThan(500);
    const label = await readLabelPhoto({ db: t.db, client: fakeClient(message(bambuOutput())), now }, TEST_IMAGE);
    expect(label).toMatchObject({ ok: false, code: "over_cap" });

    // And the other way round, on a fresh month's worth: label reads leave too little for an order.
    t.db.delete(labelPhotoCalls).run();
    setLabelPhotoSettings(t.db, { enabled: "on", capDollars: "1" });
    spend(100 - RESERVE + 1);
    const order = await readOrder({ db: t.db, client: fakeClient(orderMessage(bambuOrder())), now }, DOC);
    expect(order).toMatchObject({ ok: false, code: "over_cap" });
  });

  it("the hourly limit counts label reads and order reads together", async () => {
    for (let i = 0; i < 20; i++) spend(0.1);
    const client = fakeClient(orderMessage(bambuOrder()));
    const r = await readOrder({ db: t.db, client, now }, DOC);
    expect(r).toMatchObject({ ok: false, code: "hourly_limit" });
    expect(client.calls).toHaveLength(0);
  });

  it("reads wait on the same lock as label photos (one at a time)", async () => {
    const lock = new AsyncLock();
    let release!: () => void;
    const held = lock.runExclusive(() => new Promise<void>((r) => (release = r)));
    const client = fakeClient(orderMessage(bambuOrder()));
    const pending = readOrder({ db: t.db, client, now, lock }, DOC);
    await Promise.resolve();
    expect(client.calls).toHaveLength(0);
    release();
    await held;
    expect((await pending).ok).toBe(true);
  });

  it("turned off in Settings / no key: refused without a call or a log row", async () => {
    setLabelPhotoSettings(t.db, { enabled: "", capDollars: "50" });
    expect(await readOrder({ db: t.db, client: fakeClient(orderMessage(bambuOrder())), now }, DOC)).toMatchObject({ ok: false, code: "disabled" });
    setLabelPhotoSettings(t.db, { enabled: "on", capDollars: "50" });
    expect(await readOrder({ db: t.db, client: null, now }, DOC)).toMatchObject({ ok: false, code: "not_configured" });
    expect(rows()).toEqual([]);
  });

  it("not an order, refusal, cut off: friendly answers, cost logged with order codes", async () => {
    const notOrder = await readOrder({ db: t.db, client: fakeClient(orderMessage(bambuOrder({ isOrderConfirmation: false, lines: [] }))), now }, DOC);
    expect(notOrder).toMatchObject({ ok: false, code: "not_an_order" });
    const refused = await readOrder({ db: t.db, client: fakeClient(orderMessage(null, { stop_reason: "refusal" })), now }, DOC);
    expect(refused).toMatchObject({ ok: false, code: "refused" });
    expect(lastLabelPhotoError(t.db)).toBe("Claude declined to read the last order.");
    const cut = await readOrder({ db: t.db, client: fakeClient(orderMessage(null, { stop_reason: "max_tokens", text: "{" })), now }, DOC);
    expect(cut).toMatchObject({ ok: false, code: "cut_off" });
    expect(rows().map((r) => [r.outcome, r.errorCode])).toEqual([
      ["ok", null],
      ["refusal", "order_refusal"],
      ["max_tokens", "order_max_tokens"],
    ]);
    expect(rows().every((r) => r.estCostCents > 0)).toBe(true);
  });

  it("a re-imported order number comes back with the duplicate", async () => {
    createPurchase(t.db, { vendor: "Bambu Lab US Store", orderNumber: "US-TEST-1001" });
    const r = await readOrder({ db: t.db, client: fakeClient(orderMessage(bambuOrder())), now }, DOC);
    expect(r.ok && r.result.duplicate).toMatchObject({ orderNumber: "US-TEST-1001", sameVendor: true, spoolCount: 0 });
  });
});
