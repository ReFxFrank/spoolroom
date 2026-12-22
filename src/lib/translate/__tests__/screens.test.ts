// The screens' data: the English title rides along on print rows, models, the Printers card and
// the TV dashboard, the /prints search matches both names, and grouping stays by the original.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { nameTranslations } from "@/db/schema";
import { printerSyncPrintJobs } from "@/db/schema/printer-sync";
import { listPrintModels, listPrints } from "@/lib/prints/service";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
});
afterEach(() => t.close());

function job(name: string | null, startedAt: number, taskId: string) {
  return t.db.insert(printerSyncPrintJobs).values({ serial: "S1", subtaskName: name, startedAt, endedAt: startedAt + 1000, result: "FINISH", status: "booked", taskId }).returning().get();
}
function translate(source: string, english: string) {
  t.db.insert(nameTranslations).values({ source, english, model: "claude-haiku-5-5", createdAt: 1, updatedAt: 1 }).run();
}

describe("prints with English titles", () => {
  it("rows carry the title only for translated names; the original stays", () => {
    job("厨房手机支架", 3, "a");
    job("Benchy", 2, "b");
    job("龙猫 摆件", 1, "c"); // not translated yet
    translate("厨房手机支架", "Kitchen Phone Stand");
    translate("Benchy", "Benchy"); // how an English name is stored
    job("Boule de noël", 0, "d");
    translate("Boule de noël", "Christmas Ornament");
    const list = listPrints(t.db);
    expect(list.items.map((i) => [i.name, i.englishName])).toEqual([
      ["厨房手机支架", "Kitchen Phone Stand"],
      ["Benchy", null],
      ["龙猫 摆件", null],
      ["Boule de noël", "Christmas Ornament"],
    ]);
  });

  it("the search matches the original and the English title", () => {
    job("厨房手机支架", 3, "a");
    job("Benchy", 2, "b");
    translate("厨房手机支架", "Kitchen Phone Stand");
    expect(listPrints(t.db, { q: "手机" }).items.map((i) => i.name)).toEqual(["厨房手机支架"]);
    expect(listPrints(t.db, { q: "phone stand" }).items.map((i) => i.name)).toEqual(["厨房手机支架"]);
    expect(listPrints(t.db, { q: "kitchen benchy" }).items).toEqual([]);
    expect(listPrints(t.db, { q: "benchy" }).items.map((i) => i.name)).toEqual(["Benchy"]);
  });

  it("models stay grouped by the original name and carry its English title", () => {
    job("厨房手机支架", 3, "a");
    job("厨房手机支架 ", 2, "b");
    job("Kitchen Phone Stand", 1, "c"); // an English-named model is a different model
    translate("厨房手机支架", "Kitchen Phone Stand");
    const { models } = listPrintModels(t.db);
    expect(models.map((m) => [m.name, m.prints, m.englishName])).toEqual([
      ["厨房手机支架", 2, "Kitchen Phone Stand"],
      ["Kitchen Phone Stand", 1, null],
    ]);
  });
});
