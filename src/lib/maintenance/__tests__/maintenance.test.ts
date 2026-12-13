import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { printerSyncPrintJobs } from "@/db/schema/printer-sync";
import { createAccessories, installAccessory, removeAccessory } from "@/lib/accessories/service";
import { createPrinter } from "@/lib/inventory/locations";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { countingFrom, dueState } from "../due";
import {
  addSuggestedTasks,
  archiveTask,
  createTask,
  dueSummary,
  getTask,
  listLog,
  listTasks,
  markTaskDone,
  missingSuggestions,
  RECENT_DONE_MS,
  undoTaskDone,
  updateTask,
} from "../service";
import { SUGGESTED_PRINTER_JOBS } from "../suggestions";

const H = 3_600_000;
const T0 = Date.UTC(2026, 11, 1, 8);

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
});
afterEach(() => t.close());

function printer() {
  return createPrinter(t.db, { name: "Garage P1S", model: "P1S", serial: "01P00A000000001" });
}

function job(startedAt: number, endedAt: number) {
  t.db.insert(printerSyncPrintJobs).values({ serial: "01P00A000000001", startedAt, endedAt, status: "booked" }).run();
}

describe("due state", () => {
  it("is due soon at 90 % of the interval and overdue past it", () => {
    expect(dueState(0, 100)).toBe("ok");
    expect(dueState(89.9, 100)).toBe("ok");
    expect(dueState(90, 100)).toBe("due_soon");
    expect(dueState(99.9, 100)).toBe("due_soon");
    expect(dueState(100, 100)).toBe("overdue");
    expect(dueState(150, 100)).toBe("overdue");
  });

  it("counts from the later of the last done time and the baseline", () => {
    expect(countingFrom({ baselineAt: 10, hoursAtBaseline: 5 }, null)).toEqual({ from: 10, startHours: 5 });
    expect(countingFrom({ baselineAt: 10, hoursAtBaseline: 5 }, 20)).toEqual({ from: 20, startHours: 0 });
    expect(countingFrom({ baselineAt: 30, hoursAtBaseline: 5 }, 20)).toEqual({ from: 30, startHours: 5 });
  });
});

