/**
 * Projects (server-only, synchronous): prints grouped under a name, and what the group took.
 *
 * A project only groups prints (project_prints, one project per print). Its figures are read from
 * print history (printer_sync_print_jobs / printer_sync_print_usage) with print history's own rules
 * (src/lib/prints/service.ts, cost.ts): nothing here books grams, touches spools or talks to a
 * printer. Deleting a project removes the grouping only. Every read costs a fixed number of queries
 * whatever the number of projects or prints (test/perf/query-count.test.ts).
 *
 * Open to every household member (the actions call requireSession only); who made a project and who
 * added a print are kept as household_members.id (null = the owner).
 */
import "server-only";
import { asc, desc, eq, inArray, ne } from "drizzle-orm";
import { printerSyncPrintJobs, printerSyncPrintUsage } from "@/db/schema/printer-sync";
import { PROJECT_NAME_MAX, PROJECT_NOTE_MAX, projectPrints, projects, type ProjectRow, type ProjectStatus } from "@/db/schema/projects";
import type { Db, DbLike } from "@/lib/inventory/db";
import { InventoryError } from "@/lib/inventory/errors";
import { getSettings } from "@/lib/inventory/settings";
import { printCost } from "@/lib/prints/cost";
import { printDurationMs, printOutcome } from "@/lib/prints/models";
import { costOfUsage, loadPrintSpools, usageByJob, usageColumns, type UsageRow } from "@/lib/prints/service";
import { cleanProjectName, projectNameKey, projectTotals, type ProjectPrintFigure, type ProjectTotals } from "./totals";

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export interface ProjectSummary {
  id: number;
  name: string;
  note: string | null;
  status: ProjectStatus;
  doneAt: number | null;
  createdAt: number;
  updatedAt: number;
  createdByMemberId: number | null;
  totals: ProjectTotals;
}

export interface ProjectOption {
  id: number;
  name: string;
  status: ProjectStatus;
}

/**
 * Per-print figures of every print in these projects (all projects when `ids` is null), by project.
 * Five to seven queries whatever the number of projects and prints.
 */
function figuresByProject(db: DbLike, ids: readonly number[] | null, appCurrency: string): Map<number, ProjectPrintFigure[]> {
  const out = new Map<number, ProjectPrintFigure[]>();
  if (ids !== null && ids.length === 0) return out;
  const scope = ids === null ? undefined : inArray(projectPrints.projectId, [...ids]);
  const jobs = db
    .select({
      projectId: projectPrints.projectId,
      id: printerSyncPrintJobs.id,
      status: printerSyncPrintJobs.status,
      result: printerSyncPrintJobs.result,
      cloudStatus: printerSyncPrintJobs.cloudStatus,
      startedAt: printerSyncPrintJobs.startedAt,
      endedAt: printerSyncPrintJobs.endedAt,
    })
    .from(projectPrints)
    .innerJoin(printerSyncPrintJobs, eq(projectPrints.printJobId, printerSyncPrintJobs.id))
    .where(scope)
    .all();
  if (jobs.length === 0) return out;
  const usage: UsageRow[] = db
    .select(usageColumns)
    .from(printerSyncPrintUsage)
    .innerJoin(projectPrints, eq(projectPrints.printJobId, printerSyncPrintUsage.jobId))
    .where(scope)
    .orderBy(asc(printerSyncPrintUsage.id))
    .all();
  const spoolsById = loadPrintSpools(
    db,
    usage.map((u) => u.spoolId).filter((v): v is number => v !== null),
    appCurrency,
  );
  const byJob = usageByJob(usage);
  for (const j of jobs) {
    const rows = byJob.get(j.id) ?? [];
    const c = printCost(rows.map((u) => ({ grams: u.grams, cost: costOfUsage(u, spoolsById) })));
    const colors: ProjectPrintFigure["colors"][number][] = [];
    let unassignedG = 0;
    for (const u of rows) {
      const s = u.spoolId !== null ? spoolsById.get(u.spoolId) : undefined;
      if (s) colors.push({ productId: s.productId, colorName: s.colorName, hex: s.hex, grams: u.grams });
      else if (u.grams > 0) unassignedG += u.grams;
    }
    const list = out.get(j.projectId) ?? [];
    list.push({
      outcome: printOutcome(j),
      startedAt: j.startedAt,
      durationMs: printDurationMs(j.startedAt, j.endedAt),
      grams: rows.length ? rows.reduce((s, u) => s + u.grams, 0) : null,
      cost: c.sum,
      costState: c.state,
      colors,
      unassignedG,
    });
    out.set(j.projectId, list);
  }
  return out;
}

