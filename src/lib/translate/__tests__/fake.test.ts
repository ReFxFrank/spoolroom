import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { nameTranslations } from "@/db/schema";
import { printerSyncPrintJobs } from "@/db/schema/printer-sync";
import { translateTick } from "../worker";
import { translateNext } from "../service";
import { createFakeTranslateClient, translateFakeDir } from "../fake";
import { isTranslateConfigured } from "../client";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";

let t: TestDb;
let dir: string;
beforeEach(() => {
  t = openTestDb();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "spoolroom-translate-fake-"));
});
afterEach(() => {
  t.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

describe("SPOOLROOM_TRANSLATE_FAKE", () => {
  it("is honored outside production and in production only for the e2e loopback server", () => {
    const warn: string[] = [];
    const w = (m: string) => void warn.push(m);
    expect(translateFakeDir({ SPOOLROOM_TRANSLATE_FAKE: dir, NODE_ENV: "test" }, w)).toBe(dir);
    expect(translateFakeDir({ SPOOLROOM_TRANSLATE_FAKE: dir, NODE_ENV: "production", APP_URL: "https://spoolroom.example" }, w)).toBeNull();
    expect(translateFakeDir({ SPOOLROOM_TRANSLATE_FAKE: dir, NODE_ENV: "production", SPOOLROOM_E2E: "1", APP_URL: "https://spoolroom.example" }, w)).toBeNull();
    expect(translateFakeDir({ SPOOLROOM_TRANSLATE_FAKE: dir, NODE_ENV: "production", SPOOLROOM_E2E: "1", APP_URL: "http://localhost:5500" }, w)).toBe(dir);
    expect(translateFakeDir({}, w)).toBeNull();
    expect(warn.length).toBeLessThanOrEqual(1);
  });

  it("counts as configured without an API key", () => {
    expect(isTranslateConfigured({ SPOOLROOM_TRANSLATE_FAKE: dir, NODE_ENV: "test" })).toBe(true);
    expect(isTranslateConfigured({ NODE_ENV: "test" })).toBe(false);
    expect(isTranslateConfigured({ ANTHROPIC_API_KEY: "sk-test", NODE_ENV: "test" })).toBe(true);
  });

  it("answers from <sha256>.json, else default.json, else a marked fake, through the real pipeline", async () => {
    fs.writeFileSync(path.join(dir, `${sha("龙猫 摆件")}.json`), JSON.stringify({ english: "Totoro Figurine" }));
    fs.writeFileSync(path.join(dir, "default.json"), JSON.stringify({ english: "Default Title" }));
    const client = createFakeTranslateClient(dir);
    for (const [name, started] of [["龙猫 摆件", 2], ["厨房手机支架", 1]] as const) {
      t.db.insert(printerSyncPrintJobs).values({ serial: "S", subtaskName: name, startedAt: started, status: "booked" }).run();
    }
    await translateNext({ db: t.db, client });
    await translateNext({ db: t.db, client });
    const got = Object.fromEntries(t.db.select().from(nameTranslations).all().map((r) => [r.source, r.english]));
    expect(got).toEqual({ "龙猫 摆件": "Totoro Figurine", 厨房手机支架: "Default Title" });
    fs.rmSync(path.join(dir, "default.json"));
    expect((await createFakeTranslateClient(dir).beta.messages.create({ model: "m", max_tokens: 1, messages: [{ role: "user", content: "字" }] })).content[0]).toMatchObject({ text: JSON.stringify({ alreadyEnglish: false, english: "Fake translation of 字" }) });
    expect((await createFakeTranslateClient(dir).beta.messages.create({ model: "m", max_tokens: 1, messages: [{ role: "user", content: "Benchy" }] })).content[0]).toMatchObject({ text: JSON.stringify({ alreadyEnglish: true, english: "Benchy" }) });
  });

  it("a fake error file behaves like the API error (the worker rests)", async () => {
    fs.writeFileSync(path.join(dir, "default.json"), JSON.stringify({ error: "rate_limit" }));
    t.db.insert(printerSyncPrintJobs).values({ serial: "S", subtaskName: "字", startedAt: 1, status: "booked" }).run();
    const r = await translateNext({ db: t.db, client: createFakeTranslateClient(dir) });
    expect(r).toMatchObject({ status: "paused", code: "rate_limit" });
  });
});

describe("the worker tick", () => {
  it("is idle with no key and nothing configured, and never throws", async () => {
    t.db.insert(printerSyncPrintJobs).values({ serial: "S", subtaskName: "字", startedAt: 1, status: "booked" }).run();
    const prev = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.SPOOLROOM_TRANSLATE_FAKE;
    try {
      expect(await translateTick(t.db as never)).toEqual({ step: { status: "idle", reason: "not_configured" }, pauseMs: 0 });
    } finally {
      if (prev !== undefined) process.env.ANTHROPIC_API_KEY = prev;
    }
  });

  it("with the fake it translates one name per tick", async () => {
    t.db.insert(printerSyncPrintJobs).values({ serial: "S", subtaskName: "字", startedAt: 1, status: "booked" }).run();
    process.env.SPOOLROOM_TRANSLATE_FAKE = dir;
    try {
      const r = await translateTick(t.db as never);
      expect(r.step).toMatchObject({ status: "translated", source: "字" });
      expect((await translateTick(t.db as never)).step).toEqual({ status: "idle", reason: "nothing_pending" });
    } finally {
      delete process.env.SPOOLROOM_TRANSLATE_FAKE;
    }
  });
});
