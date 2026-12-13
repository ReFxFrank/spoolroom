/**
 * Maintenance jobs and their log (server-only, synchronous, db first, InventoryError for the owner).
 *
 * A job has an interval in print hours and belongs to a printer (clean the wiper) or to one hotend or
 * plate (replace it after N hours). Hours come only from prints SPOOLROOM recorded (Phase 5 print
 * jobs, src/lib/accessories/hours.ts); an accessory job counts only while that item is installed.
 * "Mark done" logs who did it and when; counting starts again from 0 at that moment. Editing
 * "hours since it was last done" sets a new baseline (now, with that figure).
 */
import "server-only";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { accessories, maintenanceLog, maintenanceTasks, type MaintenanceTaskRow } from "@/db/schema/accessories";
import { printers } from "@/db/schema/inventory";
import { accessoryWindowHours, installWindows, PrintTime } from "@/lib/accessories/hours";
import { accessorySuggestionSchema, markDoneSchema, taskCreateSchema, taskUpdateSchema, type AccessorySuggestionInput, type MarkDoneInput, type TaskCreateInput, type TaskUpdateInput } from "@/lib/accessories/schemas";
import { specTitle } from "@/lib/accessories/spec";
import type { DbLike } from "@/lib/inventory/db";
import { parseInput } from "@/lib/inventory/db";
import { InventoryError } from "@/lib/inventory/errors";
import { countingFrom, dueRank, dueState, type DueState } from "./due";
import { findSuggestion, suggestionsFor, type AccessorySuggestion } from "./accessory-suggestions";
import { SUGGESTED_PRINTER_JOBS } from "./suggestions";

export interface TaskView {
  id: number;
  title: string;
  intervalHours: number;
  usedHours: number;
  state: DueState;
  source: MaintenanceTaskRow["source"];
  suggestionKey: string | null;
  notes: string | null;
  printerId: number | null;
  accessoryId: number | null;
  /** Printer name, or the accessory's title. */
  targetName: string;
  /** For accessory jobs: the printer it is on now, if any. */
  targetDetail: string | null;
  lastDoneAt: number | null;
  lastDoneByMemberId: number | null;
  archivedAt: number | null;
}

export interface LogView {
  id: number;
  taskId: number | null;
  title: string;
  targetName: string;
  doneAt: number;
  hoursSinceLast: number | null;
  note: string | null;
  createdByMemberId: number | null;
}

interface Ctx {
  time: PrintTime;
  printerNames: Map<number, string>;
  accessoryInfo: Map<number, { title: string; installedPrinterId: number | null }>;
}

function context(db: DbLike, now: number): Ctx {
  const printerNames = new Map(db.select({ id: printers.id, name: printers.name }).from(printers).all().map((p) => [p.id, p.name]));
  const accessoryInfo = new Map(
    db
      .select()
      .from(accessories)
      .all()
      .map((a) => [
        a.id,
        {
          title: `${specTitle({ kind: a.kind, nozzleDiameterMm: a.nozzleDiameterMm, nozzleMaterial: a.nozzleMaterial, plateType: a.plateType })}${a.label ? ` (${a.label})` : ""}`,
          installedPrinterId: a.installedPrinterId,
        },
      ]),
  );
  return { time: new PrintTime(db, now), printerNames, accessoryInfo };
}

function targetName(ctx: Ctx, printerId: number | null, accessoryId: number | null): string {
  if (printerId !== null) return ctx.printerNames.get(printerId) ?? "A removed printer";
  if (accessoryId !== null) return ctx.accessoryInfo.get(accessoryId)?.title ?? "A removed hotend or plate";
  return "Removed";
}

function lastDone(db: DbLike, taskIds: number[]): Map<number, { at: number; by: number | null }> {
  const out = new Map<number, { at: number; by: number | null }>();
  if (taskIds.length === 0) return out;
  const rows = db
    .select({ taskId: maintenanceLog.taskId, doneAt: maintenanceLog.doneAt, by: maintenanceLog.createdByMemberId, id: maintenanceLog.id })
    .from(maintenanceLog)
    .where(inArray(maintenanceLog.taskId, taskIds))
    .orderBy(desc(maintenanceLog.doneAt), desc(maintenanceLog.id))
    .all();
  for (const r of rows) if (r.taskId !== null && !out.has(r.taskId)) out.set(r.taskId, { at: r.doneAt, by: r.by });
  return out;
}