describe("printer jobs", () => {
  it("counts recorded print hours since the job was created, goes due soon, overdue, and resets when done", () => {
    const p = printer();
    const task = createTask(t.db, { printerId: p.id, title: "Clean the wiper", intervalHours: "10", hoursSinceDone: "2" }, null, T0);
    expect(task).toMatchObject({ usedHours: 2, state: "ok", targetName: "Garage P1S", source: "custom" });
    job(T0 - 5 * H, T0 - H); // before the job existed: not counted
    job(T0 + H, T0 + 8 * H); // 7 h
    expect(getTask(t.db, task.id, T0 + 9 * H)).toMatchObject({ usedHours: 9, state: "due_soon" });
    job(T0 + 9 * H, T0 + 11 * H);
    expect(getTask(t.db, task.id, T0 + 12 * H)).toMatchObject({ usedHours: 11, state: "overdue" });
    expect(dueSummary(t.db, T0 + 12 * H)).toMatchObject({ overdue: 1, dueSoon: 0 });

    const log = markTaskDone(t.db, { taskId: task.id, note: "Lots of strings" }, 4, T0 + 12 * H);
    expect(log).toMatchObject({ title: "Clean the wiper", hoursSinceLast: 11, note: "Lots of strings", createdByMemberId: 4, targetName: "Garage P1S" });
    expect(getTask(t.db, task.id, T0 + 13 * H)).toMatchObject({ usedHours: 0, state: "ok", lastDoneAt: T0 + 12 * H, lastDoneByMemberId: 4 });
    job(T0 + 13 * H, T0 + 14 * H);
    expect(getTask(t.db, task.id, T0 + 15 * H)!.usedHours).toBeCloseTo(1, 6);
    expect(listLog(t.db)).toHaveLength(1);
  });

  it("correcting 'hours since last done' sets a new baseline", () => {
    const p = printer();
    const task = createTask(t.db, { printerId: p.id, title: "Belts", intervalHours: 300 }, null, T0);
    job(T0 + H, T0 + 3 * H);
    expect(getTask(t.db, task.id, T0 + 4 * H)!.usedHours).toBeCloseTo(2, 6);
    const edited = updateTask(t.db, task.id, { hoursSinceDone: "280", intervalHours: "300" }, T0 + 4 * H);
    expect(edited.usedHours).toBe(280);
    expect(edited.state).toBe("due_soon");
    // Leaving it blank keeps the count.
    expect(updateTask(t.db, task.id, { title: "Check belts", hoursSinceDone: "" }, T0 + 5 * H)).toMatchObject({ title: "Check belts", usedHours: 280 });
  });

  it("refuses a job without exactly one target, a zero interval, and marking an archived job done", () => {
    const p = printer();
    expect(() => createTask(t.db, { title: "X", intervalHours: 10 }, null)).toThrow(/printer or one/);
    expect(() => createTask(t.db, { printerId: p.id, title: "X", intervalHours: 0 }, null)).toThrow(/more than 0/);
    const task = createTask(t.db, { printerId: p.id, title: "X", intervalHours: 10 }, null);
    archiveTask(t.db, task.id);
    expect(listTasks(t.db)).toEqual([]);
    expect(() => markTaskDone(t.db, { taskId: task.id }, null)).toThrow(/archived/);
  });

  it("adds SPOOLROOM's suggested jobs once per printer, labelled as suggestions", () => {
    const p = printer();
    expect(missingSuggestions(t.db, p.id)).toBe(SUGGESTED_PRINTER_JOBS.length);
    expect(addSuggestedTasks(t.db, p.id, null, T0)).toBe(SUGGESTED_PRINTER_JOBS.length);
    expect(addSuggestedTasks(t.db, p.id, null, T0)).toBe(0);
    const tasks = listTasks(t.db, { now: T0 });
    expect(tasks).toHaveLength(SUGGESTED_PRINTER_JOBS.length);
    expect(tasks.every((x) => x.source === "suggested" && x.state === "ok" && x.usedHours === 0)).toBe(true);
    // An archived suggestion still counts as had: it isn't added back.
    archiveTask(t.db, tasks[0].id);
    expect(missingSuggestions(t.db, p.id)).toBe(0);
    expect(addSuggestedTasks(t.db, p.id, null)).toBe(0);
  });

  it("sorts overdue first, then due soon, then the rest", () => {
    const p = printer();
    createTask(t.db, { printerId: p.id, title: "OK job", intervalHours: 100 }, null, T0);
    createTask(t.db, { printerId: p.id, title: "Overdue job", intervalHours: 10, hoursSinceDone: 12 }, null, T0);
    createTask(t.db, { printerId: p.id, title: "Soon job", intervalHours: 10, hoursSinceDone: 9.5 }, null, T0);
    expect(listTasks(t.db, { now: T0 }).map((x) => x.title)).toEqual(["Overdue job", "Soon job", "OK job"]);
  });
});

describe("accessory jobs", () => {
  it("count only while the item is installed", () => {
    const p = printer();
    const a = createAccessories(t.db, { kind: "hotend", nozzleDiameterMm: 0.4, nozzleMaterial: "hardened_steel" }, null, T0).created[0];
    const task = createTask(t.db, { accessoryId: a.id, title: "Replace the hotend", intervalHours: 50 }, null, T0);
    job(T0 + H, T0 + 2 * H); // not installed yet
    installAccessory(t.db, { accessoryId: a.id, printerId: p.id }, null, T0 + 3 * H);
    job(T0 + 4 * H, T0 + 6 * H);
    removeAccessory(t.db, { accessoryId: a.id }, null, T0 + 7 * H);
    job(T0 + 8 * H, T0 + 9 * H);
    const view = getTask(t.db, task.id, T0 + 10 * H)!;
    expect(view.usedHours).toBeCloseTo(2, 6);
    expect(view.targetName).toBe("0.4 mm hardened steel hotend");
    expect(view.targetDetail).toMatch(/In stock/);
  });
});

