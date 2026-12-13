/**
 * Test helper: a fresh SQLite database with the real ./drizzle migrations applied (the same path
 * production takes), in memory by default or as a file in a temp dir (for VACUUM INTO snapshots).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDatabase, type Db } from "@/db/client";
import { runMigrations } from "@/db/migrate";

export interface TestDb {
  db: Db;
  sqlite: ReturnType<typeof openDatabase>["sqlite"];
  dir: string | null;
  file: string;
  close: () => void;
}

export function openTestDb(opts: { file?: boolean } = {}): TestDb {
  const dir = opts.file ? fs.mkdtempSync(path.join(os.tmpdir(), "spoolroom-test-")) : null;
  const file = dir ? path.join(dir, "spoolroom.db") : ":memory:";
  const { sqlite, db } = openDatabase(file);
  runMigrations(db, path.join(process.cwd(), "drizzle"));
  return {
    db,
    sqlite,
    dir,
    file,
    close: () => {
      sqlite.close();
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