function usedHours(db: DbLike, ctx: Ctx, task: MaintenanceTaskRow, last: number | null): number {
  const { from, startHours } = countingFrom(task, last);
  if (task.printerId !== null) return startHours + ctx.time.printerHours(task.printerId, from);
  if (task.accessoryId !== null) {
    const windows = installWindows(db, [task.accessoryId], ctx.time.now).get(task.accessoryId) ?? [];
    return startHours + accessoryWindowHours(ctx.time, windows, from);
  }
  return startHours;
}

function toViews(db: DbLike, rows: MaintenanceTaskRow[], now: number): TaskView[] {
  const ctx = context(db, now);
  const last = lastDone(db, rows.map((r) => r.id));
  return rows
    .map((t) => {
      const l = last.get(t.id) ?? null;
      const used = usedHours(db, ctx, t, l?.at ?? null);
      const acc = t.accessoryId !== null ? ctx.accessoryInfo.get(t.accessoryId) : undefined;
      return {
        id: t.id,
        title: t.title,
        intervalHours: t.intervalHours,
        usedHours: used,
        state: dueState(used, t.intervalHours),
        source: t.source,
        suggestionKey: t.suggestionKey,
        notes: t.notes,
        printerId: t.printerId,
        accessoryId: t.accessoryId,
        targetName: targetName(ctx, t.printerId, t.accessoryId),
        targetDetail: acc ? (acc.installedPrinterId !== null ? `On ${ctx.printerNames.get(acc.installedPrinterId) ?? "a printer"}` : "In stock (hours count only while installed)") : null,
        lastDoneAt: l?.at ?? null,
        lastDoneByMemberId: l?.by ?? null,
        archivedAt: t.archivedAt,
      };
    })
    .sort((a, b) => dueRank(a.state, a.usedHours, a.intervalHours) - dueRank(b.state, b.usedHours, b.intervalHours) || a.title.localeCompare(b.title));
}

/** Active jobs (or all with includeArchived), most urgent first. */
export function listTasks(db: DbLike, opts: { now?: number; includeArchived?: boolean; printerId?: number } = {}): TaskView[] {
  const now = opts.now ?? Date.now();
  const rows = db
    .select()
    .from(maintenanceTasks)
    .where(
      and(
        opts.includeArchived ? undefined : isNull(maintenanceTasks.archivedAt),
        opts.printerId !== undefined ? eq(maintenanceTasks.printerId, opts.printerId) : undefined,
      ),
    )
    .all();
  return toViews(db, rows, now);
}

export function getTask(db: DbLike, id: number, now = Date.now()): TaskView | null {
  const row = db.select().from(maintenanceTasks).where(eq(maintenanceTasks.id, id)).get();
  return row ? toViews(db, [row], now)[0] : null;
}

/** For Home and the TV-less summary: due and overdue jobs. */
export function dueSummary(db: DbLike, now = Date.now()): { overdue: number; dueSoon: number; items: TaskView[] } {
  const due = listTasks(db, { now }).filter((t) => t.state !== "ok");
  return { overdue: due.filter((t) => t.state === "overdue").length, dueSoon: due.filter((t) => t.state === "due_soon").length, items: due };
}

function requireTask(db: DbLike, id: number): MaintenanceTaskRow {
  const row = db.select().from(maintenanceTasks).where(eq(maintenanceTasks.id, id)).get();
  if (!row) throw new InventoryError("not_found", "That maintenance job doesn't exist.");
  return row;
}