function summaryOf(p: ProjectRow, figures: readonly ProjectPrintFigure[], appCurrency: string): ProjectSummary {
  return {
    id: p.id,
    name: p.name,
    note: p.note,
    status: p.status,
    doneAt: p.doneAt,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    createdByMemberId: p.createdByMemberId,
    totals: projectTotals(figures, appCurrency),
  };
}

/** Last activity: the newest print, else when the project was made. */
function activityAt(s: ProjectSummary): number {
  return Math.max(s.totals.lastPrintAt ?? 0, s.createdAt);
}

/** /projects: every project with its totals; active first, then done, each newest activity first. */
export function listProjects(db: DbLike): { projects: ProjectSummary[]; currency: string } {
  const appCurrency = getSettings(db).currency;
  const rows = db.select().from(projects).all();
  const figures = figuresByProject(db, null, appCurrency);
  const list = rows.map((p) => summaryOf(p, figures.get(p.id) ?? [], appCurrency));
  list.sort(
    (a, b) =>
      (a.status === b.status ? 0 : a.status === "active" ? -1 : 1) ||
      (a.status === "done" ? (b.doneAt ?? 0) - (a.doneAt ?? 0) : 0) ||
      activityAt(b) - activityAt(a) ||
      b.id - a.id,
  );
  return { projects: list, currency: appCurrency };
}

/** One project with its totals, or null. */
export function getProject(db: DbLike, id: number): ProjectSummary | null {
  if (!Number.isInteger(id) || id <= 0) return null;
  const row = db.select().from(projects).where(eq(projects.id, id)).get();
  if (!row) return null;
  const appCurrency = getSettings(db).currency;
  return summaryOf(row, figuresByProject(db, [id], appCurrency).get(id) ?? [], appCurrency);
}

/** For pickers and the Prints filter: active projects first (newest first), then done ones. One query. */
export function listProjectOptions(db: DbLike): ProjectOption[] {
  return db
    .select({ id: projects.id, name: projects.name, status: projects.status })
    .from(projects)
    .orderBy(asc(projects.status), desc(projects.createdAt), desc(projects.id))
    .all();
}

