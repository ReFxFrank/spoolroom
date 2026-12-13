#!/usr/bin/env node
// Consistent online backup of the live SQLite database, run inside the app container by
// ops/server/backup.sh:
//
//   node /app/ops/sqlite-backup.mjs /data/.backup-staging/spoolroom-<stamp>.db
//
// Uses SQLite's online backup API (better-sqlite3 db.backup()), which is safe while the app
// is writing (WAL mode), then runs an integrity check on the copy. Exits non-zero on failure.

import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

const source = process.env.DATABASE_PATH;
const dest = process.argv[2];

if (!source) fail("DATABASE_PATH is not set");
if (!dest) fail("usage: sqlite-backup.mjs <destination-file>");
if (!fs.existsSync(source)) fail(`database ${source} does not exist`);
if (fs.existsSync(dest)) fail(`destination ${dest} already exists`);

fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });

const started = Date.now();
const db = new Database(source, { fileMustExist: true });
db.pragma("busy_timeout = 10000");
try {
  await db.backup(dest);
} finally {
  db.close();
}

const copy = new Database(dest, { fileMustExist: true });
try {
  // The backup is a standalone file; switch it out of WAL so it is a single self-contained file.
  copy.pragma("journal_mode = DELETE");
  const result = copy.pragma("integrity_check", { simple: true });
  if (result !== "ok") {
    copy.close();
    fs.rmSync(dest, { force: true });
    fail(`integrity_check on the backup returned: ${String(result)}`);
  }
} finally {
  if (copy.open) copy.close();
}

const { size } = fs.statSync(dest);
console.log(`[sqlite-backup] ${dest} (${size} bytes) in ${Date.now() - started} ms, integrity ok`);

/** @param {string} message @returns {never} */
function fail(message) {
  console.error(`[sqlite-backup] ${message}`);
  process.exit(1);
}