export function createTask(db: DbLike, input: TaskCreateInput, memberId: number | null, now = Date.now()): TaskView {
  const v = parseInput(taskCreateSchema, input);
  return db.transaction((tx) => {
    if (v.printerId) {
      const p = tx.select().from(printers).where(eq(printers.id, v.printerId)).get();
      if (!p || p.archivedAt) throw new InventoryError("invalid", "Pick a printer that exists.", "target");
    }
    if (v.accessoryId) {
      const a = tx.select().from(accessories).where(eq(accessories.id, v.accessoryId)).get();
      if (!a || a.archivedAt) throw new InventoryError("invalid", "Pick a hotend or plate that exists.", "target");
    }
    const row = tx
      .insert(maintenanceTasks)
      .values({
        printerId: v.printerId ?? null,
        accessoryId: v.accessoryId ?? null,
        title: v.title,
        intervalHours: v.intervalHours,
        hoursAtBaseline: v.hoursSinceDone,
        baselineAt: now,
        source: "custom",
        notes: v.notes ?? null,
        createdByMemberId: memberId,
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: maintenanceTasks.id })
      .get();
    return getTask(tx, row.id, now)!;
  });
}

export function updateTask(db: DbLike, id: number, input: TaskUpdateInput, now = Date.now()): TaskView {
  const v = parseInput(taskUpdateSchema, input);
  return db.transaction((tx) => {
    requireTask(tx, id);
    const set: Partial<typeof maintenanceTasks.$inferInsert> = { updatedAt: now };
    if (v.title !== undefined) set.title = v.title;
    if (v.intervalHours !== undefined) set.intervalHours = v.intervalHours;
    if (v.notes !== undefined) set.notes = v.notes;
    if (v.hoursSinceDone !== undefined) {
      set.hoursAtBaseline = v.hoursSinceDone;
      set.baselineAt = now;
    }
    tx.update(maintenanceTasks).set(set).where(eq(maintenanceTasks.id, id)).run();
    return getTask(tx, id, now)!;
  });
}

export function archiveTask(db: DbLike, id: number, now = Date.now()): TaskView {
  return db.transaction((tx) => {
    requireTask(tx, id);
    tx.update(maintenanceTasks).set({ archivedAt: now, updatedAt: now }).where(eq(maintenanceTasks.id, id)).run();
    return getTask(tx, id, now)!;
  });
}

export function unarchiveTask(db: DbLike, id: number, now = Date.now()): TaskView {
  return db.transaction((tx) => {
    requireTask(tx, id);
    tx.update(maintenanceTasks).set({ archivedAt: null, updatedAt: now }).where(eq(maintenanceTasks.id, id)).run();
    return getTask(tx, id, now)!;
  });
}

/**
 * A second "Mark done" within this window is the same job, not another one: repeated taps (seen
 * live: 51 entries in a minute) log nothing new. The screen shows "Done just now" with Undo for it.
 */
export const RECENT_DONE_MS = 10 * 60_000;

/**
 * Logs the job as done now by `memberId` (null = the owner); counting starts again from 0.
 * Within RECENT_DONE_MS of the last entry it returns that entry with `repeated: true` instead.
 */
export function markTaskDone(db: DbLike, input: MarkDoneInput, memberId: number | null, now = Date.now()): LogView & { repeated: boolean } {
  const v = parseInput(markDoneSchema, input);
  return db.transaction((tx) => {
    const task = requireTask(tx, v.taskId);
    if (task.archivedAt) throw new InventoryError("invalid", "That job is archived. Restore it first.");
    const view = getTask(tx, task.id, now)!;
    const latest = tx.select().from(maintenanceLog).where(eq(maintenanceLog.taskId, task.id)).orderBy(desc(maintenanceLog.doneAt), desc(maintenanceLog.id)).get();
    if (latest && now - latest.doneAt < RECENT_DONE_MS && now >= latest.doneAt) {
      // A note typed on the repeat is kept if the first tap had none.
      if (v.note && !latest.note) tx.update(maintenanceLog).set({ note: v.note }).where(eq(maintenanceLog.id, latest.id)).run();
      return { id: latest.id, taskId: latest.taskId, title: latest.title, targetName: view.targetName, doneAt: latest.doneAt, hoursSinceLast: latest.hoursSinceLast, note: v.note && !latest.note ? v.note : latest.note, createdByMemberId: latest.createdByMemberId, repeated: true };
    }
    const row = tx
      .insert(maintenanceLog)
      .values({
        taskId: task.id,
        printerId: task.printerId,
        accessoryId: task.accessoryId,
        title: task.title,
        doneAt: now,
        hoursSinceLast: Math.min(Math.round(view.usedHours * 10) / 10, 100_000),
        note: v.note ?? null,
        createdByMemberId: memberId,
        createdAt: now,
      })
      .returning()
      .get();
    return { id: row.id, taskId: row.taskId, title: row.title, targetName: view.targetName, doneAt: row.doneAt, hoursSinceLast: row.hoursSinceLast, note: row.note, createdByMemberId: row.createdByMemberId, repeated: false };
  });
}

