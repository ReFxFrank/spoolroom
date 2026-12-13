// The order upload (text, screenshots, PDF): validation, PDF limits, the busy lock, and the fake
// reader's production guard and hashing. Nothing is ever written to disk or the database here
// except the spend log row.
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { labelPhotoCalls } from "@/db/schema/label-photo";
import { AsyncLock } from "@/lib/label-photo/cap";
import { fakeClient, jpegBytes, pngBytes } from "@/lib/label-photo/__tests__/helpers";
import { createFakeOrderClient, documentHash, orderParseFakeDir, resetOrderFakeWarningForTests } from "../fake";
import { buildOrderRequest } from "../parser";
import { handleOrderImportUpload, pdfPageCount, readOrderForm } from "../upload";
import { bambuOrder, orderMessage, pdfBytes } from "./helpers";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
});
afterEach(() => t.close());

const EMAIL = "Bambu Lab US Store\nOrder #US-TEST-1001\nPLA Basic Test Teal (99101) x 2 $39.98\nTotal $39.98";

function form(fields: Record<string, string | Blob | Blob[]>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    if (Array.isArray(v)) v.forEach((b, i) => fd.append(k, b, `f${i}`));
    else fd.set(k, v);
  }
  return fd;
}

function request(fd: FormData): Request {
  return new Request("http://localhost/api/order-import", { method: "POST", body: fd });
}

const file = (bytes: Uint8Array, type: string) => new File([bytes as Uint8Array<ArrayBuffer>], "x", { type });

describe("readOrderForm", () => {
  it("text: HTML is stripped; too short or too long is refused", async () => {
    const ok = await readOrderForm(form({ kind: "text", text: `<html><body><p>${EMAIL}</p><div>x</div><br></body></html>` }));
    expect(ok.ok && ok.doc).toMatchObject({ kind: "text" });
    if (ok.ok && ok.doc.kind === "text") expect(ok.doc.text).not.toContain("<p>");
    expect(await readOrderForm(form({ kind: "text", text: "hi" }))).toMatchObject({ ok: false, response: { code: "bad_input" } });
    expect(await readOrderForm(form({ kind: "text", text: "x ".repeat(40_000) }))).toMatchObject({ ok: false, response: { code: "too_large" } });
  });

  it("screenshots: 1 to 5 real images", async () => {
    const two = await readOrderForm(form({ kind: "images", image: [file(jpegBytes(), "image/jpeg"), file(pngBytes(), "image/png")] }));
    expect(two.ok && two.doc.kind === "images" && two.doc.images.map((i) => i.mediaType)).toEqual(["image/jpeg", "image/png"]);
    const six = await readOrderForm(form({ kind: "images", image: Array.from({ length: 6 }, () => file(jpegBytes(), "image/jpeg")) }));
    expect(six).toMatchObject({ ok: false, response: { code: "too_large" } });
    const fake = await readOrderForm(form({ kind: "images", image: [file(new Uint8Array(64), "image/jpeg")] }));
    expect(fake).toMatchObject({ ok: false, response: { code: "bad_input" } });
  });

  it("PDF: magic bytes, page limit, page count for the reservation", async () => {
    const one = await readOrderForm(form({ kind: "pdf", pdf: file(pdfBytes(2), "application/pdf") }));
    expect(one.ok && one.doc).toMatchObject({ kind: "pdf", pages: 2 });
    const long = await readOrderForm(form({ kind: "pdf", pdf: file(pdfBytes(11), "application/pdf") }));
    expect(long).toMatchObject({ ok: false, response: { code: "too_large" } });
    if (!long.ok) expect(long.response.ok === false && long.response.message).toMatch(/11 pages/);
    const notPdf = await readOrderForm(form({ kind: "pdf", pdf: file(jpegBytes(), "application/pdf") }));
    expect(notPdf).toMatchObject({ ok: false, response: { code: "bad_input" } });
  });

  it("pdfPageCount: page objects, else /Count, else unknown", () => {
    expect(pdfPageCount(pdfBytes(3))).toBe(3);
    expect(pdfPageCount(new Uint8Array(Buffer.from("%PDF-1.7 << /Type /Pages /Count 4 >>", "latin1")))).toBe(4);
    expect(pdfPageCount(new Uint8Array(Buffer.from("%PDF-1.7 compressed", "latin1")))).toBeNull();
  });

  it("an unknown kind or nothing at all", async () => {
    expect(await readOrderForm(form({ kind: "fax" }))).toMatchObject({ ok: false, response: { code: "bad_input" } });
  });
});

describe("handleOrderImportUpload", () => {
  it("reads a pasted email end to end and logs only the spend row", async () => {
    const client = fakeClient(orderMessage(bambuOrder()));
    const r = await handleOrderImportUpload(request(form({ kind: "text", text: EMAIL })), { db: t.db, client, lock: new AsyncLock() });
    expect(r.ok).toBe(true);
    const rows = t.db.select().from(labelPhotoCalls).all();
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain("Test Teal");
  });

  it("refuses while another read (label or order) holds the lock", async () => {
    const lock = new AsyncLock();
    let release!: () => void;
    const held = lock.runExclusive(() => new Promise<void>((r) => (release = r)));
    const r = await handleOrderImportUpload(request(form({ kind: "text", text: EMAIL })), { db: t.db, client: fakeClient(orderMessage(bambuOrder())), lock });
    expect(r).toMatchObject({ ok: false, code: "rate_limited" });
    release();
    await held;
  });

  it("not multipart: asks for the order", async () => {
    const r = await handleOrderImportUpload(new Request("http://localhost/x", { method: "POST", body: "{}" }), { db: t.db, client: null });
    expect(r).toMatchObject({ ok: false, code: "bad_input" });
  });
});

describe("the e2e fake", () => {
  afterEach(() => resetOrderFakeWarningForTests());

  it("is honored outside production, and in production only for the loopback e2e server", () => {
    expect(orderParseFakeDir({ SPOOLROOM_ORDER_PARSE_FAKE: "/x", NODE_ENV: "test" })).toBe("/x");
    const warnings: string[] = [];
    const prod = { SPOOLROOM_ORDER_PARSE_FAKE: "/x", NODE_ENV: "production", APP_URL: "https://spoolroom.example" };
    expect(orderParseFakeDir(prod, (m) => warnings.push(m))).toBeNull();
    expect(orderParseFakeDir({ ...prod, SPOOLROOM_E2E: "1" }, (m) => warnings.push(m))).toBeNull();
    expect(orderParseFakeDir({ ...prod, SPOOLROOM_E2E: "1", APP_URL: "http://localhost:3600" })).toBe("/x");
    expect(warnings).toHaveLength(1);
  });

  it("hashes the pasted text itself, and answers from <sha>.json before default.json", async () => {
    const req = buildOrderRequest({ kind: "text", text: EMAIL });
    expect(documentHash(req)).toBe(createHash("sha256").update(EMAIL, "utf8").digest("hex"));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "order-fake-"));
    try {
      fs.writeFileSync(path.join(dir, "default.json"), JSON.stringify({ stopReason: "refusal" }));
      fs.writeFileSync(path.join(dir, `${documentHash(req)}.json`), JSON.stringify(bambuOrder()));
      const client = createFakeOrderClient(dir);
      expect((await client.beta.messages.create(req)).stop_reason).toBe("end_turn");
      const other = await client.beta.messages.create(buildOrderRequest({ kind: "text", text: "something else entirely" }));
      expect(other.stop_reason).toBe("refusal");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
