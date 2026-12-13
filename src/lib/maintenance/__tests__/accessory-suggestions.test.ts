import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { printerSyncPrintJobs } from "@/db/schema/printer-sync";
import { createAccessories, installAccessory, removeAccessory } from "@/lib/accessories/service";
import { createPrinter } from "@/lib/inventory/locations";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { ACCESSORY_CATALOG_SEED } from "@/lib/accessories/catalog-data";
import { ACCESSORY_SUGGESTIONS, suggestionsFor } from "../accessory-suggestions";
import { dueState } from "../due";
import { acceptAccessorySuggestion, archiveTask, dismissAccessorySuggestion, dueSummary, getTask, listTasks, markTaskDone, offeredAccessorySuggestions, unarchiveTask } from "../service";

const H = 3_600_000;
const T0 = Date.UTC(2026, 11, 1, 8);
const S1 = "01P00A000000001";
const S2 = "22E00A000000002";

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
});
afterEach(() => t.close());

const printer = (name: string, serial: string) => createPrinter(t.db, { name, model: "P1S", serial });
const job = (serial: string, a: number, b: number) => t.db.insert(printerSyncPrintJobs).values({ serial, startedAt: a, endedAt: b, status: "booked" }).run();
const hotend = () => createAccessories(t.db, { kind: "hotend", nozzleDiameterMm: 0.4, nozzleMaterial: "stainless_steel" }, null, T0).created[0];
const plate = (plateType: string) => createAccessories(t.db, { kind: "build_plate", plateType }, null, T0).created[0];