/**
 * Undo of "Mark done": removes the job's latest log entry, only while it is recent (RECENT_DONE_MS),
 * so history can't be erased later from the job list. Counting goes back to the previous entry.
 */
export function undoTaskDone(db: DbLike, taskId: number, now = Date.now()): { title: string } {
  return db.transaction((tx) => {
    const task = requireTask(tx, taskId);
    const latest = tx.select().from(maintenanceLog).where(eq(maintenanceLog.taskId, task.id)).orderBy(desc(maintenanceLog.doneAt), desc(maintenanceLog.id)).get();
    if (!latest || now - latest.doneAt >= RECENT_DONE_MS || now < latest.doneAt) {
      throw new InventoryError("invalid", "Only a job marked done in the last 10 minutes can be undone.");
    }
    tx.delete(maintenanceLog).where(eq(maintenanceLog.id, latest.id)).run();
    return { title: task.title };
  });
}

/** Adds SPOOLROOM's suggested jobs a printer doesn't have yet (archived ones count as had). */
export function addSuggestedTasks(db: DbLike, printerId: number, memberId: number | null, now = Date.now()): number {
  return db.transaction((tx) => {
    const p = tx.select().from(printers).where(eq(printers.id, printerId)).get();
    if (!p || p.archivedAt) throw new InventoryError("not_found", "That printer doesn't exist.");
    let added = 0;
    for (const s of SUGGESTED_PRINTER_JOBS) {
      const r = tx
        .insert(maintenanceTasks)
        .values({
          printerId,
          title: s.title,
          intervalHours: s.intervalHours,
          hoursAtBaseline: 0,
          baselineAt: now,
          source: "suggested",
          suggestionKey: s.key,
          notes: s.notes || null,
          createdByMemberId: memberId,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing()
        .run();
      added += r.changes;
    }
    return added;
  });
}

/** Suggested jobs a printer doesn't have yet. */
export function missingSuggestions(db: DbLike, printerId: number): number {
  const have = new Set(
    db
      .select({ key: maintenanceTasks.suggestionKey })
      .from(maintenanceTasks)
      .where(eq(maintenanceTasks.printerId, printerId))
      .all()
      .map((r) => r.key),
  );
  return SUGGESTED_PRINTER_JOBS.filter((s) => !have.has(s.key)).length;
}

export function listLog(db: DbLike, opts: { limit?: number; taskId?: number } = {}): LogView[] {
  const ctx = context(db, Date.now());
  return db
    .select()
    .from(maintenanceLog)
    .where(opts.taskId !== undefined ? eq(maintenanceLog.taskId, opts.taskId) : undefined)
    .orderBy(desc(maintenanceLog.doneAt), desc(maintenanceLog.id))
    .limit(Math.min(Math.max(opts.limit ?? 50, 1), 500))
    .all()
    .map((r) => ({
      id: r.id,
      taskId: r.taskId,
      title: r.title,
      targetName: targetName(ctx, r.printerId, r.accessoryId),
      doneAt: r.doneAt,
      hoursSinceLast: r.hoursSinceLast,
      note: r.note,
      createdByMemberId: r.createdByMemberId,
    }));
}

// ---------------------------------------------------------------------------
// Suggested jobs for hotends and plates (src/lib/maintenance/accessory-suggestions.ts)
//
// Offered, never created on their own. Accept = a "suggested" job on that one item (hours may be
// changed); dismiss = the same row kept archived, so that suggestion is not offered again for that
// item (no extra table; "Restore" on the archived job would bring it back). A key that has any row
// for the item, archived or not, counts as had. Uniqueness is checked inside the transaction
// (better-sqlite3 is synchronous); the table's unique index only covers printer jobs.
// ---------------------------------------------------------------------------

function requireLiveAccessory(db: DbLike, id: number) {
  const a = db.select().from(accessories).where(eq(accessories.id, id)).get();
  if (!a || a.archivedAt) throw new InventoryError("not_found", "That hotend or plate doesn't exist.");
  return a;
}

function hadKeys(db: DbLike, accessoryId: number): Set<string> {
  return new Set(
    db
      .select({ key: maintenanceTasks.suggestionKey })
      .from(maintenanceTasks)
      .where(eq(maintenanceTasks.accessoryId, accessoryId))
      .all()
      .flatMap((r) => (r.key ? [r.key] : [])),
  );
}

/** Suggestions still on offer for one hotend or plate (none for an archived one). */
export function offeredAccessorySuggestions(db: DbLike, accessoryId: number): AccessorySuggestion[] {
  const a = db.select().from(accessories).where(eq(accessories.id, accessoryId)).get();
  if (!a || a.archivedAt) return [];
  const had = hadKeys(db, accessoryId);
  return suggestionsFor(a).filter((s) => !had.has(s.key));
}

function suggestionOf(input: AccessorySuggestionInput) {
  const v = parseInput(accessorySuggestionSchema, input);
  const s = findSuggestion(v.key);
  if (!s) throw new InventoryError("not_found", "That suggestion doesn't exist.");
  return { v, s };
}

function insertSuggested(tx: DbLike, accessoryId: number, s: AccessorySuggestion, hours: number, archived: boolean, memberId: number | null, now: number) {
  return tx
    .insert(maintenanceTasks)
    .values({
      accessoryId,
      title: s.title,
      intervalHours: hours,
      hoursAtBaseline: 0,
      baselineAt: now,
      source: "suggested",
      suggestionKey: s.key,
      notes: s.notes || null,
      archivedAt: archived ? now : null,
      createdByMemberId: memberId,
      createdAt: now,
      updatedAt: now,
    })
    .returning({ id: maintenanceTasks.id })
    .get();
}

/** Accepts one suggestion for one item. Counting starts now at 0 h; `intervalHours` overrides the default. */
export function acceptAccessorySuggestion(db: DbLike, input: AccessorySuggestionInput, memberId: number | null, now = Date.now()): TaskView {
  const { v, s } = suggestionOf(input);
  return db.transaction((tx) => {
    const a = requireLiveAccessory(tx, v.accessoryId);
    if (!suggestionsFor(a).some((x) => x.key === s.key)) throw new InventoryError("invalid", "That suggestion doesn't fit this item.");
    if (hadKeys(tx, a.id).has(s.key)) throw new InventoryError("invalid", "That suggestion was already added or dismissed.");
    const row = insertSuggested(tx, a.id, s, v.intervalHours ?? s.intervalHours, false, memberId, now);
    return getTask(tx, row.id, now)!;
  });
}

/** Dismisses one suggestion for one item so it is not offered again. */
export function dismissAccessorySuggestion(db: DbLike, input: AccessorySuggestionInput, memberId: number | null, now = Date.now()): { title: string } {
  const { v, s } = suggestionOf(input);
  return db.transaction((tx) => {
    const a = requireLiveAccessory(tx, v.accessoryId);
    if (!suggestionsFor(a).some((x) => x.key === s.key)) throw new InventoryError("invalid", "That suggestion doesn't fit this item.");
    if (!hadKeys(tx, a.id).has(s.key)) insertSuggested(tx, a.id, s, s.intervalHours, true, memberId, now);
    return { title: s.title };
  });
}
