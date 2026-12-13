import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appSettings } from "@/db/schema/inventory";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { InventoryError } from "../errors";
import {
  getLabelSettings,
  getSettings,
  labelStartCell,
  rememberLabelNextCell,
  resetLabelNextCell,
  setLabelNudge,
  updateSettings,
} from "../settings";

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
});
afterEach(() => t.close());

function invalidField(fn: () => unknown): string | null | undefined {
  try {
    fn();
    return null;
  } catch (e) {
    return e instanceof InventoryError && e.code === "invalid" ? e.field : "other";
  }
}

function storeRaw(key: string, json: string) {
  t.db.insert(appSettings).values({ key, value: sql`${json}` }).onConflictDoUpdate({ target: appSettings.key, set: { value: sql`${json}` } }).run();
}

describe("label settings", () => {
  it("default to Avery 5160, no nudge and a fresh sheet", () => {
    expect(getLabelSettings(t.db)).toEqual({ templateId: "avery-5160", nudgeMm: { x: 0, y: 0 }, nextCell: null });
    expect(getSettings(t.db).label_nudge_mm).toEqual({ x: 0, y: 0 });
    expect(getSettings(t.db).label_next_cell).toBeNull();
  });

  it("accept only known templates", () => {
    expect(updateSettings(t.db, { label_template: "avery-22807" }).label_template).toBe("avery-22807");
    expect(getLabelSettings(t.db).templateId).toBe("avery-22807");
    expect(invalidField(() => updateSettings(t.db, { label_template: "avery-0000" }))).toBe("label_template");
  });

  it("round the nudge to 0.25 mm and clamp it to ±6 mm, from numbers or form strings", () => {
    expect(setLabelNudge(t.db, { x: 0.6, y: -0.1 })).toEqual({ x: 0.5, y: 0 });
    expect(setLabelNudge(t.db, { x: "-1.3", y: " 12 " })).toEqual({ x: -1.25, y: 6 });
    expect(getLabelSettings(t.db).nudgeMm).toEqual({ x: -1.25, y: 6 });
    expect(invalidField(() => setLabelNudge(t.db, { x: "left", y: 0 }))).toBe("label_nudge_mm");
    expect(invalidField(() => setLabelNudge(t.db, { x: 1, y: null }))).toBe("label_nudge_mm");
    expect(getLabelSettings(t.db).nudgeMm).toEqual({ x: -1.25, y: 6 });
  });

  it("remember the next free cell after a confirmed print and forget it for a new sheet", () => {
    expect(rememberLabelNextCell(t.db, "avery-5160", 4, 6)).toEqual({ templateId: "avery-5160", index: 10 });
    const s = getLabelSettings(t.db);
    expect(s.nextCell).toEqual({ templateId: "avery-5160", index: 10 });
    expect(labelStartCell(s, "avery-5160")).toBe(10);
    expect(labelStartCell(s, "avery-5163")).toBe(0);

    // Spilling onto a second sheet remembers the cell on that sheet.
    expect(rememberLabelNextCell(t.db, "avery-5163", 8, 5)).toEqual({ templateId: "avery-5163", index: 3 });
    // Using up the sheet exactly means the next print starts on a new one.
    expect(rememberLabelNextCell(t.db, "avery-5163", 3, 7)).toBeNull();
    expect(getLabelSettings(t.db).nextCell).toBeNull();

    rememberLabelNextCell(t.db, "avery-5160", 0, 1);
    resetLabelNextCell(t.db);
    expect(getLabelSettings(t.db).nextCell).toBeNull();

    expect(invalidField(() => rememberLabelNextCell(t.db, "avery-0000", 0, 1))).toBe("label_template");
    expect(invalidField(() => rememberLabelNextCell(t.db, "avery-5160", 30, 1))).toBe("label_next_cell");
    expect(invalidField(() => updateSettings(t.db, { label_next_cell: { templateId: "avery-5163", index: 10 } }))).toBe("label_next_cell");
  });

  it("fall back to defaults when a stored value is invalid", () => {
    storeRaw("label_template", '"avery-0000"');
    storeRaw("label_nudge_mm", '{"x":"far","y":1}');
    storeRaw("label_next_cell", '{"templateId":"avery-5163","index":42}');
    expect(getLabelSettings(t.db)).toEqual({ templateId: "avery-5160", nudgeMm: { x: 0, y: 0 }, nextCell: null });
    storeRaw("label_nudge_mm", '{"x":20,"y":-0.3}');
    expect(getLabelSettings(t.db).nudgeMm).toEqual({ x: 6, y: -0.25 });
  });
});