describe("suggestion catalog", () => {
  it("fits by kind and plate type; every interval is a SPOOLROOM default with a unique key", () => {
    expect(new Set(ACCESSORY_SUGGESTIONS.map((s) => s.key)).size).toBe(ACCESSORY_SUGGESTIONS.length);
    expect(suggestionsFor({ kind: "hotend", plateType: null }).map((s) => s.key)).toEqual(["acc:clean_nozzle", "acc:check_nozzle_wear"]);
    const smooth = suggestionsFor({ kind: "build_plate", plateType: "smooth_pei" }).map((s) => s.key);
    expect(smooth).toContain("acc:reapply_glue");
    expect(suggestionsFor({ kind: "build_plate", plateType: "textured_pei" }).map((s) => s.key)).not.toContain("acc:reapply_glue");
    expect(suggestionsFor({ kind: "build_plate", plateType: "cool_plate" }).map((s) => s.key)).toEqual(["acc:clean_plate_other"]);
    // BIQU CryoGrip plates (picked from the catalog) get BIQU's own care step instead of the generic one.
    const cryo = ACCESSORY_CATALOG_SEED.filter((c) => c.plateSurface === "cryogrip");
    expect(cryo.length).toBeGreaterThan(0);
    for (const c of cryo) {
      expect(suggestionsFor({ kind: "build_plate", plateType: c.plateType, catalogRef: c.ref }).map((x) => x.key), c.ref).toEqual(["acc:wipe_cryogrip"]);
    }
    // Other catalog plates never get it.
    for (const c of ACCESSORY_CATALOG_SEED.filter((x) => x.kind === "build_plate" && x.plateSurface !== "cryogrip")) {
      expect(suggestionsFor({ kind: "build_plate", plateType: c.plateType, catalogRef: c.ref }).map((x) => x.key), c.ref).not.toContain("acc:wipe_cryogrip");
    }
    // Anything with a source link points at an https page.
    for (const s of ACCESSORY_SUGGESTIONS) if (s.sourceUrl) expect(s.sourceUrl).toMatch(/^https:\/\//);
  });
});

describe("offering, accepting, dismissing", () => {
  it("offers each once; accepting with other hours creates a suggested job on that item only", () => {
    const a = hotend();
    const b = hotend();
    expect(offeredAccessorySuggestions(t.db, a.id)).toHaveLength(2);
    const task = acceptAccessorySuggestion(t.db, { accessoryId: a.id, key: "acc:clean_nozzle", intervalHours: "60" }, null, T0);
    expect(task).toMatchObject({ source: "suggested", intervalHours: 60, accessoryId: a.id, usedHours: 0, state: "ok" });
    expect(offeredAccessorySuggestions(t.db, a.id).map((s) => s.key)).toEqual(["acc:check_nozzle_wear"]);
    expect(offeredAccessorySuggestions(t.db, b.id)).toHaveLength(2);
    expect(() => acceptAccessorySuggestion(t.db, { accessoryId: a.id, key: "acc:clean_nozzle" }, null, T0)).toThrow(/already/);
    // Defaults when hours are blank.
    expect(acceptAccessorySuggestion(t.db, { accessoryId: a.id, key: "acc:check_nozzle_wear", intervalHours: "" }, null, T0).intervalHours).toBe(250);
  });

  it("dismiss hides it for that item, creates no visible job, and restoring brings the job back", () => {
    const a = plate("smooth_pei");
    dismissAccessorySuggestion(t.db, { accessoryId: a.id, key: "acc:reapply_glue" }, null, T0);
    dismissAccessorySuggestion(t.db, { accessoryId: a.id, key: "acc:reapply_glue" }, null, T0); // twice is fine
    expect(offeredAccessorySuggestions(t.db, a.id).map((s) => s.key)).not.toContain("acc:reapply_glue");
    expect(listTasks(t.db, { now: T0 })).toHaveLength(0);
    expect(() => acceptAccessorySuggestion(t.db, { accessoryId: a.id, key: "acc:reapply_glue" }, null, T0)).toThrow(/already/);
    const all = listTasks(t.db, { now: T0, includeArchived: true });
    expect(all).toHaveLength(1);
    unarchiveTask(t.db, all[0].id, T0);
    expect(listTasks(t.db, { now: T0 })).toHaveLength(1);
  });

  it("an archived accepted job still counts as had; wrong key or wrong item type is refused; archived items get no offers", () => {
    const a = plate("textured_pei");
    const task = acceptAccessorySuggestion(t.db, { accessoryId: a.id, key: "acc:wash_plate" }, null, T0);
    archiveTask(t.db, task.id, T0);
    expect(offeredAccessorySuggestions(t.db, a.id).map((s) => s.key)).toEqual(["acc:check_plate_wear_textured"]);
    expect(() => acceptAccessorySuggestion(t.db, { accessoryId: a.id, key: "acc:nope" }, null, T0)).toThrow(/doesn't exist/);
    expect(() => acceptAccessorySuggestion(t.db, { accessoryId: a.id, key: "acc:clean_nozzle" }, null, T0)).toThrow(/doesn't fit/);
    expect(() => acceptAccessorySuggestion(t.db, { accessoryId: a.id, key: "acc:check_plate_wear_textured", intervalHours: "0" }, null, T0)).toThrow();
  });
});

describe("hours of the item itself", () => {
  it("count across installs, swaps and a move to another printer, and go due soon then overdue", () => {
    const p1 = printer("P1S", S1);
    const p2 = printer("P2S", S2);
    const a = plate("textured_pei");
    const task = acceptAccessorySuggestion(t.db, { accessoryId: a.id, key: "acc:wash_plate", intervalHours: "10" }, null, T0);
    job(S1, T0 + H, T0 + 2 * H); // before install: not counted
    installAccessory(t.db, { accessoryId: a.id, printerId: p1.id }, null, T0 + 3 * H);
    job(S1, T0 + 4 * H, T0 + 7 * H); // 3 h on P1S
    job(S2, T0 + 4 * H, T0 + 20 * H); // other printer's prints don't count
    // Move to the other printer: hours stay with the plate.
    installAccessory(t.db, { accessoryId: a.id, printerId: p2.id }, null, T0 + 30 * H);
    job(S2, T0 + 31 * H, T0 + 37 * H); // 6 h on P2S
    let v = getTask(t.db, task.id, T0 + 40 * H)!;
    expect(v.usedHours).toBeCloseTo(9, 6);
    expect(v.state).toBe("due_soon");
    removeAccessory(t.db, { accessoryId: a.id }, null, T0 + 38 * H);
    job(S2, T0 + 39 * H, T0 + 45 * H); // plate is in the drawer: not counted
    v = getTask(t.db, task.id, T0 + 50 * H)!;
    expect(v.usedHours).toBeCloseTo(9, 6);
    installAccessory(t.db, { accessoryId: a.id, printerId: p1.id }, null, T0 + 51 * H);
    job(S1, T0 + 52 * H, T0 + 54 * H);
    v = getTask(t.db, task.id, T0 + 60 * H)!;
    expect(v.usedHours).toBeCloseTo(11, 6);
    expect(v.state).toBe("overdue");
    expect(dueSummary(t.db, T0 + 60 * H).items.map((x) => x.id)).toEqual([task.id]);
    // Mark done resets counting for the item.
    markTaskDone(t.db, { taskId: task.id }, null, T0 + 61 * H);
    expect(getTask(t.db, task.id, T0 + 62 * H)!.usedHours).toBe(0);
    expect(dueState(0, 10)).toBe("ok");
  });
});