/** The project a print is in, or null. One query. */
export function projectOfPrint(db: DbLike, printJobId: number): ProjectOption | null {
  return (
    db
      .select({ id: projects.id, name: projects.name, status: projects.status })
      .from(projectPrints)
      .innerJoin(projects, eq(projectPrints.projectId, projects.id))
      .where(eq(projectPrints.printJobId, printJobId))
      .get() ?? null
  );
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

export interface ProjectInput {
  name: string;
  note?: string | null;
}

function cleanInput(input: ProjectInput): { name: string; note: string | null } {
  const name = cleanProjectName(input.name ?? "");
  if (!name) throw new InventoryError("invalid", "Give the project a name.", "name");
  if (name.length > PROJECT_NAME_MAX) throw new InventoryError("invalid", `Keep the name under ${PROJECT_NAME_MAX + 1} characters.`, "name");
  const note = (input.note ?? "").replace(/\r\n/g, "\n").trim();
  if (note.length > PROJECT_NOTE_MAX) throw new InventoryError("invalid", `Keep the note under ${PROJECT_NOTE_MAX + 1} characters.`, "note");
  return { name, note: note || null };
}

function assertNameFree(db: DbLike, name: string, exceptId: number | null): void {
  const key = projectNameKey(name);
  const others = db
    .select({ name: projects.name })
    .from(projects)
    .where(exceptId === null ? undefined : ne(projects.id, exceptId))
    .all();
  if (others.some((o) => projectNameKey(o.name) === key)) {
    throw new InventoryError("conflict", `There is already a project called "${name}".`, "name");
  }
}

function requireProject(db: DbLike, id: number): ProjectRow {
  const row = Number.isInteger(id) && id > 0 ? db.select().from(projects).where(eq(projects.id, id)).get() : undefined;
  if (!row) throw new InventoryError("not_found", "That project doesn't exist any more.");
  return row;
}

export function createProject(db: Db, input: ProjectInput, byMemberId: number | null, now: number = Date.now()): ProjectRow {
  const clean = cleanInput(input);
  assertNameFree(db, clean.name, null);
  return db
    .insert(projects)
    .values({ name: clean.name, note: clean.note, status: "active", createdByMemberId: byMemberId, createdAt: now, updatedAt: now })
    .returning()
    .get();
}

export function updateProject(db: Db, id: number, input: ProjectInput, now: number = Date.now()): ProjectRow {
  requireProject(db, id);
  const clean = cleanInput(input);
  assertNameFree(db, clean.name, id);
  return db.update(projects).set({ name: clean.name, note: clean.note, updatedAt: now }).where(eq(projects.id, id)).returning().get();
}

export function setProjectStatus(db: Db, id: number, status: ProjectStatus, now: number = Date.now()): ProjectRow {
  const row = requireProject(db, id);
  if (row.status === status) return row;
  return db
    .update(projects)
    .set({ status, doneAt: status === "done" ? now : null, updatedAt: now })
    .where(eq(projects.id, id))
    .returning()
    .get();
}

/** Deletes the project and its grouping. Prints, spools and bookings stay exactly as they were. */
export function deleteProject(db: Db, id: number): void {
  requireProject(db, id);
  db.transaction((tx) => {
    tx.delete(projectPrints).where(eq(projectPrints.projectId, id)).run();
    tx.delete(projects).where(eq(projects.id, id)).run();
  });
}

/**
 * Puts these prints in a project (moving them out of any other one), or takes them out of their
 * project when `projectId` is null. Returns how many prints it changed. Unknown print ids are an
 * error (nothing is saved).
 */
export function setPrintsProject(
  db: Db,
  printJobIds: readonly number[],
  projectId: number | null,
  byMemberId: number | null,
  now: number = Date.now(),
): number {
  const ids = [...new Set(printJobIds.filter((id) => Number.isInteger(id) && id > 0))];
  if (ids.length === 0) throw new InventoryError("invalid", "Pick at least one print.");
  return db.transaction((tx) => {
    if (projectId !== null) requireProject(tx, projectId);
    const found = tx.select({ id: printerSyncPrintJobs.id }).from(printerSyncPrintJobs).where(inArray(printerSyncPrintJobs.id, ids)).all();
    if (found.length !== ids.length) throw new InventoryError("not_found", "One of those prints doesn't exist any more.");
    const current = new Map(
      tx
        .select({ printJobId: projectPrints.printJobId, projectId: projectPrints.projectId })
        .from(projectPrints)
        .where(inArray(projectPrints.printJobId, ids))
        .all()
        .map((r) => [r.printJobId, r.projectId]),
    );
    let changed = 0;
    if (projectId === null) {
      const inSome = ids.filter((id) => current.has(id));
      if (inSome.length) {
        tx.delete(projectPrints).where(inArray(projectPrints.printJobId, inSome)).run();
        const touched = [...new Set(inSome.map((id) => current.get(id)!))];
        tx.update(projects).set({ updatedAt: now }).where(inArray(projects.id, touched)).run();
      }
      return inSome.length;
    }
    const moving = ids.filter((id) => current.get(id) !== projectId);
    for (const id of moving) {
      tx.insert(projectPrints)
        .values({ projectId, printJobId: id, addedAt: now, addedByMemberId: byMemberId })
        .onConflictDoUpdate({ target: projectPrints.printJobId, set: { projectId, addedAt: now, addedByMemberId: byMemberId } })
        .run();
      changed++;
    }
    if (changed) {
      const touched = [projectId, ...new Set(moving.map((id) => current.get(id)).filter((v): v is number => v !== undefined))];
      tx.update(projects).set({ updatedAt: now }).where(inArray(projects.id, touched)).run();
    }
    return changed;
  });
}