describe("form payloads as the screens send them", () => {
  it("creates from strings, keeps the count on a blank correction, and logs a blank note as none", () => {
    const p = printer();
    const task = createTask(t.db, { printerId: String(p.id), accessoryId: undefined, title: "Grease", intervalHours: "50", hoursSinceDone: "", notes: "" }, null, T0);
    expect(task).toMatchObject({ printerId: p.id, accessoryId: null, intervalHours: 50, usedHours: 0, notes: null });
    job(T0 + H, T0 + 3 * H);
    const edited = updateTask(t.db, task.id, { title: "Grease rails", intervalHours: "40", hoursSinceDone: "", notes: "" }, T0 + 4 * H);
    expect(edited).toMatchObject({ title: "Grease rails", intervalHours: 40, usedHours: 2 });
    const log = markTaskDone(t.db, { taskId: String(task.id), note: "" }, 3, T0 + 5 * H);
    expect(log).toMatchObject({ note: null, hoursSinceLast: 2, createdByMemberId: 3 });
    expect(listLog(t.db, { taskId: task.id })).toHaveLength(1);
    expect(getTask(t.db, task.id, T0 + 6 * H)?.usedHours).toBe(0);
  });
});

describe("repeated taps and undo", () => {
  it("a second Mark done within 10 minutes logs nothing new; later it logs again", () => {
    const p = printer();
    const task = createTask(t.db, { printerId: p.id, title: "Clean the wiper", intervalHours: "10", hoursSinceDone: "0" }, null, T0);
    const first = markTaskDone(t.db, { taskId: task.id }, null, T0 + H);
    expect(first.repeated).toBe(false);
    for (let i = 1; i <= 5; i++) {
      const again = markTaskDone(t.db, { taskId: task.id }, null, T0 + H + i * 1000);
      expect(again).toMatchObject({ repeated: true, id: first.id });
    }
    expect(listLog(t.db)).toHaveLength(1);
    // A note typed on a repeat is kept when the first tap had none.
    markTaskDone(t.db, { taskId: task.id, note: "New wiper" }, null, T0 + H + 60_000);
    expect(listLog(t.db)[0]).toMatchObject({ id: first.id, note: "New wiper" });
    expect(markTaskDone(t.db, { taskId: task.id }, null, T0 + H + RECENT_DONE_MS).repeated).toBe(false);
    expect(listLog(t.db)).toHaveLength(2);
  });

  it("undo removes only a recent latest entry and counting goes back to the previous one", () => {
    const p = printer();
    const task = createTask(t.db, { printerId: p.id, title: "Check belts", intervalHours: "10", hoursSinceDone: "0" }, null, T0);
    job(T0 + H, T0 + 4 * H); // 3 h
    markTaskDone(t.db, { taskId: task.id }, null, T0 + 5 * H);
    expect(getTask(t.db, task.id, T0 + 5 * H + 1000)!.usedHours).toBe(0);
    expect(undoTaskDone(t.db, task.id, T0 + 5 * H + 2000)).toEqual({ title: "Check belts" });
    expect(listLog(t.db)).toHaveLength(0);
    expect(getTask(t.db, task.id, T0 + 5 * H + 3000)).toMatchObject({ usedHours: 3, lastDoneAt: null });
    // Nothing recent to undo.
    expect(() => undoTaskDone(t.db, task.id, T0 + 6 * H)).toThrow(/last 10 minutes/);
    markTaskDone(t.db, { taskId: task.id }, null, T0 + 6 * H);
    expect(() => undoTaskDone(t.db, task.id, T0 + 6 * H + RECENT_DONE_MS)).toThrow(/last 10 minutes/);
    expect(listLog(t.db)).toHaveLength(1);
  });
});
