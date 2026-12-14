/**
 * Projects: prints grouped under a name ("Garage shelves") to see what the whole thing took.
 *
 * - projects: one row per project. `status` is active or done (done keeps it, at the bottom of the
 *   list and out of the pickers). `note` is optional free text. `created_by_member_id` holds
 *   household_members.id (null = the owner), no FK, like the rest of the app.
 * - project_prints: which prints belong to which project. A print belongs to at most one project
 *   (unique print_job_id). Both FKs cascade: deleting a project only removes the grouping, never a
 *   print, a spool or a booking; a print job row is never deleted by SPOOLROOM, but if one ever is,
 *   its link goes with it.
 *
 * Not in the JSON backup (docs/how-it-works.md, "Projects"): the prints they group (printer_sync_print_jobs)
 * aren't in it either, so a restored link could point at nothing. Like the print history itself,
 * projects survive a wipe or restore of the inventory untouched. Timestamps are epoch ms.
 * Migration: CREATE TABLE / CREATE INDEX only.
 */
import { sql, type SQL } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, uniqueIndex, type AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import { printerSyncPrintJobs } from "./printer-sync";

function c(column: AnySQLiteColumn): SQL {
  return sql`${sql.identifier(column.name)}`;
}

export const PROJECT_STATUSES = ["active", "done"] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export const PROJECT_NAME_MAX = 80;
export const PROJECT_NOTE_MAX = 1000;

export const projects = sqliteTable(
  "projects",
  {
    id: integer("id").primaryKey(),
    name: text("name").notNull(),
    note: text("note"),
    status: text("status", { enum: PROJECT_STATUSES }).notNull().default("active"),
    /** When it was marked done (null while active). */
    doneAt: integer("done_at"),
    /** Who made it (household_members.id; null = the owner). */
    createdByMemberId: integer("created_by_member_id"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    index("projects_status_idx").on(t.status),
    check("projects_name_chk", sql`length(trim(${c(t.name)})) between 1 and ${sql.raw(String(PROJECT_NAME_MAX))}`),
    check("projects_note_chk", sql`${c(t.note)} is null or length(${c(t.note)}) <= ${sql.raw(String(PROJECT_NOTE_MAX))}`),
    check("projects_status_chk", sql`${c(t.status)} in ('active', 'done')`),
    check("projects_done_chk", sql`(${c(t.status)} = 'done') = (${c(t.doneAt)} is not null)`),
  ],
);

export const projectPrints = sqliteTable(
  "project_prints",
  {
    id: integer("id").primaryKey(),
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    printJobId: integer("print_job_id")
      .notNull()
      .references(() => printerSyncPrintJobs.id, { onDelete: "cascade" }),
    addedAt: integer("added_at").notNull(),
    /** Who added it (household_members.id; null = the owner). */
    addedByMemberId: integer("added_by_member_id"),
  },
  (t) => [uniqueIndex("project_prints_job_uq").on(t.printJobId), index("project_prints_project_idx").on(t.projectId)],
);

export type ProjectRow = typeof projects.$inferSelect;
export type ProjectPrintRow = typeof projectPrints.$inferSelect;
