import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { exportBackup } from "../backup";
import { createBrand, listBrands } from "../brands";
import { MAX_RESTORE_BYTES, processRestoreUpload, readBodyCapped } from "../restore-upload";

let t: TestDb;
beforeEach(() => {
  t = openTestDb({ file: true });
});
afterEach(() => t.close());

function upload(fields: Record<string, string | Blob>): Request {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  return new Request("http://localhost:3000/api/backup/restore", { method: "POST", body: fd });
}

const quiet = { log: () => {} };

describe("processRestoreUpload", () => {
  it("snapshots, then restores, and reports counts", async () => {
    createBrand(t.db, { name: "Kept" });
    const backup = exportBackup(t.db);
    createBrand(t.db, { name: "Added later" });
    const snapshotDir = path.join(t.dir!, "backups");
    const res = await processRestoreUpload(
      upload({ confirm: "RESTORE", file: new Blob([JSON.stringify(backup)], { type: "application/json" }) }),
      t.db,
      { snapshotDir, ...quiet },
    );
    expect(res.status).toBe(200);
    if (res.status !== 200) return;
    expect(res.body.counts.brands).toBe(1);
    expect(listBrands(t.db).map((b) => b.name)).toEqual(["Kept"]);
    expect(fs.readdirSync(snapshotDir)).toEqual([res.body.snapshot]);
  });

  it("requires the confirm word", async () => {
    const res = await processRestoreUpload(upload({ confirm: "restore", file: new Blob(["{}"]) }), t.db, quiet);
    expect(res).toMatchObject({ status: 400, body: { error: expect.stringContaining("RESTORE") } });
  });

  it("rejects non-JSON, non-backups and missing files without touching data", async () => {
    createBrand(t.db, { name: "Safe" });
    const notJson = await processRestoreUpload(upload({ confirm: "RESTORE", file: new Blob(["nope"]) }), t.db, quiet);
    expect(notJson.status).toBe(400);
    const wrong = await processRestoreUpload(upload({ confirm: "RESTORE", file: new Blob(['{"format":"x"}']) }), t.db, quiet);
    expect(wrong).toMatchObject({ status: 400, body: { error: expect.stringContaining("isn't a SPOOLROOM backup") } });
    const missing = await processRestoreUpload(upload({ confirm: "RESTORE" }), t.db, quiet);
    expect(missing.status).toBe(400);
    const notMultipart = await processRestoreUpload(
      new Request("http://localhost/api/backup/restore", { method: "POST", body: "{}", headers: { "content-type": "application/json" } }),
      t.db,
      quiet,
    );
    expect(notMultipart.status).toBe(415);
    expect(listBrands(t.db).map((b) => b.name)).toEqual(["Safe"]);
  });

  it("refuses an oversized upload by Content-Length before reading it", async () => {
    const req = new Request("http://localhost/api/backup/restore", {
      method: "POST",
      body: "x",
      headers: { "content-type": "multipart/form-data; boundary=x", "content-length": String(MAX_RESTORE_BYTES * 2) },
    });
    const res = await processRestoreUpload(req, t.db, quiet);
    expect(res.status).toBe(413);
  });
});

describe("readBodyCapped", () => {
  it("stops reading once the stream passes the cap", async () => {
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        controller.enqueue(new Uint8Array(1024));
        if (pulled > 1000) controller.close();
      },
    });
    const req = new Request("http://localhost/x", { method: "POST", body: stream, duplex: "half" } as RequestInit);
    expect(await readBodyCapped(req, 10 * 1024)).toBeNull();
    expect(pulled).toBeLessThan(20);
  });
  it("returns the whole body under the cap", async () => {
    const req = new Request("http://localhost/x", { method: "POST", body: "hello" });
    expect(new TextDecoder().decode((await readBodyCapped(req, 100))!)).toBe("hello");
  });
});
