import "server-only";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import * as schema from "./schema";

export type Db = BetterSQLite3Database<typeof schema>;

/** Opens a SQLite file with the pragmas the app relies on (WAL, foreign keys). */
export function openDatabase(file: string): { sqlite: Database.Database; db: Db } {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const sqlite = new Database(file);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("busy_timeout = 5000");
  sqlite.pragma("synchronous = NORMAL");
  return { sqlite, db: drizzle(sqlite, { schema }) };
}

const globalForDb = globalThis as unknown as { __spoolroomDb?: { sqlite: Database.Database; db: Db } };

/** Process-wide connection to DATABASE_PATH (default ./data/spoolroom.db). */
export function getDb(): Db {
  if (!globalForDb.__spoolroomDb) {
    globalForDb.__spoolroomDb = openDatabase(process.env.DATABASE_PATH ?? "./data/spoolroom.db");
  }
  return globalForDb.__spoolroomDb.db;
}
