import path from "node:path";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import type { Db } from "./client";

/** Applies every migration in ./drizzle. Safe to call on every start. */
export function runMigrations(db: Db, migrationsFolder = path.join(process.cwd(), "drizzle")): void {
  migrate(db, { migrationsFolder });
}
