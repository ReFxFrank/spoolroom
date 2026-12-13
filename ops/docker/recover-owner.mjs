#!/usr/bin/env node
// Owner account recovery, run ON THE SERVER inside the app container (needs shell access to the
// server; there is no email or web way to start it):
//
//   docker compose exec app node /app/ops/recover-owner.mjs            # print a one-time link
//   docker compose exec app node /app/ops/recover-owner.mjs --cancel   # revoke unused links
//
// Prints a link <APP_URL>/recover/<token> exactly once, to this terminal only (docker exec output
// never reaches the container log). The link works once, for 30 minutes: it lets whoever opens it
// set a new owner password (and add a passkey), then signs every other owner session out. Only the
// SHA-256 of the token is stored (table owner_recoveries); making a new link revokes the older
// unused ones. Safe while the app runs: SQLite WAL plus a busy timeout, one IMMEDIATE transaction.
//
// The app side (checking and using a link) is src/lib/auth/recovery.ts; the unit tests import the
// functions below, and e2e/recover.spec.ts runs this file as a command.

import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import Database from "better-sqlite3";

/** How long a recovery link works. Mirrored by RECOVERY_TTL_MS in src/lib/auth/recovery.ts. */
export const RECOVERY_TTL_MS = 30 * 60_000;
/** Unused links older than this (expired or revoked) are pruned when a new one is made. */
const PRUNE_UNUSED_AFTER_MS = 30 * 24 * 60 * 60_000;

/** @param {string} token */
function sha256Hex(token) {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/**
 * @param {import("better-sqlite3").Database} sqlite
 * @returns {string | null} what is missing, or null when the database is ready
 */
export function recoveryProblem(sqlite) {
  const table = sqlite.prepare("select 1 from sqlite_master where type = 'table' and name = 'owner_recoveries'").get();
  if (!table) return "this database has no owner_recoveries table yet. Update SPOOLROOM (and let it start once) first.";
  const owner = sqlite.prepare("select 1 from owner where id = 1").get();
  if (!owner) return "there is no owner account yet. Finish first-run setup at /setup with the SETUP_TOKEN instead.";
  return null;
}

/**
 * Makes a new recovery link and revokes every older unused one, in one IMMEDIATE transaction.
 * Returns the raw token (shown once, never stored) and when it stops working.
 *
 * @param {import("better-sqlite3").Database} sqlite
 * @param {{ now?: number }} [opts]
 * @returns {{ token: string, expiresAt: number, revoked: number }}
 */
export function issueOwnerRecovery(sqlite, opts = {}) {
  const now = opts.now ?? Date.now();
  const problem = recoveryProblem(sqlite);
  if (problem) throw new Error(problem);
  const token = randomBytes(32).toString("base64url");
  const expiresAt = now + RECOVERY_TTL_MS;
  const run = sqlite.transaction(() => {
    sqlite.prepare("delete from owner_recoveries where used_at is null and expires_at < ?").run(now - PRUNE_UNUSED_AFTER_MS);
    const revoked = sqlite
      .prepare("update owner_recoveries set revoked_at = ? where used_at is null and revoked_at is null and expires_at > ?")
      .run(now, now).changes;
    sqlite
      .prepare("insert into owner_recoveries (token_hash, created_at, expires_at) values (?, ?, ?)")
      .run(sha256Hex(token), now, expiresAt);
    return revoked;
  });
  const revoked = run.immediate();
  return { token, expiresAt, revoked };
}

/**
 * Revokes every unused, unexpired recovery link. Returns how many.
 *
 * @param {import("better-sqlite3").Database} sqlite
 * @param {{ now?: number }} [opts]
 */
export function cancelOwnerRecoveries(sqlite, opts = {}) {
  const now = opts.now ?? Date.now();
  const table = sqlite.prepare("select 1 from sqlite_master where type = 'table' and name = 'owner_recoveries'").get();
  if (!table) return 0;
  return sqlite
    .prepare("update owner_recoveries set revoked_at = ? where used_at is null and revoked_at is null and expires_at > ?")
    .run(now, now).changes;
}

/**
 * The link for a token: `<APP_URL origin>/recover/<token>`, or a placeholder origin when APP_URL is
 * unset or malformed.
 *
 * @param {string | undefined} appUrl
 * @param {string} token
 * @returns {{ url: string, hasOrigin: boolean }}
 */
export function recoveryUrl(appUrl, token) {
  let origin = null;
  try {
    if (appUrl?.trim()) origin = new URL(appUrl.trim()).origin;
  } catch {
    origin = null;
  }
  if (!origin || origin === "null") return { url: `<your SPOOLROOM address>/recover/${token}`, hasOrigin: false };
  return { url: `${origin}/recover/${token}`, hasOrigin: true };
}

/** @param {string} message @returns {never} */
function fail(message) {
  console.error(`[recover-owner] ${message}`);
  process.exit(1);
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(
      [
        "usage: node /app/ops/recover-owner.mjs [--cancel]",
        "",
        "  (no option)  print a one-time owner recovery link (works once, for 30 minutes)",
        "  --cancel     revoke every unused recovery link",
      ].join("\n"),
    );
    return;
  }
  const unknown = args.filter((a) => a !== "--cancel");
  if (unknown.length) fail(`unknown option ${JSON.stringify(unknown[0])} (try --help)`);

  const file = process.env.DATABASE_PATH;
  if (!file) fail("DATABASE_PATH is not set");
  if (!fs.existsSync(file)) fail(`database ${path.resolve(file)} does not exist`);

  const sqlite = new Database(file, { fileMustExist: true });
  try {
    // The app keeps running: wait for its writes instead of failing with SQLITE_BUSY.
    sqlite.pragma("busy_timeout = 10000");
    sqlite.pragma("foreign_keys = ON");

    if (args.includes("--cancel")) {
      const n = cancelOwnerRecoveries(sqlite);
      console.log(n === 0 ? "No unused recovery links. Nothing to cancel." : `Cancelled ${n} unused recovery link${n === 1 ? "" : "s"}.`);
      return;
    }

    const problem = recoveryProblem(sqlite);
    if (problem) fail(problem);
    const { token, expiresAt, revoked } = issueOwnerRecovery(sqlite);
    const { url, hasOrigin } = recoveryUrl(process.env.APP_URL, token);
    const until = new Date(expiresAt);
    const lines = [
      "",
      "SPOOLROOM owner recovery link (shown once, works once, for 30 minutes):",
      "",
      `  ${url}`,
      "",
      `Valid until ${until.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })} (${until.toISOString()}).`,
    ];
    if (!hasOrigin) lines.push("APP_URL is not set in the app's environment: put your SPOOLROOM https address in front of /recover/.");
    if (revoked > 0) lines.push(`The ${revoked === 1 ? "older unused link no longer works" : `${revoked} older unused links no longer work`}.`);
    lines.push(
      "",
      "Open it yourself in your browser. Anyone who has this link can take over the owner account:",
      "don't paste it into chat, email or a ticket. Using it sets a new owner password and signs the",
      "owner out everywhere else. To cancel it: node /app/ops/recover-owner.mjs --cancel",
      "",
    );
    console.log(lines.join("\n"));
  } finally {
    sqlite.close();
  }
}

// Run only as a command, not when the tests import the functions above.
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    main();
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}
