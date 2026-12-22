import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openDatabase } from "@/db/client";
import { runMigrations } from "@/db/migrate";
import { isKnownDeviceTokenFor } from "@/lib/auth/known-device";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { checkRateLimit } from "@/lib/auth/rate-limit";
import { isSessionTokenValid, validateSessionToken } from "@/lib/auth/session-store";
import { generateToken, hashToken } from "@/lib/auth/tokens";
import { createAuthenticationOptions, verifyAuthentication } from "@/lib/auth/webauthn";
import { approvePairing, authenticateTvToken, pollPairing, startPairing } from "@/lib/tv/pairing";
import { buildDashboard } from "@/lib/tv/dashboard";
import { FakeAuthenticator } from "../auth/fake-authenticator";
import { SEED_P2S_SERIAL, SEED_SYNC_ENV, seedTvDashboard } from "../tv/dashboard-seed";
import { createAccessories, installAccessory, installedOnPrinters } from "@/lib/accessories/service";
import { exportBackup } from "@/lib/inventory/backup";
import { createTask, markTaskDone } from "@/lib/maintenance/service";
import { evaluateAlerts } from "@/lib/alerts/evaluate";
import { setStockRule } from "@/lib/accessories/service";
import { createProduct, setStaple } from "@/lib/inventory/products";
import { changeSpoolStatus, createSpools, setRemainingManually } from "@/lib/inventory/spools";
import { listShopping } from "@/lib/shopping/service";
import { listAccessoryCatalog, seedAccessoryCatalog } from "@/lib/accessories/catalog";
import { accessoryPictures, backfillOfficial, productPictures, setOwnPictureUpload } from "@/lib/pictures/service";

// Phase 0 gate: the checked-in ./drizzle migrations run clean on an empty database.
const MIGRATIONS = path.join(process.cwd(), "drizzle");

const EXPECTED_TABLES = [
  // auth
  "auth_challenges",
  "household_invites",
  "household_members",
  "known_devices",
  "login_attempts",
  "owner",
  "sessions",
  "webauthn_credentials",
  // inventory
  "ams_units",
  "app_settings",
  "barcodes",
  "brands",
  "locations",
  "printers",
  "products",
  "purchases",
  "reorder_rules",
  "spools",
  "usage_events",
  // catalog cache (Phase 3)
  "catalog_gtins",
  "catalog_items",
  "catalog_sources",
  // label photo spend log (Phase 4)
  "label_photo_calls",
  // printer sync (Phase 5)
  "printer_sync_account",
  "printer_sync_ams_baselines",
  "printer_sync_devices",
  "printer_sync_log",
  "printer_sync_print_jobs",
  "printer_sync_print_usage",
  "printer_sync_prompts",
  "printer_sync_rfid_tags",
  "printer_sync_settings",
  "printer_sync_slot_assignments",
  "printer_sync_state",
  "printer_sync_trays",
  // Roku TV pairing (0005)
  "tv_devices",
  "tv_pairings",
  // Accessories and maintenance (0006)
  "accessories",
  "accessory_installs",
  "accessory_stock_rules",
  "maintenance_log",
  "maintenance_tasks",
  "printer_maintenance",
  "printer_nozzle_reports",
  // Shopping list and alerts (0007)
  "alert_config",
  "alerts",
  "push_subscriptions",
  "shopping_items",
  // Pictures and the build plate / hotend catalog (0008)
  "accessory_catalog_items",
  "item_pictures",
  // Offline write queue idempotency keys (0009, Phase 7)
  "offline_writes",
  // Drying log (0011)
  "drying_session_spools",
  "drying_sessions",
  // Per-person alert read state (0013)
  "alert_reads",
  // Any-brand staples: a rule per filament type + color (0014)
  "staple_groups",
  // English titles for print names in other scripts (0015)
  "name_translations",
  // Owner account recovery links made on the server (0016)
  "owner_recoveries",
  // Home Assistant read-only tokens (0019)
  "ha_tokens",
  // Projects: prints grouped under a name (0021)
  "project_prints",
  "projects",
  // Sale alerts for staples: the price watch cache (0021)
  "sale_watches",
  "sale_price_history",
  // Print queue (0021)
  "print_queue_items",
];

const tmpDirs: string[] = [];
afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function freshFileDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spoolroom-mig-"));
  tmpDirs.push(dir);
  return openDatabase(path.join(dir, "nested", "spoolroom.db"));
}

describe("checked-in migrations", () => {
  it("apply cleanly to an empty file database in WAL mode", () => {
    const { sqlite, db } = freshFileDb();
    try {
      runMigrations(db, MIGRATIONS);

      const tables = sqlite
        .prepare(
          "select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '__drizzle%' order by name",
        )
        .all()
        .map((r) => (r as { name: string }).name);
      expect(tables).toEqual([...EXPECTED_TABLES].sort());

      expect(sqlite.pragma("journal_mode", { simple: true })).toBe("wal");
      expect(sqlite.pragma("foreign_keys", { simple: true })).toBe(1);
      expect(sqlite.pragma("foreign_key_check")).toEqual([]);
      expect(sqlite.pragma("integrity_check", { simple: true })).toBe("ok");
    } finally {
      sqlite.close();
    }
  });

  it("are idempotent: a second run on the same database is a no-op", () => {
    const { sqlite, db } = freshFileDb();
    try {
      runMigrations(db, MIGRATIONS);
      const count = () =>
        (sqlite.prepare("select count(*) as n from __drizzle_migrations").get() as { n: number }).n;
      const first = count();
      runMigrations(db, MIGRATIONS);
      expect(count()).toBe(first);
      expect(first).toBe(fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).length);
    } finally {
      sqlite.close();
    }
  });
});

describe("migration safety", () => {
  // Drizzle's migrator runs every pending migration inside one transaction with foreign keys on, so
  // PRAGMA foreign_keys=OFF is a no-op there and a table rebuild (DROP TABLE products / brands /
  // barcodes ...) would cascade or abort on production data. Everything after the first migration
  // must be additive: CREATE TABLE, CREATE INDEX, and ALTER TABLE ... ADD of a plain nullable column
  // (no NOT NULL, no REFERENCES: SQLite adds those without a rebuild only in narrow cases, and
  // drizzle-kit would rebuild the table instead).
  const ADD_NULLABLE_COLUMN = /^ALTER TABLE `[a-z_]+` ADD (COLUMN )?`[a-z_]+` (integer|text|real|blob|numeric);?$/;
  // The only rebuilds ever allowed, each approved by the owner and each of a table no other table
  // references (so DROP TABLE can't cascade): 0012 rebuilds `alerts` to add the drying_done kind to
  // its CHECK (the owner, 2026-12-13). Its rows are copied over; the upgrade test below proves it.
  const APPROVED_REBUILDS: Record<string, string> = { "0012_fantastic_talon.sql": "alerts" };
  const rebuildStatement = (table: string) =>
    new RegExp(
      [
        `^PRAGMA foreign_keys=(OFF|ON);?$`,
        `^CREATE TABLE \`__new_${table}\` \\(`,
        `^INSERT INTO \`__new_${table}\`\\([^)]*\\) SELECT .* FROM \`${table}\`;?$`,
        `^DROP TABLE \`${table}\`;?$`,
        `^ALTER TABLE \`__new_${table}\` RENAME TO \`${table}\`;?$`,
      ].join("|"),
      "s",
    );

  it("every migration after the first only creates tables and indexes or adds nullable columns", () => {
    const files = fs
      .readdirSync(MIGRATIONS)
      .filter((f) => f.endsWith(".sql"))
      .sort()
      .slice(1);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const statements = fs
        .readFileSync(path.join(MIGRATIONS, file), "utf8")
        .split("--> statement-breakpoint")
        .map((s) => s.trim())
        .filter(Boolean);
      const rebuilt = APPROVED_REBUILDS[file];
      for (const statement of statements) {
        if (rebuilt && rebuildStatement(rebuilt).test(statement)) continue;
        if (/^ALTER TABLE/i.test(statement)) {
          expect(statement, `${file}: ${statement.slice(0, 80)}`).toMatch(ADD_NULLABLE_COLUMN);
          continue;
        }
        expect(statement, `${file}: ${statement.slice(0, 80)}`).toMatch(/^CREATE (UNIQUE )?(TABLE|INDEX) /);
        expect(statement, file).not.toMatch(/\b(DROP|ALTER)\s+TABLE\b|\bPRAGMA\b|\bINSERT\s+INTO\b|__new_/i);
      }
    }
  });

  // Checked on the schema as it stood when the rebuild ran: a table added later (alert_reads, 0013)
  // may reference the rebuilt table, since the rebuild never runs over it.
  it("no table references a table an approved migration rebuilds, when it is rebuilt", () => {
    for (const [file, rebuilt] of Object.entries(APPROVED_REBUILDS)) {
      const { sqlite, db } = freshFileDb();
      try {
        runMigrations(db, migrationsUpTo(file.replace(/\.sql$/, "")));
        const tables = (sqlite.prepare("select name from sqlite_master where type = 'table'").all() as { name: string }[]).map((r) => r.name);
        for (const table of tables) {
          const fks = sqlite.prepare(`pragma foreign_key_list("${table}")`).all() as { table: string }[];
          expect(fks.map((f) => f.table), `${table} references ${rebuilt} (${file})`).not.toContain(rebuilt);
        }
      } finally {
        sqlite.close();
      }
    }
  });

  it("the ADD COLUMN rule accepts plain nullable columns only", () => {
    expect("ALTER TABLE `sessions` ADD `member_id` integer;").toMatch(ADD_NULLABLE_COLUMN);
    expect("ALTER TABLE `sessions` ADD `member_id` integer NOT NULL;").not.toMatch(ADD_NULLABLE_COLUMN);
    expect("ALTER TABLE `sessions` ADD `member_id` integer REFERENCES `household_members`(`id`);").not.toMatch(ADD_NULLABLE_COLUMN);
    expect("ALTER TABLE `sessions` DROP COLUMN `member_id`;").not.toMatch(ADD_NULLABLE_COLUMN);
    expect("ALTER TABLE `sessions` RENAME TO `x`;").not.toMatch(ADD_NULLABLE_COLUMN);
  });
});

/**
 * seedTvDashboard on a database at an older migration. Today's services write every current column
 * of the tables they touch (a print job's notified_at, 0017, comes back from INSERT ... RETURNING),
 * which an older schema doesn't have, and printer sync swallows that error, so the seed would
 * silently write no print jobs. The newer columns are added for the seed and dropped again (none is
 * indexed), so the database is a true older one when the test dumps it. 0020 added plan_grams_json and
 * runout_warned_at (the run-out warning) to the same table.
 */
function seedOnOldSchema(live: { sqlite: ReturnType<typeof openDatabase>["sqlite"]; db: ReturnType<typeof openDatabase>["db"] }, opts: Parameters<typeof seedTvDashboard>[1]) {
  const later = [
    { table: "printer_sync_print_jobs", column: "notified_at", type: "integer" },
    { table: "printer_sync_print_jobs", column: "plan_grams_json", type: "text" },
    { table: "printer_sync_print_jobs", column: "runout_warned_at", type: "integer" },
  ].filter(
    (c) => !(live.sqlite.prepare(`pragma table_info("${c.table}")`).all() as { name: string }[]).some((col) => col.name === c.column),
  );
  for (const c of later) live.sqlite.exec(`alter table "${c.table}" add "${c.column}" ${c.type}`);
  seedTvDashboard(live.db, opts);
  for (const c of later) live.sqlite.exec(`alter table "${c.table}" drop column "${c.column}"`);
}

/** A copy of ./drizzle holding only the migrations up to and including `lastTag`. */
function migrationsUpTo(lastTag: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spoolroom-mig-src-"));
  tmpDirs.push(dir);
  fs.mkdirSync(path.join(dir, "meta"));
  const journal = JSON.parse(fs.readFileSync(path.join(MIGRATIONS, "meta", "_journal.json"), "utf8")) as {
    entries: { tag: string }[];
  };
  const cut = journal.entries.findIndex((e) => e.tag === lastTag);
  expect(cut).toBeGreaterThanOrEqual(0);
  journal.entries = journal.entries.slice(0, cut + 1);
  fs.writeFileSync(path.join(dir, "meta", "_journal.json"), JSON.stringify(journal));
  for (const e of journal.entries) fs.copyFileSync(path.join(MIGRATIONS, `${e.tag}.sql`), path.join(dir, `${e.tag}.sql`));
  return dir;
}

// Phase 4 -> household members: the live database (migrations 0000-0002, real owner, sessions,
// passkeys and inventory) takes 0003 without losing or changing a row, the old rows read as the
// owner's (member_id / created_by_member_id null), and the owner's existing password, session,
// known device and passkey still authenticate afterwards.
describe("upgrading a Phase 4 database", () => {
  it("keeps every row, old rows belong to the owner, and the owner still signs in", async () => {
    const ORIGIN = "http://localhost:3000";
    const rp = { rpID: "localhost", rpName: "SPOOLROOM", origin: ORIGIN };
    const ownerPassword = "the owner's phase 4 password";
    const ownerHash = await hashPassword(ownerPassword);
    const sessionToken = generateToken(32);
    const deviceToken = generateToken(32);
    const ownerMac = new FakeAuthenticator(ORIGIN, "localhost");
    ownerMac.userHandle = "owner-handle";

    const phase4 = freshFileDb();
    runMigrations(phase4.db, migrationsUpTo("0002_misty_ted_forrester"));
    const now = Date.now();
    const s = phase4.sqlite;
    s.prepare("insert into owner (id, password_hash, webauthn_user_id, created_at, updated_at) values (1, ?, 'owner-handle', ?, ?)").run(ownerHash, now, now);
    s.prepare("insert into sessions (id, created_at, expires_at, last_seen_at) values (?, ?, ?, ?)").run(hashToken(sessionToken), now, now + 1e9, now);
    s.prepare("insert into known_devices (id, created_at, last_seen_at, expires_at) values (?, ?, ?, ?)").run(hashToken(deviceToken), now, now, now + 1e9);
    s.prepare(
      "insert into webauthn_credentials (id, public_key, counter, device_type, backed_up, nickname, created_at) values (?, ?, 0, 'multiDevice', 1, 'Mac', ?)",
    ).run(ownerMac.id, ownerMac.cosePublicKey, now);
    s.prepare("insert into login_attempts (ip, kind, at, success) values ('198.51.100.7', 'password', ?, 0)").run(now);
    s.prepare("insert into brands (id, name, created_at, updated_at) values (1, 'Polymaker', ?, ?)").run(now, now);
    s.prepare(
      "insert into products (id, brand_id, material, color_name, net_weight_g, created_at, updated_at) values (1, 1, 'PLA', 'Teal', 1000, ?, ?)",
    ).run(now, now);
    s.prepare("insert into purchases (id, vendor, created_at, updated_at) values (1, 'Store', ?, ?)").run(now, now);
    s.prepare(
      "insert into spools (id, seq, code, product_id, purchase_id, status, initial_net_g, remaining_g, remaining_source, created_at, updated_at) values (1, 1, 'S-0001', 1, 1, 'sealed', 1000, 1000, 'estimate', ?, ?)",
    ).run(now, now);
    s.prepare("insert into usage_events (spool_id, kind, occurred_at, remaining_g, created_at) values (1, 'initial', ?, 1000, ?)").run(now, now);

    const dump = (sqlite: typeof s) =>
      Object.fromEntries(
        ["owner", "sessions", "known_devices", "webauthn_credentials", "login_attempts", "brands", "products", "purchases", "spools", "usage_events"].map((table) => [
          table,
          sqlite.prepare(`select * from "${table}" order by 1`).all(),
        ]),
      );
    const before = dump(s);
    phase4.sqlite.close();

    // Prove it on a copy, the way a deploy would (the backup snapshot stays untouched).
    const copyDir = fs.mkdtempSync(path.join(os.tmpdir(), "spoolroom-mig-copy-"));
    tmpDirs.push(copyDir);
    const original = phase4.sqlite.name;
    const copy = path.join(copyDir, "spoolroom.db");
    fs.copyFileSync(original, copy);
    const upgraded = openDatabase(copy);
    try {
      runMigrations(upgraded.db, MIGRATIONS);
      const after = dump(upgraded.sqlite);
      for (const [table, rows] of Object.entries(before)) {
        const added =
          table === "sessions" || table === "known_devices" || table === "webauthn_credentials"
            ? "member_id"
            : table === "login_attempts"
              ? "target"
              : "created_by_member_id";
        // usage_events also gets Phase 5's print_task_id and by_printer (0004), null on every old row.
        const expected = (rows as Record<string, unknown>[]).map((r) =>
          ["owner", "brands", "products"].includes(table)
            ? r
            : table === "usage_events"
              ? { ...r, [added]: null, print_task_id: null, by_printer: null }
              : { ...r, [added]: null },
        );
        expect(after[table], table).toEqual(expected);
      }
      expect(upgraded.sqlite.prepare("select count(*) as n from household_members").get()).toEqual({ n: 0 });
      expect(upgraded.sqlite.prepare("select count(*) as n from household_invites").get()).toEqual({ n: 0 });
      expect(upgraded.sqlite.pragma("foreign_key_check")).toEqual([]);
      expect(upgraded.sqlite.pragma("integrity_check", { simple: true })).toBe("ok");
      // Running the migrator again is a no-op.
      runMigrations(upgraded.db, MIGRATIONS);
      expect(dump(upgraded.sqlite)).toEqual(after);

      // The owner's existing credentials still authenticate, as the owner.
      const db = upgraded.db;
      expect(await verifyPassword(ownerHash, ownerPassword)).toBe(true);
      expect(isSessionTokenValid(db, sessionToken)).toBe(true);
      expect(validateSessionToken(db, sessionToken)?.actor).toEqual({ kind: "owner" });
      expect(isKnownDeviceTokenFor(db, deviceToken, null)).toBe(true);
      const created = await createAuthenticationOptions(db, rp, { ip: "198.51.100.7" });
      expect(created).not.toBeNull();
      const verified = await verifyAuthentication(db, {
        rp,
        challengeId: created!.challengeId,
        response: ownerMac.authenticate(created!.options) as never,
      });
      expect(verified).toEqual({ ok: true, credentialId: ownerMac.id, actor: { kind: "owner" } });
      // The pre-upgrade attempt row (no target) doesn't count against the owner's account.
      expect(checkRateLimit(db, { ip: "198.51.100.7", kind: "password", target: "owner" }).allowed).toBe(true);
    } finally {
      upgraded.sqlite.close();
    }
  });
});

// Household members (live: migrations 0000-0003) -> printer sync: the production database takes
// 0004 without losing or changing a row. Only the printer_sync_* tables and four nullable columns
// appear; the owner and a member still authenticate as themselves.
describe("upgrading a household database to printer sync (0004)", () => {
  const NEW_COLUMNS: Record<string, string[]> = {
    usage_events: ["print_task_id", "by_printer"],
    catalog_items: ["tag_color_code"],
    catalog_sources: ["parser_version"],
  };
  const PRINTER_SYNC_TABLES = EXPECTED_TABLES.filter((t) => t.startsWith("printer_sync_"));
  it("keeps every row, adds only the printer sync objects, and everyone still signs in", async () => {
    // Pinned to 0004 so later migrations don't change what this proves (0005 has its own test below).
    const UP_TO_0004 = migrationsUpTo("0004_damp_penance");
    const ORIGIN = "http://localhost:3000";
    const rp = { rpID: "localhost", rpName: "SPOOLROOM", origin: ORIGIN };
    const ownerHash = await hashPassword("the owner's password");
    const ownerSession = generateToken(32);
    const memberSession = generateToken(32);
    const deviceToken = generateToken(32);
    const ownerMac = new FakeAuthenticator(ORIGIN, "localhost");
    ownerMac.userHandle = "owner-handle";
    const memberPhone = new FakeAuthenticator(ORIGIN, "localhost");
    memberPhone.userHandle = "alex-handle";

    const live = freshFileDb();
    runMigrations(live.db, migrationsUpTo("0003_last_shriek"));
    const now = Date.now();
    const s = live.sqlite;
    const run = (sql: string, ...args: unknown[]) => s.prepare(sql).run(...args);
    // Auth: the owner, a member (password + passkey), an open invite, sessions, a device, attempts.
    run("insert into owner (id, password_hash, webauthn_user_id, created_at, updated_at) values (1, ?, 'owner-handle', ?, ?)", ownerHash, now, now);
    run(
      "insert into household_members (id, display_name, login_name, password_hash, webauthn_user_id, created_at) values (1, 'Alex', 'alex', '$argon2id$member', 'alex-handle', ?)",
      now,
    );
    run(
      "insert into household_invites (token_hash, display_name, webauthn_user_id, created_at, expires_at) values ('h-sam', 'Sam', 'sam-handle', ?, ?)",
      now,
      now + 86_400_000,
    );
    run("insert into sessions (id, created_at, expires_at, last_seen_at) values (?, ?, ?, ?)", hashToken(ownerSession), now, now + 1e9, now);
    run("insert into sessions (id, created_at, expires_at, last_seen_at, member_id) values (?, ?, ?, ?, 1)", hashToken(memberSession), now, now + 1e9, now);
    run("insert into known_devices (id, created_at, last_seen_at, expires_at) values (?, ?, ?, ?)", hashToken(deviceToken), now, now, now + 1e9);
    run(
      "insert into webauthn_credentials (id, public_key, counter, device_type, backed_up, nickname, created_at) values (?, ?, 0, 'multiDevice', 1, 'Mac', ?)",
      ownerMac.id,
      ownerMac.cosePublicKey,
      now,
    );
    run(
      "insert into webauthn_credentials (id, public_key, counter, device_type, backed_up, nickname, created_at, member_id) values (?, ?, 0, 'singleDevice', 0, 'Alex phone', ?, 1)",
      memberPhone.id,
      memberPhone.cosePublicKey,
      now,
    );
    run("insert into login_attempts (ip, kind, at, success, target) values ('198.51.100.7', 'password', ?, 0, 'member:alex')", now);
    run("insert into app_settings (key, value) values ('owner_display_name', '\"Robin\"')");
    // Inventory: a Phase 1 printer with an AMS slot, spools by the owner and by Alex, their events.
    run("insert into brands (id, name, created_at, updated_at) values (1, 'Bambu Lab', ?, ?)", now, now);
    run(
      "insert into products (id, brand_id, line, material, color_name, bambu_color_code, net_weight_g, created_at, updated_at) values (1, 1, 'PLA Basic', 'PLA', 'Jade White', '10100', 1000, ?, ?)",
      now,
      now,
    );
    run("insert into purchases (id, vendor, created_at, updated_at, created_by_member_id) values (1, 'Bambu Lab US', ?, ?, 1)", now, now);
    run("insert into printers (id, name, model, created_at, updated_at) values (1, 'P1S', 'P1S', ?, ?)", now, now);
    run("insert into ams_units (id, printer_id, unit_index, kind, tray_count, created_at, updated_at) values (1, 1, 0, 'ams', 4, ?, ?)", now, now);
    run("insert into locations (id, name, type, created_at, updated_at) values (1, 'Shelf', 'shelf', ?, ?)", now, now);
    run(
      "insert into locations (id, name, type, printer_id, ams_unit_id, tray_index, created_at, updated_at) values (2, 'P1S AMS 1 slot 1', 'ams_slot', 1, 1, 0, ?, ?)",
      now,
      now,
    );
    run(
      "insert into spools (id, seq, code, product_id, purchase_id, status, location_id, initial_net_g, remaining_g, remaining_source, created_at, updated_at) values (1, 1, 'S-0001', 1, 1, 'sealed', 1, 1000, 1000, 'estimate', ?, ?)",
      now,
      now,
    );
    run(
      "insert into spools (id, seq, code, product_id, status, location_id, last_slot_location_id, initial_net_g, remaining_g, remaining_source, created_at, updated_at, created_by_member_id) values (2, 2, 'S-0002', 1, 'loaded', 2, 2, 1000, 640, 'weigh_in', ?, ?, 1)",
      now,
      now,
    );
    run("insert into usage_events (spool_id, kind, occurred_at, remaining_g, created_at) values (1, 'initial', ?, 1000, ?)", now, now);
    run("insert into usage_events (spool_id, kind, occurred_at, remaining_g, created_at, created_by_member_id) values (2, 'initial', ?, 1000, ?, 1)", now, now);
    run(
      "insert into usage_events (spool_id, kind, occurred_at, gross_g, grams_delta, remaining_g, created_at, created_by_member_id) values (2, 'weigh_in', ?, 890, -360, 640, ?, 1)",
      now,
      now,
    );
    // Label photo spend log and the catalog cache.
    run("insert into label_photo_calls (model, input_tokens, output_tokens, est_cost_cents, outcome) values ('claude-opus-5-5', 2100, 380, 1.6, 'ok')");
    run("insert into label_photo_calls (model, outcome, error_code) values ('claude-opus-5-5', 'error', 'timeout')");
    run("insert into catalog_sources (source, version, item_count, gtin_count) values ('bambustudio', 'abc123', 1, 1)");
    run(
      "insert into catalog_items (id, source, source_ref, brand_name, brand_key, line, material, color_name, maker_code, bambu_filament_id, search_text) values (1, 'bambustudio', '10100', 'Bambu Lab', 'bambu lab', 'PLA Basic', 'PLA', 'Jade White', '10100', 'GFA00', 'bambu lab pla basic jade white 10100')",
    );
    run("insert into catalog_gtins (gtin, catalog_item_id, source) values ('6975337035000', 1, 'bambustudio')");

    const userTables = (sqlite: typeof s) =>
      sqlite
        .prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '__drizzle%' order by name")
        .all()
        .map((r) => (r as { name: string }).name);
    const dump = (sqlite: typeof s, tables: string[]) =>
      Object.fromEntries(tables.map((table) => [table, sqlite.prepare(`select * from "${table}" order by rowid`).all()]));
    const oldTables = userTables(s);
    expect(oldTables.some((t) => t.startsWith("printer_sync_"))).toBe(false);
    const before = dump(s, oldTables);
    for (const table of ["owner", "household_members", "sessions", "webauthn_credentials", "spools", "usage_events", "label_photo_calls", "catalog_items"]) {
      expect((before[table] as unknown[]).length, table).toBeGreaterThan(0);
    }
    live.sqlite.close();

    // On a copy, like a deploy (the pre-deploy backup stays untouched).
    const copyDir = fs.mkdtempSync(path.join(os.tmpdir(), "spoolroom-mig-copy-"));
    tmpDirs.push(copyDir);
    const copy = path.join(copyDir, "spoolroom.db");
    fs.copyFileSync(live.sqlite.name, copy);
    const upgraded = openDatabase(copy);
    try {
      runMigrations(upgraded.db, UP_TO_0004);
      const u = upgraded.sqlite;
      // Every old row unchanged; the only difference is the new nullable columns, null everywhere.
      const after = dump(u, oldTables);
      for (const table of oldTables) {
        const added = NEW_COLUMNS[table] ?? [];
        const expected = (before[table] as Record<string, unknown>[]).map((r) => ({ ...r, ...Object.fromEntries(added.map((c) => [c, null])) }));
        expect(after[table], table).toEqual(expected);
      }
      // The new objects: the printer_sync_* tables (empty) and the catalog tag color index.
      expect(userTables(u)).toEqual([...oldTables, ...PRINTER_SYNC_TABLES].sort());
      for (const table of PRINTER_SYNC_TABLES) expect(u.prepare(`select count(*) as n from "${table}"`).get(), table).toEqual({ n: 0 });
      expect(u.prepare("select name from sqlite_master where type = 'index' and name = 'catalog_items_tag_color_idx'").get()).toBeTruthy();
      expect(u.pragma("foreign_key_check")).toEqual([]);
      expect(u.pragma("integrity_check", { simple: true })).toBe("ok");
      const applied = (u.prepare("select count(*) as n from __drizzle_migrations").get() as { n: number }).n;
      expect(applied).toBe(5);

      // Running the migrator again changes nothing.
      const everything = dump(u, userTables(u));
      runMigrations(upgraded.db, UP_TO_0004);
      expect(dump(u, userTables(u))).toEqual(everything);
      expect((u.prepare("select count(*) as n from __drizzle_migrations").get() as { n: number }).n).toBe(applied);

      // The owner and the member still sign in as themselves.
      const db = upgraded.db;
      expect(validateSessionToken(db, ownerSession)?.actor).toEqual({ kind: "owner" });
      expect(validateSessionToken(db, memberSession)?.actor).toEqual({ kind: "member", memberId: 1, displayName: "Alex" });
      expect(isKnownDeviceTokenFor(db, deviceToken, null)).toBe(true);
      for (const [device, actor] of [
        [ownerMac, { kind: "owner" }],
        [memberPhone, { kind: "member", memberId: 1, displayName: "Alex" }],
      ] as const) {
        const created = await createAuthenticationOptions(db, rp, { ip: "198.51.100.8" });
        const verified = await verifyAuthentication(db, { rp, challengeId: created!.challengeId, response: device.authenticate(created!.options) as never });
        expect(verified).toEqual({ ok: true, credentialId: device.id, actor });
      }
    } finally {
      upgraded.sqlite.close();
    }
  });
});

// 0005 (Roku TV pairing) only creates tv_devices and tv_pairings and their indexes. Proof on a copy of
// a Phase 5 database: owner + member with passwords, passkeys, sessions and a known device; spools,
// usage events and a printer bound through printer sync (devices, state, trays, slots, print jobs);
// every existing row is unchanged, only the two TV tables appear, everyone still signs in, and a TV
// pairs and reads the dashboard from the upgraded data.
describe("upgrading a Phase 5 database to TV pairing (0005)", () => {
  it("keeps every row, adds only the TV tables, everyone still signs in, and a TV pairs", async () => {
    const ORIGIN = "http://localhost:3000";
    const rp = { rpID: "localhost", rpName: "SPOOLROOM", origin: ORIGIN };
    const ownerSession = generateToken(32);
    const memberSession = generateToken(32);
    const deviceToken = generateToken(32);
    const ownerMac = new FakeAuthenticator(ORIGIN, "localhost");
    ownerMac.userHandle = "owner-handle";
    const memberPhone = new FakeAuthenticator(ORIGIN, "localhost");
    memberPhone.userHandle = "alex-handle";
    const now = Date.now();

    // Pinned to 0005 so later migrations don't change what this proves (0006 has its own test below).
    const UP_TO_0005 = migrationsUpTo("0005_wooden_madame_masque");
    const live = freshFileDb();
    runMigrations(live.db, migrationsUpTo("0004_damp_penance"));
    const s = live.sqlite;
    const run = (sql: string, ...args: unknown[]) => s.prepare(sql).run(...args);
    run("insert into owner (id, password_hash, webauthn_user_id, created_at, updated_at) values (1, ?, 'owner-handle', ?, ?)", await hashPassword("the owner's password"), now, now);
    run("insert into household_members (id, display_name, login_name, password_hash, webauthn_user_id, created_at) values (1, 'Alex', 'alex', '$argon2id$member', 'alex-handle', ?)", now);
    run("insert into sessions (id, created_at, expires_at, last_seen_at) values (?, ?, ?, ?)", hashToken(ownerSession), now, now + 1e9, now);
    run("insert into sessions (id, created_at, expires_at, last_seen_at, member_id) values (?, ?, ?, ?, 1)", hashToken(memberSession), now, now + 1e9, now);
    run("insert into known_devices (id, created_at, last_seen_at, expires_at) values (?, ?, ?, ?)", hashToken(deviceToken), now, now, now + 1e9);
    run(
      "insert into webauthn_credentials (id, public_key, counter, device_type, backed_up, nickname, created_at) values (?, ?, 0, 'multiDevice', 1, 'Mac', ?)",
      ownerMac.id,
      ownerMac.cosePublicKey,
      now,
    );
    run(
      "insert into webauthn_credentials (id, public_key, counter, device_type, backed_up, nickname, created_at, member_id) values (?, ?, 0, 'singleDevice', 0, 'Alex phone', ?, 1)",
      memberPhone.id,
      memberPhone.cosePublicKey,
      now,
    );
    run("insert into login_attempts (ip, kind, at, success, target) values ('198.51.100.7', 'password', ?, 0, 'member:alex')", now);
    run("insert into app_settings (key, value) values ('owner_display_name', '\"Robin\"')");
    // Printer sync and inventory through the app's own services (Phase 5 parser, fixture reports).
    seedOnOldSchema(live, { now, withP2S: true });

    const userTables = (sqlite: typeof s) =>
      sqlite
        .prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '__drizzle%' order by name")
        .all()
        .map((r) => (r as { name: string }).name);
    const dump = (sqlite: typeof s, tables: string[]) =>
      Object.fromEntries(tables.map((table) => [table, sqlite.prepare(`select * from "${table}" order by rowid`).all()]));
    const objects = (sqlite: typeof s) =>
      sqlite.prepare("select type, name, sql from sqlite_master where name not like 'sqlite_%' order by type, name").all() as { type: string; name: string; sql: string | null }[];
    const oldTables = userTables(s);
    expect(oldTables.some((t) => t.startsWith("tv_"))).toBe(false);
    const before = dump(s, oldTables);
    const oldObjects = objects(s);
    for (const table of [
      "owner",
      "household_members",
      "sessions",
      "webauthn_credentials",
      "spools",
      "usage_events",
      "reorder_rules",
      "printers",
      "ams_units",
      "printer_sync_account",
      "printer_sync_devices",
      "printer_sync_state",
      "printer_sync_trays",
      "printer_sync_slot_assignments",
      "printer_sync_print_jobs",
      "printer_sync_prompts",
    ]) {
      expect((before[table] as unknown[]).length, table).toBeGreaterThan(0);
    }
    live.sqlite.close();

    const copyDir = fs.mkdtempSync(path.join(os.tmpdir(), "spoolroom-mig-copy-"));
    tmpDirs.push(copyDir);
    const copy = path.join(copyDir, "spoolroom.db");
    fs.copyFileSync(live.sqlite.name, copy);
    const upgraded = openDatabase(copy);
    try {
      runMigrations(upgraded.db, UP_TO_0005);
      const u = upgraded.sqlite;
      // Every old row byte-for-byte equal, and every old table/index definition untouched.
      expect(dump(u, oldTables)).toEqual(before);
      const newObjects = objects(u);
      for (const o of oldObjects) expect(newObjects, o.name).toContainEqual(o);
      const added = newObjects.filter((o) => !oldObjects.some((x) => x.name === o.name)).map((o) => `${o.type} ${o.name}`);
      expect(added.sort()).toEqual(
        [
          "table tv_devices",
          "table tv_pairings",
          "index tv_devices_token_hash_uq",
          "index tv_devices_device_id_idx",
          "index tv_pairings_poll_token_hash_uq",
          "index tv_pairings_pending_code_uq",
          "index tv_pairings_status_expires_idx",
          "index tv_pairings_ip_created_idx",
          "index tv_pairings_created_idx",
        ].sort(),
      );
      expect(userTables(u)).toEqual([...oldTables, "tv_devices", "tv_pairings"].sort());
      expect(u.pragma("foreign_key_check")).toEqual([]);
      expect(u.pragma("integrity_check", { simple: true })).toBe("ok");
      const applied = (u.prepare("select count(*) as n from __drizzle_migrations").get() as { n: number }).n;
      expect(applied).toBe(6);
      const everything = dump(u, userTables(u));
      runMigrations(upgraded.db, UP_TO_0005);
      expect(dump(u, userTables(u))).toEqual(everything);

      const db = upgraded.db;
      expect(validateSessionToken(db, ownerSession)?.actor).toEqual({ kind: "owner" });
      expect(validateSessionToken(db, memberSession)?.actor).toEqual({ kind: "member", memberId: 1, displayName: "Alex" });
      expect(isKnownDeviceTokenFor(db, deviceToken, null)).toBe(true);
      for (const [device, actor] of [
        [ownerMac, { kind: "owner" }],
        [memberPhone, { kind: "member", memberId: 1, displayName: "Alex" }],
      ] as const) {
        const created = await createAuthenticationOptions(db, rp, { ip: "198.51.100.8" });
        const verified = await verifyAuthentication(db, { rp, challengeId: created!.challengeId, response: device.authenticate(created!.options) as never });
        expect(verified).toEqual({ ok: true, credentialId: device.id, actor });
      }

      // Later migrations (0006+) on top, so the services below see today's schema.
      runMigrations(upgraded.db, MIGRATIONS);
      // A TV pairs on the upgraded data and sees both printers.
      const started = startPairing(db, { deviceName: "Living room Roku" }, { ip: "203.0.113.5", now });
      if (!started.ok) throw new Error(started.message);
      approvePairing(db, { code: started.pairCode }, { ip: "198.51.100.8", sessionKey: "s" }, { now: now + 1000 });
      const polled = pollPairing(db, started.pollToken, { now: now + 6000 });
      expect(polled.status).toBe("approved");
      expect(authenticateTvToken(db, (polled as { token: string }).token, { now: now + 7000 })).not.toBeNull();
      // The dashboard also reads maintenance (0006) since 2026-12-12: build it on the fully migrated copy.
      runMigrations(db, MIGRATIONS);
      expect(buildDashboard(db, now + 7000, { env: SEED_SYNC_ENV }).printers.map((p) => p.name)).toEqual(["Garage P1S", "Workshop P2S"]);
    } finally {
      upgraded.sqlite.close();
    }
  });
});

// 0006 (accessories and maintenance) only creates seven tables and their indexes. Proof on a copy of a
// TV-pairing database (0000-0005: owner + member, sessions, passkeys, spools, printers bound through
// printer sync with print jobs, a paired TV): every row and every old table/index definition is
// unchanged, only the new objects appear, everyone still signs in, the TV token still works, and the
// new features work on the upgraded data (a hotend installed on a synced printer gathers the
// recorded print hours, a maintenance job is logged, and the JSON backup carries both).
describe("upgrading a TV-pairing database to accessories and maintenance (0006)", () => {
  it("keeps every row, adds only the accessory and maintenance tables, and they work on the old data", async () => {
    const ORIGIN = "http://localhost:3000";
    const rp = { rpID: "localhost", rpName: "SPOOLROOM", origin: ORIGIN };
    const ownerSession = generateToken(32);
    const memberSession = generateToken(32);
    const ownerMac = new FakeAuthenticator(ORIGIN, "localhost");
    ownerMac.userHandle = "owner-handle";
    const now = Date.now();

    const live = freshFileDb();
    runMigrations(live.db, migrationsUpTo("0005_wooden_madame_masque"));
    const s = live.sqlite;
    const run = (sql: string, ...args: unknown[]) => s.prepare(sql).run(...args);
    run("insert into owner (id, password_hash, webauthn_user_id, created_at, updated_at) values (1, ?, 'owner-handle', ?, ?)", await hashPassword("the owner's password"), now, now);
    run("insert into household_members (id, display_name, login_name, password_hash, webauthn_user_id, created_at) values (1, 'Alex', 'alex', '$argon2id$member', 'alex-handle', ?)", now);
    run("insert into sessions (id, created_at, expires_at, last_seen_at) values (?, ?, ?, ?)", hashToken(ownerSession), now, now + 1e9, now);
    run("insert into sessions (id, created_at, expires_at, last_seen_at, member_id) values (?, ?, ?, ?, 1)", hashToken(memberSession), now, now + 1e9, now);
    run(
      "insert into webauthn_credentials (id, public_key, counter, device_type, backed_up, nickname, created_at) values (?, ?, 0, 'multiDevice', 1, 'Mac', ?)",
      ownerMac.id,
      ownerMac.cosePublicKey,
      now,
    );
    seedOnOldSchema(live, { now, withP2S: true });
    const started = startPairing(live.db, { deviceName: "Living room Roku" }, { ip: "203.0.113.5", now });
    if (!started.ok) throw new Error(started.message);
    approvePairing(live.db, { code: started.pairCode }, { ip: "198.51.100.8", sessionKey: "s" }, { now: now + 1000 });
    const polled = pollPairing(live.db, started.pollToken, { now: now + 6000 });
    const tvToken = (polled as { token: string }).token;
    // A finished 2-hour print on the P2S, recorded by printer sync.
    run("insert into printer_sync_print_jobs (serial, status, started_at, ended_at) values (?, 'booked', ?, ?)", SEED_P2S_SERIAL, now - 3 * 3_600_000, now - 3_600_000);

    const userTables = (sqlite: typeof s) =>
      sqlite
        .prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '__drizzle%' order by name")
        .all()
        .map((r) => (r as { name: string }).name);
    const dump = (sqlite: typeof s, tables: string[]) =>
      Object.fromEntries(tables.map((table) => [table, sqlite.prepare(`select * from "${table}" order by rowid`).all()]));
    const objects = (sqlite: typeof s) =>
      sqlite.prepare("select type, name, sql from sqlite_master where name not like 'sqlite_%' order by type, name").all() as { type: string; name: string; sql: string | null }[];
    const oldTables = userTables(s);
    const before = dump(s, oldTables);
    const oldObjects = objects(s);
    for (const table of ["owner", "household_members", "sessions", "spools", "printers", "printer_sync_print_jobs", "tv_devices", "tv_pairings"]) {
      expect((before[table] as unknown[]).length, table).toBeGreaterThan(0);
    }
    live.sqlite.close();

    const copyDir = fs.mkdtempSync(path.join(os.tmpdir(), "spoolroom-mig-copy-"));
    tmpDirs.push(copyDir);
    const copy = path.join(copyDir, "spoolroom.db");
    fs.copyFileSync(live.sqlite.name, copy);
    const upgraded = openDatabase(copy);
    const UP_TO_0006 = migrationsUpTo("0006_fair_lorna_dane");
    try {
      runMigrations(upgraded.db, UP_TO_0006);
      const u = upgraded.sqlite;
      expect(dump(u, oldTables)).toEqual(before);
      const newObjects = objects(u);
      for (const o of oldObjects) expect(newObjects, o.name).toContainEqual(o);
      const added = newObjects.filter((o) => !oldObjects.some((x) => x.name === o.name)).map((o) => `${o.type} ${o.name}`);
      const NEW_TABLES = ["accessories", "accessory_installs", "accessory_stock_rules", "maintenance_log", "maintenance_tasks", "printer_maintenance", "printer_nozzle_reports"];
      expect(added.filter((a) => a.startsWith("table ")).sort()).toEqual(NEW_TABLES.map((t) => `table ${t}`));
      // Indexes (named and the automatic ones) belong to the new tables only.
      for (const a of added.filter((x) => !x.startsWith("table "))) {
        const owner = (u.prepare("select tbl_name from sqlite_master where name = ?").get(a.replace(/^index /, "")) as { tbl_name: string }).tbl_name;
        expect(NEW_TABLES, a).toContain(owner);
      }
      expect(userTables(u)).toEqual([...oldTables, ...NEW_TABLES].sort());
      expect(u.pragma("foreign_key_check")).toEqual([]);
      expect(u.pragma("integrity_check", { simple: true })).toBe("ok");
      const everything = dump(u, userTables(u));
      runMigrations(upgraded.db, UP_TO_0006);
      expect(dump(u, userTables(u))).toEqual(everything);
      // Later migrations (0007+) on top, so the services below see today's schema.
      runMigrations(upgraded.db, MIGRATIONS);

      const db = upgraded.db;
      expect(validateSessionToken(db, ownerSession)?.actor).toEqual({ kind: "owner" });
      expect(validateSessionToken(db, memberSession)?.actor).toEqual({ kind: "member", memberId: 1, displayName: "Alex" });
      const created = await createAuthenticationOptions(db, rp, { ip: "198.51.100.8" });
      const verified = await verifyAuthentication(db, { rp, challengeId: created!.challengeId, response: ownerMac.authenticate(created!.options) as never });
      expect(verified).toEqual({ ok: true, credentialId: ownerMac.id, actor: { kind: "owner" } });
      expect(authenticateTvToken(db, tvToken, { now: now + 7000 })).not.toBeNull();

      // The new features on the old data.
      const p2s = installedOnPrinters(db, now).find((p) => p.serial === SEED_P2S_SERIAL)!;
      expect(p2s.hours).toBeGreaterThanOrEqual(2);
      const hotendId = createAccessories(db, { kind: "hotend", nozzleDiameterMm: 0.4, nozzleMaterial: "hardened_steel" }, 1, now - 4 * 3_600_000).created[0].id;
      installAccessory(db, { accessoryId: hotendId, printerId: p2s.printerId }, 1, now - 4 * 3_600_000);
      expect(installedOnPrinters(db, now).find((p) => p.printerId === p2s.printerId)!.hotend!.hours).toBeGreaterThanOrEqual(2);
      const task = createTask(db, { printerId: p2s.printerId, title: "Clean the wiper", intervalHours: 100 }, null, now);
      markTaskDone(db, { taskId: task.id }, 1, now + 1000);
      const backup = exportBackup(db);
      expect(backup.tables.accessories).toHaveLength(1);
      expect(backup.tables.accessory_installs).toHaveLength(1);
      expect(backup.tables.maintenance_tasks).toHaveLength(1);
      expect(backup.tables.maintenance_log).toEqual([expect.objectContaining({ created_by_member_id: 1, title: "Clean the wiper" })]);
    } finally {
      upgraded.sqlite.close();
    }
  });
});

describe("upgrading an accessories database to the shopping list and alerts (0007)", () => {
  it("keeps every row, adds only the shopping and alert tables, and the evaluator works on the old data", async () => {
    const ownerSession = generateToken(32);
    const memberSession = generateToken(32);
    const now = Date.now();

    const live = freshFileDb();
    runMigrations(live.db, migrationsUpTo("0006_fair_lorna_dane"));
    const s = live.sqlite;
    const run = (sql: string, ...args: unknown[]) => s.prepare(sql).run(...args);
    run("insert into owner (id, password_hash, webauthn_user_id, created_at, updated_at) values (1, ?, 'owner-handle', ?, ?)", await hashPassword("the owner's password"), now, now);
    run("insert into household_members (id, display_name, login_name, password_hash, webauthn_user_id, created_at) values (1, 'Alex', 'alex', '$argon2id$member', 'alex-handle', ?)", now);
    run("insert into sessions (id, created_at, expires_at, last_seen_at) values (?, ?, ?, ?)", hashToken(ownerSession), now, now + 1e9, now);
    run("insert into sessions (id, created_at, expires_at, last_seen_at, member_id) values (?, ?, ?, ?, 1)", hashToken(memberSession), now, now + 1e9, now);
    seedOnOldSchema(live, { now, withP2S: true });
    // A staple with one sealed spool left, and a hotend rule with no spare: one is fine, one is low.
    const staple = createProduct(live.db, { brandName: "Polymaker", material: "PETG", colorName: "Teal", netWeightG: 1000 });
    // Raw SQL: today's setStaple writes reorder_rules.min_grams, which a 0006 database doesn't have yet.
    run("insert into reorder_rules (product_id, staple, min_sealed) values (?, 1, 1)", staple.id);
    const [lastSealed] = createSpools(live.db, { productId: staple.id });
    setStockRule(live.db, { kind: "hotend", nozzleDiameterMm: 0.4, nozzleMaterial: "hardened_steel", minInStock: 1 });

    const userTables = (sqlite: typeof s) =>
      sqlite
        .prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '__drizzle%' order by name")
        .all()
        .map((r) => (r as { name: string }).name);
    const dump = (sqlite: typeof s, tables: string[]) =>
      Object.fromEntries(tables.map((table) => [table, sqlite.prepare(`select * from "${table}" order by rowid`).all()]));
    const objects = (sqlite: typeof s) =>
      sqlite.prepare("select type, name, sql from sqlite_master where name not like 'sqlite_%' order by type, name").all() as { type: string; name: string; sql: string | null }[];
    const oldTables = userTables(s);
    const before = dump(s, oldTables);
    const oldObjects = objects(s);
    for (const table of ["owner", "household_members", "sessions", "spools", "products", "reorder_rules", "accessory_stock_rules"]) {
      expect((before[table] as unknown[]).length, table).toBeGreaterThan(0);
    }
    live.sqlite.close();

    const copyDir = fs.mkdtempSync(path.join(os.tmpdir(), "spoolroom-mig-copy-"));
    tmpDirs.push(copyDir);
    const copy = path.join(copyDir, "spoolroom.db");
    fs.copyFileSync(live.sqlite.name, copy);
    const upgraded = openDatabase(copy);
    const UP_TO_0007 = migrationsUpTo("0007_many_black_panther");
    try {
      runMigrations(upgraded.db, UP_TO_0007);
      const u = upgraded.sqlite;
      expect(dump(u, oldTables)).toEqual(before);
      const newObjects = objects(u);
      for (const o of oldObjects) expect(newObjects, o.name).toContainEqual(o);
      const added = newObjects.filter((o) => !oldObjects.some((x) => x.name === o.name)).map((o) => `${o.type} ${o.name}`);
      const NEW_TABLES = ["alert_config", "alerts", "push_subscriptions", "shopping_items"];
      expect(added.filter((a) => a.startsWith("table ")).sort()).toEqual(NEW_TABLES.map((t) => `table ${t}`));
      for (const a of added.filter((x) => !x.startsWith("table "))) {
        const owner = (u.prepare("select tbl_name from sqlite_master where name = ?").get(a.replace(/^index /, "")) as { tbl_name: string }).tbl_name;
        expect(NEW_TABLES, a).toContain(owner);
      }
      expect(userTables(u)).toEqual([...oldTables, ...NEW_TABLES].sort());
      expect(u.pragma("foreign_key_check")).toEqual([]);
      expect(u.pragma("integrity_check", { simple: true })).toBe("ok");
      const everything = dump(u, userTables(u));
      runMigrations(upgraded.db, UP_TO_0007);
      expect(dump(u, userTables(u))).toEqual(everything);
      // Later migrations (0008+) on top, so the services below see today's schema.
      runMigrations(upgraded.db, MIGRATIONS);

      const db = upgraded.db;
      expect(validateSessionToken(db, ownerSession)?.actor).toEqual({ kind: "owner" });
      expect(validateSessionToken(db, memberSession)?.actor).toEqual({ kind: "member", memberId: 1, displayName: "Alex" });

      // The first run is the quiet baseline: the hotend already low is listed, not pushed.
      const env = { SPOOLROOM_PRINTER_SYNC: "0" };
      const first = evaluateAlerts(db, now, { env });
      expect(first.opened).toContainEqual(expect.objectContaining({ kind: "accessory_low", pushStatus: "skipped" }));
      expect(first.opened.every((a) => a.pushStatus === "skipped" && a.subjectKey !== `product:${staple.id}`)).toBe(true);
      // The staple's last sealed spool is opened: list item and alert at once.
      changeSpoolStatus(db, lastSealed.id, "open", new Date(now + 1000), 1);
      const drop = evaluateAlerts(db, now + 1000, { env });
      expect(drop.opened).toEqual([expect.objectContaining({ kind: "low_stock", subjectKey: `product:${staple.id}`, pushStatus: "pending" })]);
      expect(listShopping(db).map((i) => i.title)).toEqual(expect.arrayContaining(["0.4 mm hardened steel hotend", "Polymaker PETG Teal"]));
      const backup = exportBackup(db);
      expect(backup.tables.shopping_items).toHaveLength(listShopping(db).length);
      expect(JSON.stringify(backup)).not.toContain("push_subscriptions");
    } finally {
      upgraded.sqlite.close();
    }
  });
});

// 0007 -> pictures and the build plate / hotend catalog (0008): two new tables and one nullable
// column (accessories.catalog_ref). Every old row is kept as it was (accessories rows only gain
// catalog_ref = null), and pictures and catalog picks work on the old data.
describe("upgrading a shopping-list database to pictures and the plate catalog (0008)", () => {
  it("keeps every row, adds only the picture tables and accessories.catalog_ref, and pictures work on the old data", async () => {
    const ownerSession = generateToken(32);
    const now = Date.now();
    const imagesRoot = fs.mkdtempSync(path.join(os.tmpdir(), "spoolroom-mig-img-"));
    tmpDirs.push(imagesRoot);

    const live = freshFileDb();
    runMigrations(live.db, migrationsUpTo("0007_many_black_panther"));
    const s = live.sqlite;
    s.prepare("insert into owner (id, password_hash, webauthn_user_id, created_at, updated_at) values (1, ?, 'owner-handle', ?, ?)").run(await hashPassword("the owner's password"), now, now);
    s.prepare("insert into sessions (id, created_at, expires_at, last_seen_at) values (?, ?, ?, ?)").run(hashToken(ownerSession), now, now + 1e9, now);
    seedOnOldSchema(live, { now, withP2S: true });
    const product = createProduct(live.db, { brandName: "Polymaker", material: "PETG", colorName: "Teal", netWeightG: 1000, storeUrl: "https://shop.example.com/petg?variant=1" });
    createSpools(live.db, { productId: product.id });
    // Raw SQL: today's services write accessories.catalog_ref, which a 0007 database doesn't have yet.
    const plate = Number(s.prepare("insert into accessories (kind, plate_type, fits_models, created_at, updated_at) values ('build_plate', 'textured_pei', ?, ?, ?)").run('["P1S"]', now, now).lastInsertRowid);

    const userTables = (sqlite: typeof s) =>
      sqlite
        .prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '__drizzle%' order by name")
        .all()
        .map((r) => (r as { name: string }).name);
    const dump = (sqlite: typeof s, tables: string[]) =>
      Object.fromEntries(tables.map((table) => [table, sqlite.prepare(`select * from "${table}" order by rowid`).all()]));
    const objects = (sqlite: typeof s) =>
      sqlite.prepare("select type, name, sql from sqlite_master where name not like 'sqlite_%' order by type, name").all() as { type: string; name: string; sql: string | null }[];
    const oldTables = userTables(s);
    const before = dump(s, oldTables);
    const oldObjects = objects(s);
    for (const table of ["owner", "sessions", "spools", "products", "accessories"]) {
      expect((before[table] as unknown[]).length, table).toBeGreaterThan(0);
    }
    live.sqlite.close();

    const copyDir = fs.mkdtempSync(path.join(os.tmpdir(), "spoolroom-mig-copy-"));
    tmpDirs.push(copyDir);
    const copy = path.join(copyDir, "spoolroom.db");
    fs.copyFileSync(live.sqlite.name, copy);
    const upgraded = openDatabase(copy);
    // Pinned to 0008 so later migrations don't change what this proves (0009 has its own test below).
    const UP_TO_0008 = migrationsUpTo("0008_glorious_sister_grimm");
    vi.stubEnv("SPOOLROOM_IMAGES_DIR", imagesRoot);
    try {
      runMigrations(upgraded.db, UP_TO_0008);
      const u = upgraded.sqlite;
      const after = dump(u, oldTables);
      const expected = {
        ...before,
        accessories: (before.accessories as Record<string, unknown>[]).map((r) => ({ ...r, catalog_ref: null })),
      };
      expect(after).toEqual(expected);
      const newObjects = objects(u);
      for (const o of oldObjects.filter((x) => x.name !== "accessories")) expect(newObjects, o.name).toContainEqual(o);
      const added = newObjects.filter((o) => !oldObjects.some((x) => x.name === o.name)).map((o) => `${o.type} ${o.name}`);
      const NEW_TABLES = ["accessory_catalog_items", "item_pictures"];
      expect(added.filter((a) => a.startsWith("table ")).sort()).toEqual(NEW_TABLES.map((t) => `table ${t}`));
      for (const a of added.filter((x) => !x.startsWith("table "))) {
        const owner = (u.prepare("select tbl_name from sqlite_master where name = ?").get(a.replace(/^index /, "")) as { tbl_name: string }).tbl_name;
        expect(NEW_TABLES, a).toContain(owner);
      }
      expect(userTables(u)).toEqual([...oldTables, ...NEW_TABLES].sort());
      expect(u.pragma("foreign_key_check")).toEqual([]);
      expect(u.pragma("integrity_check", { simple: true })).toBe("ok");
      const everything = dump(u, userTables(u));
      runMigrations(upgraded.db, UP_TO_0008);
      expect(dump(u, userTables(u))).toEqual(everything);
      // Later migrations (0009+) on top, so the services below see today's schema.
      runMigrations(upgraded.db, MIGRATIONS);

      const db = upgraded.db;
      expect(validateSessionToken(db, ownerSession)?.actor).toEqual({ kind: "owner" });
      // The catalog seeds on the upgraded database, twice without duplicates.
      const first = seedAccessoryCatalog(db, undefined, now);
      expect(first.inserted).toBeGreaterThan(0);
      expect(seedAccessoryCatalog(db, undefined, now + 1)).toMatchObject({ inserted: 0, updated: 0, unchanged: first.inserted });
      const ref = listAccessoryCatalog(db, "build_plate")[0]!.ref;
      const picked = createAccessories(db, { kind: "build_plate", plateType: "textured_pei", catalogRef: ref }, null, now).created[0]?.id;
      // The backfill queues the old product (store link) and the catalog rows; nothing is fetched here.
      expect(backfillOfficial(db, now).queued).toBeGreaterThan(first.inserted);
      // An own photo on the old product and the old plate.
      const png = await sharp({ create: { width: 40, height: 30, channels: 3, background: "#2266AA" } }).png().toBuffer();
      const ref1 = await setOwnPictureUpload(db, { kind: "product", id: product.id }, png, "image/png", null, now);
      await setOwnPictureUpload(db, { kind: "accessory", id: plate }, png, "image/png", null, now);
      expect(productPictures(db, [product.id]).get(product.id)).toEqual(ref1);
      const acc = accessoryPictures(db, [{ id: plate, catalogRef: null }, { id: picked!, catalogRef: ref }]);
      expect(acc.get(plate)?.source).toBe("own");
      expect(acc.has(picked!)).toBe(false); // the catalog's official picture isn't fetched yet
      const backup = exportBackup(db);
      expect(backup.tables.item_pictures.filter((r) => r.source === "own")).toHaveLength(2);
      expect(JSON.stringify(backup)).not.toContain("accessory_catalog_items");
    } finally {
      vi.unstubAllEnvs();
      upgraded.sqlite.close();
    }
  });
});

// 0008 -> the offline write queue's idempotency keys (0009, Phase 7): one new table and its index,
// nothing else. Every old row stays as it was, and an offline write applies on the upgraded data.
describe("upgrading a pictures database to offline writes (0009)", () => {
  it("keeps every row, adds only offline_writes, and an offline write applies once", async () => {
    const ownerSession = generateToken(32);
    const now = Date.now();
    const live = freshFileDb();
    runMigrations(live.db, migrationsUpTo("0008_glorious_sister_grimm"));
    const s = live.sqlite;
    s.prepare("insert into owner (id, password_hash, webauthn_user_id, created_at, updated_at) values (1, ?, 'owner-handle', ?, ?)").run(await hashPassword("the owner's password"), now, now);
    s.prepare("insert into sessions (id, created_at, expires_at, last_seen_at) values (?, ?, ?, ?)").run(hashToken(ownerSession), now, now + 1e9, now);
    seedOnOldSchema(live, { now, withP2S: true });
    const product = createProduct(live.db, { brandName: "Polymaker", material: "PETG", colorName: "Teal", netWeightG: 1000 });
    const [spool] = createSpools(live.db, { productId: product.id, status: "open" });

    const userTables = (sqlite: typeof s) =>
      sqlite
        .prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '__drizzle%' order by name")
        .all()
        .map((r) => (r as { name: string }).name);
    const dump = (sqlite: typeof s, tables: string[]) =>
      Object.fromEntries(tables.map((table) => [table, sqlite.prepare(`select * from "${table}" order by rowid`).all()]));
    const objects = (sqlite: typeof s) =>
      sqlite.prepare("select type, name, sql from sqlite_master where name not like 'sqlite_%' order by type, name").all() as { type: string; name: string; sql: string | null }[];
    const oldTables = userTables(s);
    const before = dump(s, oldTables);
    const oldObjects = objects(s);
    live.sqlite.close();

    const copyDir = fs.mkdtempSync(path.join(os.tmpdir(), "spoolroom-mig-copy-"));
    tmpDirs.push(copyDir);
    const copy = path.join(copyDir, "spoolroom.db");
    fs.copyFileSync(live.sqlite.name, copy);
    const upgraded = openDatabase(copy);
    // Pinned to 0009 so later migrations don't change what this proves (0010 has its own test below).
    try {
      runMigrations(upgraded.db, migrationsUpTo("0009_remarkable_chimera"));
      const u = upgraded.sqlite;
      expect(dump(u, oldTables)).toEqual(before);
      const newObjects = objects(u);
      for (const o of oldObjects) expect(newObjects, o.name).toContainEqual(o);
      const added = newObjects.filter((o) => !oldObjects.some((x) => x.name === o.name)).map((o) => `${o.type} ${o.name}`);
      expect(added.sort()).toEqual(["index offline_writes_processed_at_idx", "table offline_writes"]);
      expect(u.pragma("foreign_key_check")).toEqual([]);
      expect(u.pragma("integrity_check", { simple: true })).toBe("ok");

      // Later migrations (0010+) on top, so the services below see today's schema.
      runMigrations(upgraded.db, MIGRATIONS);
      const db = upgraded.db;
      expect(validateSessionToken(db, ownerSession)?.actor).toEqual({ kind: "owner" });
      const { applyOfflineWrite } = await import("@/lib/offline/server");
      const envelope = { key: "6f1c1f0e-0000-4000-8000-000000000001", op: "spool.dried", payload: { spoolId: spool.id }, actor: { kind: "owner" }, at: now - 1000 };
      expect(applyOfflineWrite(db, envelope, { actor: { kind: "owner" }, now })).toMatchObject({ status: "applied" });
      expect(applyOfflineWrite(db, envelope, { actor: { kind: "owner" }, now })).toMatchObject({ status: "applied", duplicate: true });
      expect(JSON.stringify(exportBackup(db))).not.toContain("offline_writes");
    } finally {
      upgraded.sqlite.close();
    }
  });
});

// 0009 -> low-stock rules by grams (0010): one nullable column (reorder_rules.min_grams), nothing
// else. Every old row stays as it was (rule rows only gain min_grams = null, so every staple keeps
// its sealed-count rule), the old rules still fire, and a grams rule works on the upgraded data.
describe("upgrading an offline-writes database to grams rules (0010)", () => {
  it("keeps every row, adds only reorder_rules.min_grams, and old and new rules evaluate", async () => {
    const ownerSession = generateToken(32);
    const now = Date.now();
    const live = freshFileDb();
    runMigrations(live.db, migrationsUpTo("0009_remarkable_chimera"));
    const s = live.sqlite;
    s.prepare("insert into owner (id, password_hash, webauthn_user_id, created_at, updated_at) values (1, ?, 'owner-handle', ?, ?)").run(await hashPassword("the owner's password"), now, now);
    s.prepare("insert into sessions (id, created_at, expires_at, last_seen_at) values (?, ?, ?, ?)").run(hashToken(ownerSession), now, now + 1e9, now);
    seedOnOldSchema(live, { now, withP2S: true });
    // A staple with 2 sealed spools kept (raw SQL: today's setStaple writes min_grams) and one spare.
    const teal = createProduct(live.db, { brandName: "Polymaker", material: "PETG", colorName: "Teal", netWeightG: 1000 });
    s.prepare("insert into reorder_rules (product_id, staple, min_sealed, notes) values (?, 1, 2, 'keep two')").run(teal.id);
    const [tealSealed] = createSpools(live.db, { productId: teal.id, quantity: 2 });

    const userTables = (sqlite: typeof s) =>
      sqlite
        .prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '__drizzle%' order by name")
        .all()
        .map((r) => (r as { name: string }).name);
    const dump = (sqlite: typeof s, tables: string[]) =>
      Object.fromEntries(tables.map((table) => [table, sqlite.prepare(`select * from "${table}" order by rowid`).all()]));
    const objects = (sqlite: typeof s) =>
      sqlite.prepare("select type, name, sql from sqlite_master where name not like 'sqlite_%' order by type, name").all() as { type: string; name: string; sql: string | null }[];
    const oldTables = userTables(s);
    const before = dump(s, oldTables);
    const oldObjects = objects(s);
    expect((before.reorder_rules as unknown[]).length).toBe(3);
    live.sqlite.close();

    const copyDir = fs.mkdtempSync(path.join(os.tmpdir(), "spoolroom-mig-copy-"));
    tmpDirs.push(copyDir);
    const copy = path.join(copyDir, "spoolroom.db");
    fs.copyFileSync(live.sqlite.name, copy);
    const upgraded = openDatabase(copy);
    // Pinned to 0010 so later migrations don't change what this proves.
    const UP_TO_0010 = migrationsUpTo("0010_bumpy_mauler");
    try {
      runMigrations(upgraded.db, UP_TO_0010);
      const u = upgraded.sqlite;
      expect(dump(u, oldTables)).toEqual({
        ...before,
        reorder_rules: (before.reorder_rules as Record<string, unknown>[]).map((r) => ({ ...r, min_grams: null })),
      });
      const newObjects = objects(u);
      for (const o of oldObjects.filter((x) => x.name !== "reorder_rules")) expect(newObjects, o.name).toContainEqual(o);
      expect(newObjects.map((o) => `${o.type} ${o.name}`)).toEqual(oldObjects.map((o) => `${o.type} ${o.name}`));
      expect(newObjects.find((o) => o.name === "reorder_rules")!.sql).toContain("`min_grams` real");
      expect(u.pragma("foreign_key_check")).toEqual([]);
      expect(u.pragma("integrity_check", { simple: true })).toBe("ok");
      const everything = dump(u, userTables(u));
      runMigrations(upgraded.db, UP_TO_0010);
      expect(dump(u, userTables(u))).toEqual(everything);
      runMigrations(upgraded.db, MIGRATIONS);

      const db = upgraded.db;
      expect(validateSessionToken(db, ownerSession)?.actor).toEqual({ kind: "owner" });
      const env = { SPOOLROOM_PRINTER_SYNC: "0" };
      evaluateAlerts(db, now, { env }); // baseline: the seed's two staples are already low
      const baseline = listShopping(db).map((i) => i.title);
      expect(baseline).not.toContain("Polymaker PETG Teal");
      // The old sealed rule still fires: open one of the two sealed spools.
      changeSpoolStatus(db, tealSealed.id, "open", new Date(now + 1000));
      const drop = evaluateAlerts(db, now + 1000, { env });
      expect(drop.opened).toEqual([expect.objectContaining({ subjectKey: `product:${teal.id}`, body: "1 sealed, 1 in use · keep 2. It's on the shopping list." })]);
      // A grams rule on the old rule row: 1500 g on hand is under 2500 g -> one more spool, same item.
      setStaple(db, teal.id, true, { minGrams: 2500 });
      evaluateAlerts(db, now + 2000, { env });
      expect(listShopping(db).filter((i) => i.productId === teal.id)).toEqual([expect.objectContaining({ quantity: 1 })]);
      expect(exportBackup(db).tables.reorder_rules).toContainEqual(expect.objectContaining({ product_id: teal.id, min_sealed: 2, min_grams: 2500, notes: "keep two" }));
    } finally {
      upgraded.sqlite.close();
    }
  });
});

// 0010 -> the drying log (0011): two new tables and their indexes, nothing else. Every old row stays
// as it was; a drying session starts and finishes on the old spools, the old "Mark dried" (offline
// op spool.dried) now logs a quick session, and both tables are in the JSON backup.
describe("upgrading a grams-rules database to the drying log (0011)", () => {
  it("keeps every row, adds only the drying tables, and drying works on the old data", async () => {
    const ownerSession = generateToken(32);
    const now = Date.now();
    const live = freshFileDb();
    runMigrations(live.db, migrationsUpTo("0010_bumpy_mauler"));
    const s = live.sqlite;
    s.prepare("insert into owner (id, password_hash, webauthn_user_id, created_at, updated_at) values (1, ?, 'owner-handle', ?, ?)").run(await hashPassword("the owner's password"), now, now);
    s.prepare("insert into household_members (id, display_name, login_name, password_hash, webauthn_user_id, created_at) values (1, 'Alex', 'alex', '$argon2id$member', 'alex-handle', ?)").run(now);
    s.prepare("insert into sessions (id, created_at, expires_at, last_seen_at) values (?, ?, ?, ?)").run(hashToken(ownerSession), now, now + 1e9, now);
    seedOnOldSchema(live, { now, withP2S: true });
    const product = createProduct(live.db, { brandName: "Polymaker", material: "PETG", colorName: "Teal", netWeightG: 1000 });
    // Raw SQL: today's markDried writes drying_sessions, which a 0010 database doesn't have yet.
    const [first, second] = createSpools(live.db, { productId: product.id, status: "open", quantity: 2 });
    s.prepare("update spools set dried_at = ? where id = ?").run(now - 86_400_000, first.id);
    s.prepare("insert into offline_writes (key, op, member_id, occurred_at, processed_at, result) values ('6f1c1f0e-0000-4000-8000-0000000000aa', 'spool.dried', null, ?, ?, '{}')").run(now, now);

    const userTables = (sqlite: typeof s) =>
      sqlite
        .prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '__drizzle%' order by name")
        .all()
        .map((r) => (r as { name: string }).name);
    const dump = (sqlite: typeof s, tables: string[]) =>
      Object.fromEntries(tables.map((table) => [table, sqlite.prepare(`select * from "${table}" order by rowid`).all()]));
    const objects = (sqlite: typeof s) =>
      sqlite.prepare("select type, name, sql from sqlite_master where name not like 'sqlite_%' order by type, name").all() as { type: string; name: string; sql: string | null }[];
    const oldTables = userTables(s);
    const before = dump(s, oldTables);
    const oldObjects = objects(s);
    for (const table of ["owner", "household_members", "sessions", "spools", "products", "offline_writes"]) {
      expect((before[table] as unknown[]).length, table).toBeGreaterThan(0);
    }
    live.sqlite.close();

    const copyDir = fs.mkdtempSync(path.join(os.tmpdir(), "spoolroom-mig-copy-"));
    tmpDirs.push(copyDir);
    const copy = path.join(copyDir, "spoolroom.db");
    fs.copyFileSync(live.sqlite.name, copy);
    const upgraded = openDatabase(copy);
    // Pinned to 0011 so later migrations don't change what this proves.
    const UP_TO_0011 = migrationsUpTo("0011_cloudy_vengeance");
    try {
      runMigrations(upgraded.db, UP_TO_0011);
      const u = upgraded.sqlite;
      expect(dump(u, oldTables)).toEqual(before);
      const newObjects = objects(u);
      for (const o of oldObjects) expect(newObjects, o.name).toContainEqual(o);
      const added = newObjects.filter((o) => !oldObjects.some((x) => x.name === o.name)).map((o) => `${o.type} ${o.name}`);
      expect(added.sort()).toEqual([
        "index drying_session_spools_spool_idx",
        "index drying_session_spools_uq",
        "index drying_sessions_key_uq",
        "index drying_sessions_running_idx",
        "index drying_sessions_started_idx",
        "table drying_session_spools",
        "table drying_sessions",
      ]);
      expect(userTables(u)).toEqual([...oldTables, "drying_session_spools", "drying_sessions"].sort());
      expect(u.pragma("foreign_key_check")).toEqual([]);
      expect(u.pragma("integrity_check", { simple: true })).toBe("ok");
      const everything = dump(u, userTables(u));
      runMigrations(upgraded.db, UP_TO_0011);
      expect(dump(u, userTables(u))).toEqual(everything);
      // Later migrations (0012+) on top, so the services below see today's schema.
      runMigrations(upgraded.db, MIGRATIONS);

      const db = upgraded.db;
      expect(validateSessionToken(db, ownerSession)?.actor).toEqual({ kind: "owner" });
      const { startDrying, finishDrying, listDryingHistory, needsDrying } = await import("@/lib/drying/service");
      // The old spools: flagged only after 30 days without drying (the clock reads their old dates).
      expect(needsDrying(db, now)).toEqual([]);
      const later = new Map(needsDrying(db, now + 31 * 86_400_000).map((n) => [n.spool.id, n.flag.from]));
      expect(later.get(first.id)).toBe("dried");
      expect(later.get(second.id)).toBe("added");
      const { session } = startDrying(db, { spoolIds: [first.id, second.id], temperatureC: 65, plannedHours: 8, method: "Sunlu S4" }, 1, now);
      finishDrying(db, session.key, null, now + 8 * 3_600_000);
      expect(u.prepare("select dried_at from spools where id in (?, ?) order by id").all(first.id, second.id)).toEqual([
        { dried_at: now + 8 * 3_600_000 },
        { dried_at: now + 8 * 3_600_000 },
      ]);
      const { applyOfflineWrite } = await import("@/lib/offline/server");
      const envelope = { key: "6f1c1f0e-0000-4000-8000-000000000002", op: "spool.dried", payload: { spoolId: first.id }, actor: { kind: "owner" }, at: now + 9 * 3_600_000 };
      expect(applyOfflineWrite(db, envelope, { actor: { kind: "owner" }, now: now + 9 * 3_600_000 })).toMatchObject({ status: "applied" });
      expect(listDryingHistory(db, { spoolId: first.id }).map((h) => h.quick)).toEqual([true, false]);
      const backup = exportBackup(db);
      expect(backup.tables.drying_sessions).toHaveLength(2);
      expect(backup.tables.drying_session_spools).toHaveLength(3);
    } finally {
      upgraded.sqlite.close();
    }
  });
});

// 0011 -> the drying-done alert (0012): the one approved rebuild of `alerts` (the owner, 2026-12-13) to
// add the drying_done kind to its CHECK. Every alert row, open and cleared, keeps every column; the
// indexes come back; nothing else changes; a drying session past its planned time then opens a
// drying_done alert that clears when the session is finished.
describe("upgrading a drying-log database to the drying-done alert (0012)", () => {
  it("keeps every alert row and every other table, and the new kind works", async () => {
    const now = Date.now();
    const live = freshFileDb();
    runMigrations(live.db, migrationsUpTo("0011_cloudy_vengeance"));
    const s = live.sqlite;
    s.prepare("insert into owner (id, password_hash, webauthn_user_id, created_at, updated_at) values (1, ?, 'owner-handle', ?, ?)").run(await hashPassword("pw"), now, now);
    const product = createProduct(live.db, { brandName: "Sunlu", material: "PLA", colorName: "Grey", netWeightG: 1000 });
    const [spool] = createSpools(live.db, { productId: product.id, status: "open" });
    const insertAlert = s.prepare(
      "insert into alerts (kind, subject_key, severity, title, body, href, opened_at, cleared_at, read_at, push_status, push_detail, discord_status) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    insertAlert.run("low_stock", "product:1", "warning", "Low stock: A", "0 sealed", "/shopping", now - 5000, null, now - 4000, "sent", null, "skipped");
    insertAlert.run("sync_down", "sync:down", "error", "Sync down", "x", "/printers", now - 9000, now - 8000, null, "failed", "410", "pending");
    insertAlert.run("label_photo_cap", "label_photo:cap:2026-12", "info", "Cap", "y", "/settings", now - 7000, null, null, "pending", null, "sent");

    const tables = () =>
      (s.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '__drizzle%' order by name").all() as { name: string }[]).map((r) => r.name);
    const dump = () => Object.fromEntries(tables().map((t) => [t, s.prepare(`select * from "${t}" order by rowid`).all()]));
    const indexes = () => s.prepare("select name, sql from sqlite_master where type = 'index' and tbl_name = 'alerts' order by name").all();
    const before = dump();
    const beforeIndexes = indexes();
    expect((before.alerts as unknown[]).length).toBe(3);

    runMigrations(live.db, migrationsUpTo("0012_fantastic_talon"));
    expect(dump()).toEqual(before);
    expect(indexes()).toEqual(beforeIndexes);
    expect(s.pragma("foreign_key_check")).toEqual([]);
    expect(s.pragma("integrity_check", { simple: true })).toBe("ok");
    expect((s.prepare("select sql from sqlite_master where name = 'alerts'").get() as { sql: string }).sql).toContain("'drying_done'");

    runMigrations(live.db, MIGRATIONS);
    const { startDrying, finishDrying } = await import("@/lib/drying/service");
    const { session } = startDrying(live.db, { spoolIds: [spool.id], temperatureC: 50, plannedHours: 6, method: "Sunlu S4" }, null, now);
    const env = { SPOOLROOM_PRINTER_SYNC: "0" };
    evaluateAlerts(live.db, now + 60_000, { env }); // baseline run; not yet due
    const due = evaluateAlerts(live.db, now + 6 * 3_600_000 + 1, { env });
    expect(due.opened).toEqual([
      expect.objectContaining({ kind: "drying_done", subjectKey: `drying:${session.key}`, href: "/drying", pushStatus: "pending", title: `Drying done: ${spool.code} Grey` }),
    ]);
    finishDrying(live.db, session.key, null, now + 6 * 3_600_000 + 5000);
    const after = evaluateAlerts(live.db, now + 6 * 3_600_000 + 10_000, { env });
    expect(after.cleared).toBeGreaterThanOrEqual(1);
    expect(s.prepare("select count(*) n from alerts where kind = 'drying_done' and cleared_at is null").get()).toEqual({ n: 0 });
    live.sqlite.close();
  });
});

// 0012 -> per-person alert read state (0013): one new table and its three indexes, nothing else.
// Every old row stays as it was. Alerts read under the old shared flag (alerts.read_at) stay read for
// everyone; unread ones are unread for everyone until each person opens the list.
describe("upgrading a drying-done-alert database to per-person alert reads (0013)", () => {
  it("keeps every row, adds only alert_reads, old read flags carry over and reads are per person", async () => {
    const ownerSession = generateToken(32);
    const memberSession = generateToken(32);
    const now = Date.now();
    const live = freshFileDb();
    runMigrations(live.db, migrationsUpTo("0012_fantastic_talon"));
    const s = live.sqlite;
    const run = (sql: string, ...args: unknown[]) => s.prepare(sql).run(...args);
    run("insert into owner (id, password_hash, webauthn_user_id, created_at, updated_at) values (1, ?, 'owner-handle', ?, ?)", await hashPassword("the owner's password"), now, now);
    run("insert into household_members (id, display_name, login_name, password_hash, webauthn_user_id, created_at) values (1, 'Alex', 'alex', '$argon2id$member', 'alex-handle', ?)", now);
    run("insert into sessions (id, created_at, expires_at, last_seen_at) values (?, ?, ?, ?)", hashToken(ownerSession), now, now + 1e9, now);
    run("insert into sessions (id, created_at, expires_at, last_seen_at, member_id) values (?, ?, ?, ?, 1)", hashToken(memberSession), now, now + 1e9, now);
    seedOnOldSchema(live, { now, withP2S: true });
    // One alert already read under the old shared flag, one unread, one dismissed.
    const alert = "insert into alerts (kind, subject_key, severity, title, opened_at, read_at, dismissed_at) values ('low_stock', ?, 'warning', ?, ?, ?, ?)";
    run(alert, "product:1", "Low stock: read", now - 3000, now - 2000, null);
    run(alert, "product:2", "Low stock: unread", now - 1000, null, null);
    run(alert, "product:3", "Low stock: dismissed", now - 1000, null, now - 500);
    run("insert into push_subscriptions (member_id, endpoint, p256dh, auth) values (1, 'https://fcm.googleapis.com/fcm/send/alex', 'k', 'a')");

    const userTables = (sqlite: typeof s) =>
      sqlite
        .prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '__drizzle%' order by name")
        .all()
        .map((r) => (r as { name: string }).name);
    const dump = (sqlite: typeof s, tables: string[]) =>
      Object.fromEntries(tables.map((table) => [table, sqlite.prepare(`select * from "${table}" order by rowid`).all()]));
    const objects = (sqlite: typeof s) =>
      sqlite.prepare("select type, name, sql from sqlite_master where name not like 'sqlite_%' order by type, name").all() as { type: string; name: string; sql: string | null }[];
    const oldTables = userTables(s);
    const before = dump(s, oldTables);
    const oldObjects = objects(s);
    for (const table of ["owner", "household_members", "sessions", "alerts", "push_subscriptions"]) {
      expect((before[table] as unknown[]).length, table).toBeGreaterThan(0);
    }
    live.sqlite.close();

    const copyDir = fs.mkdtempSync(path.join(os.tmpdir(), "spoolroom-mig-copy-"));
    tmpDirs.push(copyDir);
    const copy = path.join(copyDir, "spoolroom.db");
    fs.copyFileSync(live.sqlite.name, copy);
    const upgraded = openDatabase(copy);
    const UP_TO_0013 = migrationsUpTo("0013_magical_bulldozer");
    try {
      runMigrations(upgraded.db, UP_TO_0013);
      const u = upgraded.sqlite;
      expect(dump(u, oldTables)).toEqual(before);
      const newObjects = objects(u);
      for (const o of oldObjects) expect(newObjects, o.name).toContainEqual(o);
      const added = newObjects.filter((o) => !oldObjects.some((x) => x.name === o.name)).map((o) => `${o.type} ${o.name}`);
      expect(added.sort()).toEqual([
        "index alert_reads_member_idx",
        "index alert_reads_member_uq",
        "index alert_reads_owner_uq",
        "table alert_reads",
      ]);
      expect(u.pragma("foreign_key_check")).toEqual([]);
      expect(u.pragma("integrity_check", { simple: true })).toBe("ok");
      const everything = dump(u, userTables(u));
      runMigrations(upgraded.db, UP_TO_0013);
      expect(dump(u, userTables(u))).toEqual(everything);
      runMigrations(upgraded.db, MIGRATIONS);

      const db = upgraded.db;
      expect(validateSessionToken(db, ownerSession)?.actor).toEqual({ kind: "owner" });
      expect(validateSessionToken(db, memberSession)?.actor).toEqual({ kind: "member", memberId: 1, displayName: "Alex" });
      const { listOpenAlerts, markAlertsRead, unreadAlertCount } = await import("@/lib/alerts/service");
      const flags = (reader: number | null) => listOpenAlerts(db, reader).map((a) => [a.title, a.read]);
      // The old shared read carries over for everyone; the unread one is unread for both.
      for (const reader of [null, 1]) {
        expect(flags(reader)).toEqual([["Low stock: unread", false], ["Low stock: read", true]]);
        expect(unreadAlertCount(db, reader)).toBe(1);
      }
      expect(markAlertsRead(db, 1, now)).toBe(1);
      expect(unreadAlertCount(db, 1)).toBe(0);
      expect(unreadAlertCount(db, null)).toBe(1);
      const { removeMember } = await import("@/lib/auth/household");
      expect(removeMember(db, 1)).toBe(true);
      expect(u.prepare("select count(*) as n from alert_reads").get()).toEqual({ n: 0 });
      expect(JSON.stringify(exportBackup(db))).not.toContain("alert_reads");
    } finally {
      upgraded.sqlite.close();
    }
  });
});

// 0013 -> any-brand staples (0014): one new table (staple_groups) and its unique index, nothing else.
// Every old row stays as it was (product staple rules with their grams limits included), and an
// any-brand rule over the upgraded products evaluates next to the old product rule.
describe("upgrading an alert-reads database to any-brand staples (0014)", () => {
  it("keeps every row, adds only staple_groups, and both rule kinds evaluate on the old data", async () => {
    const ownerSession = generateToken(32);
    const now = Date.now();
    const live = freshFileDb();
    runMigrations(live.db, migrationsUpTo("0013_magical_bulldozer"));
    const s = live.sqlite;
    s.prepare("insert into owner (id, password_hash, webauthn_user_id, created_at, updated_at) values (1, ?, 'owner-handle', ?, ?)").run(await hashPassword("the owner's password"), now, now);
    s.prepare("insert into sessions (id, created_at, expires_at, last_seen_at) values (?, ?, ?, ?)").run(hashToken(ownerSession), now, now + 1e9, now);
    seedOnOldSchema(live, { now, withP2S: true });
    // PLA Matte Charcoal from two brands (different hexes), a product rule by grams on one of them.
    const bambu = createProduct(live.db, { brandName: "Bambu Lab", material: "PLA", line: "PLA Matte", colorName: "Charcoal", storeHex: "#000000", netWeightG: 1000 });
    const elegoo = createProduct(live.db, { brandName: "Elegoo", material: "PLA Matte", colorName: "Charcoal", storeHex: "#2B2B2D", netWeightG: 1000 });
    s.prepare("insert into reorder_rules (product_id, staple, min_sealed, min_grams) values (?, 1, 0, 400)").run(bambu.id);
    const [bambuSpool] = createSpools(live.db, { productId: bambu.id, status: "sealed" }, new Date(now - 2000));
    createSpools(live.db, { productId: elegoo.id, status: "open", remainingG: 300 }, new Date(now - 1000));

    const userTables = (sqlite: typeof s) =>
      sqlite
        .prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '__drizzle%' order by name")
        .all()
        .map((r) => (r as { name: string }).name);
    const dump = (sqlite: typeof s, tables: string[]) =>
      Object.fromEntries(tables.map((table) => [table, sqlite.prepare(`select * from "${table}" order by rowid`).all()]));
    const objects = (sqlite: typeof s) =>
      sqlite.prepare("select type, name, sql from sqlite_master where name not like 'sqlite_%' order by type, name").all() as { type: string; name: string; sql: string | null }[];
    const oldTables = userTables(s);
    const before = dump(s, oldTables);
    const oldObjects = objects(s);
    live.sqlite.close();

    const copyDir = fs.mkdtempSync(path.join(os.tmpdir(), "spoolroom-mig-copy-"));
    tmpDirs.push(copyDir);
    const copy = path.join(copyDir, "spoolroom.db");
    fs.copyFileSync(live.sqlite.name, copy);
    const upgraded = openDatabase(copy);
    // Pinned to 0014 so later migrations don't change what this proves.
    const UP_TO_0014 = migrationsUpTo("0014_goofy_invaders");
    try {
      runMigrations(upgraded.db, UP_TO_0014);
      const u = upgraded.sqlite;
      expect(dump(u, oldTables)).toEqual(before);
      const newObjects = objects(u);
      for (const o of oldObjects) expect(newObjects, o.name).toContainEqual(o);
      const added = newObjects.filter((o) => !oldObjects.some((x) => x.name === o.name)).map((o) => `${o.type} ${o.name}`);
      expect(added.sort()).toEqual(["index staple_groups_type_color_uq", "table staple_groups"]);
      expect(u.pragma("foreign_key_check")).toEqual([]);
      expect(u.pragma("integrity_check", { simple: true })).toBe("ok");
      const everything = dump(u, userTables(u));
      runMigrations(upgraded.db, UP_TO_0014);
      expect(dump(u, userTables(u))).toEqual(everything);
      runMigrations(upgraded.db, MIGRATIONS);

      const db = upgraded.db;
      expect(validateSessionToken(db, ownerSession)?.actor).toEqual({ kind: "owner" });
      const env = { SPOOLROOM_PRINTER_SYNC: "0" };
      evaluateAlerts(db, now, { env }); // baseline
      // Any brand of PLA Matte Charcoal: 1 sealed + 1 open = 1300 g, keep 2 sealed -> low.
      const { createStapleGroup } = await import("@/lib/inventory/staple-groups");
      const group = createStapleGroup(db, { productId: elegoo.id }, { minSealed: 2, minGrams: null });
      const r = evaluateAlerts(db, now + 1000, { env });
      expect(r.opened.map((a) => a.subjectKey)).toEqual([`group:${group.id}`]);
      // The Elegoo spool was bought last: the item suggests it.
      expect(listShopping(db).find((i) => i.title === "PLA Matte Charcoal · any brand")).toMatchObject({ productId: elegoo.id, quantity: 1 });
      // The old product rule (under 400 g) still fires on its own subject.
      changeSpoolStatus(db, bambuSpool.id, "archived", new Date(now + 2000));
      const r2 = evaluateAlerts(db, now + 2000, { env });
      expect(r2.opened.map((a) => a.subjectKey)).toEqual([`product:${bambu.id}`]);
      expect(exportBackup(db).tables.staple_groups).toEqual([expect.objectContaining({ id: group.id, type_key: "pla matte", color_key: "charcoal", min_sealed: 2 })]);
    } finally {
      upgraded.sqlite.close();
    }
  });
});

// 0014 -> the English-title cache for print names in other languages (0015): one new table and its
// two indexes, nothing else. Every old row stays as it was, a translation runs once on the upgraded
// data (fake client, shared spend log) and the cache is not in the JSON backup.
describe("upgrading an any-brand-staples database to name translations (0015)", () => {
  it("keeps every row, adds only name_translations, and a name is translated once", async () => {
    const ownerSession = generateToken(32);
    const now = Date.now();
    const live = freshFileDb();
    runMigrations(live.db, migrationsUpTo("0014_goofy_invaders"));
    const s = live.sqlite;
    s.prepare("insert into owner (id, password_hash, webauthn_user_id, created_at, updated_at) values (1, ?, 'owner-handle', ?, ?)").run(await hashPassword("the owner's password"), now, now);
    s.prepare("insert into sessions (id, created_at, expires_at, last_seen_at) values (?, ?, ?, ?)").run(hashToken(ownerSession), now, now + 1e9, now);
    seedOnOldSchema(live, { now, withP2S: true });
    s.prepare("insert into printer_sync_print_jobs (serial, subtask_name, status, started_at, snapshot, timeline, created_at, updated_at) values ('S1', '厨房手机支架', 'booked', ?, '[]', '[]', ?, ?)").run(now - 5000, now, now);

    const userTables = (sqlite: typeof s) =>
      sqlite
        .prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '__drizzle%' order by name")
        .all()
        .map((r) => (r as { name: string }).name);
    const dump = (sqlite: typeof s, tables: string[]) =>
      Object.fromEntries(tables.map((table) => [table, sqlite.prepare(`select * from "${table}" order by rowid`).all()]));
    const objects = (sqlite: typeof s) =>
      sqlite.prepare("select type, name, sql from sqlite_master where name not like 'sqlite_%' order by type, name").all() as { type: string; name: string; sql: string | null }[];
    const oldTables = userTables(s);
    const before = dump(s, oldTables);
    const oldObjects = objects(s);
    live.sqlite.close();

    const copyDir = fs.mkdtempSync(path.join(os.tmpdir(), "spoolroom-mig-copy-"));
    tmpDirs.push(copyDir);
    const copy = path.join(copyDir, "spoolroom.db");
    fs.copyFileSync(live.sqlite.name, copy);
    const upgraded = openDatabase(copy);
    try {
      // Pinned to 0011 so later migrations don't change what this proves.
      runMigrations(upgraded.db, migrationsUpTo("0015_boring_night_nurse"));
      const u = upgraded.sqlite;
      expect(dump(u, oldTables)).toEqual(before);
      const newObjects = objects(u);
      for (const o of oldObjects) expect(newObjects, o.name).toContainEqual(o);
      const added = newObjects.filter((o) => !oldObjects.some((x) => x.name === o.name)).map((o) => `${o.type} ${o.name}`);
      expect(added.sort()).toEqual(["index name_translations_due_idx", "index name_translations_source_unique", "table name_translations"]);
      expect(u.pragma("foreign_key_check")).toEqual([]);
      expect(u.pragma("integrity_check", { simple: true })).toBe("ok");

      // Later migrations on top, then the translation runs once on the upgraded data.
      runMigrations(upgraded.db, MIGRATIONS);
      const db = upgraded.db;
      expect(validateSessionToken(db, ownerSession)?.actor).toEqual({ kind: "owner" });
      const { translateNext, loadEnglishNames } = await import("@/lib/translate/service");
      const calls: string[] = [];
      const client = {
        beta: {
          messages: {
            async create(params: { messages: { content?: unknown }[] }) {
              calls.push(String(params.messages[0].content));
              return {
                id: "m", type: "message", role: "assistant", model: "claude-haiku-5-5", stop_sequence: null, stop_reason: "end_turn",
                content: [{ type: "text", text: JSON.stringify({ alreadyEnglish: false, english: "Kitchen Phone Stand" }), citations: null }],
                usage: { input_tokens: 300, output_tokens: 30, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
              } as never;
            },
          },
        },
      };
      expect(await translateNext({ db, client })).toMatchObject({ status: "translated", english: "Kitchen Phone Stand" });
      expect(calls).toEqual(["厨房手机支架"]);
      // The older prints' names follow, each asked about once, then there is nothing left.
      let last = await translateNext({ db, client });
      for (let i = 0; i < 20 && last.status !== "idle"; i++) last = await translateNext({ db, client });
      expect(last).toEqual({ status: "idle", reason: "nothing_pending" });
      expect(new Set(calls).size).toBe(calls.length);
      expect(loadEnglishNames(db).get("厨房手机支架")).toBe("Kitchen Phone Stand");
      expect(JSON.stringify(exportBackup(db))).not.toContain("name_translations");
    } finally {
      upgraded.sqlite.close();
    }
  });
});

// 0015 -> owner account recovery (0016): one new table (owner_recoveries) and its two indexes,
// nothing else. Every old row stays as it was; on the upgraded data a link made by the server
// command recovers the owner (old owner sessions and known devices gone, a member's session kept)
// and the table is not in the JSON backup.
describe("upgrading a name-translations database to owner recovery (0016)", () => {
  it("keeps every row, adds only owner_recoveries, and a server-made link recovers the owner", async () => {
    const ownerSession = generateToken(32);
    const memberSession = generateToken(32);
    const ownerDevice = generateToken(32);
    const now = Date.now();
    const live = freshFileDb();
    runMigrations(live.db, migrationsUpTo("0015_boring_night_nurse"));
    const s = live.sqlite;
    s.prepare("insert into owner (id, password_hash, webauthn_user_id, created_at, updated_at) values (1, ?, 'owner-handle', ?, ?)").run(await hashPassword("the owner's password"), now, now);
    s.prepare("insert into household_members (id, display_name, login_name, webauthn_user_id, created_at) values (3, 'Alex', 'alex', 'alex-handle', ?)").run(now);
    s.prepare("insert into sessions (id, created_at, expires_at, last_seen_at) values (?, ?, ?, ?)").run(hashToken(ownerSession), now, now + 1e9, now);
    s.prepare("insert into sessions (id, created_at, expires_at, last_seen_at, member_id) values (?, ?, ?, ?, 3)").run(hashToken(memberSession), now, now + 1e9, now);
    s.prepare("insert into known_devices (id, created_at, last_seen_at, expires_at) values (?, ?, ?, ?)").run(hashToken(ownerDevice), now, now, now + 1e9);
    seedOnOldSchema(live, { now, withP2S: true });

    const userTables = (sqlite: typeof s) =>
      sqlite
        .prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '__drizzle%' order by name")
        .all()
        .map((r) => (r as { name: string }).name);
    const dump = (sqlite: typeof s, tables: string[]) =>
      Object.fromEntries(tables.map((table) => [table, sqlite.prepare(`select * from "${table}" order by rowid`).all()]));
    const objects = (sqlite: typeof s) =>
      sqlite.prepare("select type, name, sql from sqlite_master where name not like 'sqlite_%' order by type, name").all() as { type: string; name: string; sql: string | null }[];
    const oldTables = userTables(s);
    const before = dump(s, oldTables);
    const oldObjects = objects(s);
    live.sqlite.close();

    const copyDir = fs.mkdtempSync(path.join(os.tmpdir(), "spoolroom-mig-copy-"));
    tmpDirs.push(copyDir);
    const copy = path.join(copyDir, "spoolroom.db");
    fs.copyFileSync(live.sqlite.name, copy);
    const upgraded = openDatabase(copy);
    try {
      // Pinned to 0016 so later migrations don't change what this proves.
      const UP_TO_0016 = migrationsUpTo("0016_yummy_the_phantom");
      runMigrations(upgraded.db, UP_TO_0016);
      const u = upgraded.sqlite;
      expect(dump(u, oldTables)).toEqual(before);
      const newObjects = objects(u);
      for (const o of oldObjects) expect(newObjects, o.name).toContainEqual(o);
      const added = newObjects.filter((o) => !oldObjects.some((x) => x.name === o.name)).map((o) => `${o.type} ${o.name}`);
      expect(added.sort()).toEqual(["index owner_recoveries_token_hash_uq", "index owner_recoveries_used_at_idx", "table owner_recoveries"]);
      expect(u.pragma("foreign_key_check")).toEqual([]);
      expect(u.pragma("integrity_check", { simple: true })).toBe("ok");
      const everything = dump(u, userTables(u));
      runMigrations(upgraded.db, UP_TO_0016);
      expect(dump(u, userTables(u))).toEqual(everything);

      runMigrations(upgraded.db, MIGRATIONS);
      const db = upgraded.db;
      expect(validateSessionToken(db, ownerSession)?.actor).toEqual({ kind: "owner" });
      const { issueOwnerRecovery } = await import("../../ops/docker/recover-owner.mjs");
      const { completeOwnerRecovery } = await import("@/lib/auth/recovery");
      const { token } = issueOwnerRecovery(u);
      const newHash = await hashPassword("a recovered owner password");
      expect(completeOwnerRecovery(db, { token, passwordHash: newHash, removePasskeys: false })).toEqual({ ok: true, passkeysRemoved: 0 });
      expect(validateSessionToken(db, ownerSession)).toBeNull();
      expect(validateSessionToken(db, memberSession)?.actor).toMatchObject({ kind: "member", memberId: 3 });
      expect(isKnownDeviceTokenFor(db, ownerDevice, null)).toBe(false);
      const stored = u.prepare("select password_hash from owner").get() as { password_hash: string };
      expect(await verifyPassword(stored.password_hash, "a recovered owner password")).toBe(true);
      expect(JSON.stringify(exportBackup(db))).not.toContain("owner_recoveries");
    } finally {
      upgraded.sqlite.close();
    }
  });
});

// 0016 -> print-done notifications (0017): one nullable column (printer_sync_print_jobs.notified_at)
// and one index on ended_at, nothing else. Every old row stays as it was (the new column null); prints
// that ended before the upgrade are never announced (the first run is a baseline), a print that ends
// afterwards is announced once.
describe("upgrading an owner-recovery database to print-done notifications (0017)", () => {
  it("keeps every row, adds only notified_at and its index, and old prints never fire", async () => {
    const ownerSession = generateToken(32);
    const now = Date.now();
    const live = freshFileDb();
    runMigrations(live.db, migrationsUpTo("0016_yummy_the_phantom"));
    const s = live.sqlite;
    s.prepare("insert into owner (id, password_hash, webauthn_user_id, created_at, updated_at) values (1, ?, 'owner-handle', ?, ?)").run(await hashPassword("the owner's password"), now, now);
    s.prepare("insert into sessions (id, created_at, expires_at, last_seen_at) values (?, ?, ?, ?)").run(hashToken(ownerSession), now, now + 1e9, now);
    seedOnOldSchema(live, { now, withP2S: true });
    const job = s.prepare(
      "insert into printer_sync_print_jobs (serial, task_id, subtask_name, status, result, started_at, ended_at, snapshot, timeline, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, '[]', '[]', ?, ?)",
    );
    job.run(SEED_P2S_SERIAL, "900001", "Ended before the upgrade", "booked", "FINISH", now - 3_600_000, now - 60_000, now, now);
    job.run(SEED_P2S_SERIAL, "900002", "Still printing", "running", null, now - 600_000, null, now, now);

    const userTables = (sqlite: typeof s) =>
      sqlite
        .prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '__drizzle%' order by name")
        .all()
        .map((r) => (r as { name: string }).name);
    const dump = (sqlite: typeof s, tables: string[]) =>
      Object.fromEntries(tables.map((table) => [table, sqlite.prepare(`select * from "${table}" order by rowid`).all()]));
    const objects = (sqlite: typeof s) =>
      sqlite.prepare("select type, name, sql from sqlite_master where name not like 'sqlite_%' order by type, name").all() as { type: string; name: string; sql: string | null }[];
    const oldTables = userTables(s);
    const before = dump(s, oldTables);
    const oldObjects = objects(s);
    expect((before.printer_sync_print_jobs as unknown[]).length).toBeGreaterThanOrEqual(2);
    live.sqlite.close();

    const copyDir = fs.mkdtempSync(path.join(os.tmpdir(), "spoolroom-mig-copy-"));
    tmpDirs.push(copyDir);
    const copy = path.join(copyDir, "spoolroom.db");
    fs.copyFileSync(live.sqlite.name, copy);
    const upgraded = openDatabase(copy);
    try {
      // Pinned to 0017 so later migrations don't change what this proves.
      const UP_TO_0017 = migrationsUpTo("0017_last_princess_powerful");
      runMigrations(upgraded.db, UP_TO_0017);
      const u = upgraded.sqlite;
      expect(dump(u, oldTables)).toEqual({
        ...before,
        printer_sync_print_jobs: (before.printer_sync_print_jobs as Record<string, unknown>[]).map((r) => ({ ...r, notified_at: null })),
      });
      const newObjects = objects(u);
      for (const o of oldObjects.filter((x) => x.name !== "printer_sync_print_jobs")) expect(newObjects, o.name).toContainEqual(o);
      const added = newObjects.filter((o) => !oldObjects.some((x) => x.name === o.name)).map((o) => `${o.type} ${o.name}`);
      expect(added).toEqual(["index printer_sync_print_jobs_ended_idx"]);
      expect(newObjects.find((o) => o.name === "printer_sync_print_jobs")!.sql).toContain("`notified_at` integer");
      expect(u.pragma("foreign_key_check")).toEqual([]);
      expect(u.pragma("integrity_check", { simple: true })).toBe("ok");
      const everything = dump(u, userTables(u));
      runMigrations(upgraded.db, UP_TO_0017);
      expect(dump(u, userTables(u))).toEqual(everything);

      runMigrations(upgraded.db, MIGRATIONS);
      const db = upgraded.db;
      expect(validateSessionToken(db, ownerSession)?.actor).toEqual({ kind: "owner" });
      const { collectPrintNotices } = await import("@/lib/print-notify/service");
      // First run after the deploy: a baseline, nothing announced; the old print never is.
      expect(collectPrintNotices(db, now)).toEqual([]);
      expect(collectPrintNotices(db, now + 60_000)).toEqual([]);
      // The print that was running finishes after the upgrade: announced once.
      u.prepare("update printer_sync_print_jobs set status = 'needs_review', result = 'FINISH', ended_at = ? where task_id = '900002'").run(now + 120_000);
      const notices = collectPrintNotices(db, now + 130_000);
      expect(notices.map((n) => n.title)).toEqual([expect.stringMatching(/ finished: Still printing$/)]);
      expect(collectPrintNotices(db, now + 190_000)).toEqual([]);
      expect(u.prepare("select task_id, notified_at from printer_sync_print_jobs where task_id like '9000%' order by task_id").all()).toEqual([
        { task_id: "900001", notified_at: null },
        { task_id: "900002", notified_at: now + 130_000 },
      ]);
    } finally {
      upgraded.sqlite.close();
    }
  });
});

// 0017 -> the runs-out forecast (0018): one nullable INTEGER column `min_days` on reorder_rules and
// on staple_groups (plain ALTER TABLE ... ADD, no rebuild), nothing else. Every old row stays as it
// was with min_days null; the old sealed / grams rules still evaluate, and a days rule set on an old
// rule row fires the existing low_stock alert from the usage history recorded before the upgrade.
describe("upgrading a print-done notifications database to the runs-out forecast (0018)", () => {
  it("keeps every row, adds only the two min_days columns, and a days rule fires on old usage", async () => {
    const ownerSession = generateToken(32);
    const now = Date.now();
    const DAY = 86_400_000;
    const live = freshFileDb();
    runMigrations(live.db, migrationsUpTo("0017_last_princess_powerful"));
    const s = live.sqlite;
    s.prepare("insert into owner (id, password_hash, webauthn_user_id, created_at, updated_at) values (1, ?, 'owner-handle', ?, ?)").run(await hashPassword("the owner's password"), now, now);
    s.prepare("insert into sessions (id, created_at, expires_at, last_seen_at) values (?, ?, ?, ?)").run(hashToken(ownerSession), now, now + 1e9, now);
    seedOnOldSchema(live, { now, withP2S: true });
    // A third-party PETG used over the last month (raw SQL rule rows: today's writers set min_days).
    const teal = createProduct(live.db, { brandName: "Polymaker", material: "PETG", colorName: "Teal", netWeightG: 1000 });
    s.prepare("insert into reorder_rules (product_id, staple, min_sealed, min_grams, notes) values (?, 1, 0, 100, 'keep some')").run(teal.id);
    s.prepare("insert into staple_groups (type_key, type_label, color_key, color_label, min_sealed, min_grams, created_at, updated_at) values ('petg', 'PETG', 'teal', 'Teal', 0, 50, ?, ?)").run(now, now);
    const [tealSpool] = createSpools(live.db, { productId: teal.id, status: "open" }, new Date(now - 40 * DAY));
    setRemainingManually(live.db, { spoolId: tealSpool.id, remainingG: 700 }, new Date(now - 30 * DAY));
    setRemainingManually(live.db, { spoolId: tealSpool.id, remainingG: 200 }, new Date(now - 2 * DAY));

    const userTables = (sqlite: typeof s) =>
      sqlite
        .prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '__drizzle%' order by name")
        .all()
        .map((r) => (r as { name: string }).name);
    const dump = (sqlite: typeof s, tables: string[]) =>
      Object.fromEntries(tables.map((table) => [table, sqlite.prepare(`select * from "${table}" order by rowid`).all()]));
    const objects = (sqlite: typeof s) =>
      sqlite.prepare("select type, name, sql from sqlite_master where name not like 'sqlite_%' order by type, name").all() as { type: string; name: string; sql: string | null }[];
    const oldTables = userTables(s);
    const before = dump(s, oldTables);
    const oldObjects = objects(s);
    expect((before.reorder_rules as unknown[]).length).toBeGreaterThan(0);
    expect((before.staple_groups as unknown[]).length).toBe(1);
    live.sqlite.close();

    const copyDir = fs.mkdtempSync(path.join(os.tmpdir(), "spoolroom-mig-copy-"));
    tmpDirs.push(copyDir);
    const copy = path.join(copyDir, "spoolroom.db");
    fs.copyFileSync(live.sqlite.name, copy);
    const upgraded = openDatabase(copy);
    // Pinned to 0018 so later migrations don't change what this proves.
    const UP_TO_0018 = migrationsUpTo("0018_absurd_molecule_man");
    try {
      runMigrations(upgraded.db, UP_TO_0018);
      const u = upgraded.sqlite;
      const withDays = (rows: unknown) => (rows as Record<string, unknown>[]).map((r) => ({ ...r, min_days: null }));
      expect(dump(u, oldTables)).toEqual({ ...before, reorder_rules: withDays(before.reorder_rules), staple_groups: withDays(before.staple_groups) });
      const newObjects = objects(u);
      const changed = new Set(["reorder_rules", "staple_groups"]);
      for (const o of oldObjects.filter((x) => !changed.has(x.name))) expect(newObjects, o.name).toContainEqual(o);
      expect(newObjects.map((o) => `${o.type} ${o.name}`)).toEqual(oldObjects.map((o) => `${o.type} ${o.name}`));
      expect(newObjects.find((o) => o.name === "reorder_rules")!.sql).toContain("`min_days` integer");
      expect(newObjects.find((o) => o.name === "staple_groups")!.sql).toContain("`min_days` integer");
      expect(u.pragma("foreign_key_check")).toEqual([]);
      expect(u.pragma("integrity_check", { simple: true })).toBe("ok");
      const everything = dump(u, userTables(u));
      runMigrations(upgraded.db, UP_TO_0018);
      expect(dump(u, userTables(u))).toEqual(everything);
      runMigrations(upgraded.db, MIGRATIONS);

      const db = upgraded.db;
      expect(validateSessionToken(db, ownerSession)?.actor).toEqual({ kind: "owner" });
      const env = { SPOOLROOM_PRINTER_SYNC: "0" };
      evaluateAlerts(db, now, { env }); // baseline
      // The old rules (200 g on hand, over 100 g / 50 g) are not low; nothing about Teal is open.
      expect(listShopping(db).map((i) => i.title)).not.toContain("Polymaker PETG Teal");
      // 800 g over 30 days = 26.7 g a day: 200 g lasts ~7 days, under a 14-day rule on the old row.
      setStaple(db, teal.id, true, { minDays: 14 });
      const r = evaluateAlerts(db, now + 1000, { env });
      expect(r.opened).toEqual([
        expect.objectContaining({ kind: "low_stock", subjectKey: `product:${teal.id}`, body: "about 7 days left at your pace (rule: 14 days). It's on the shopping list." }),
      ]);
      expect(exportBackup(db).tables.reorder_rules).toContainEqual(expect.objectContaining({ product_id: teal.id, min_grams: 100, min_days: 14, notes: "keep some" }));
    } finally {
      upgraded.sqlite.close();
    }
  });
});

// 0018 -> the Home Assistant link (0019): one new table (ha_tokens) and its two indexes, nothing
// else. Every old row stays as it was; on the upgraded data a token made in Settings reads the
// household (printers, low stock, the runs-out forecast) through the feed, and the table is not in
// the JSON backup.
describe("upgrading a runs-out forecast database to the Home Assistant link (0019)", () => {
  it("keeps every row, adds only ha_tokens, and a new token reads the old household", async () => {
    const ownerSession = generateToken(32);
    const now = Date.now();
    const live = freshFileDb();
    runMigrations(live.db, migrationsUpTo("0018_absurd_molecule_man"));
    const s = live.sqlite;
    s.prepare("insert into owner (id, password_hash, webauthn_user_id, created_at, updated_at) values (1, ?, 'owner-handle', ?, ?)").run(await hashPassword("the owner's password"), now, now);
    s.prepare("insert into sessions (id, created_at, expires_at, last_seen_at) values (?, ?, ?, ?)").run(hashToken(ownerSession), now, now + 1e9, now);
    seedOnOldSchema(live, { now, withP2S: true, upkeep: true });
    s.prepare("update reorder_rules set min_days = 14").run();

    const userTables = (sqlite: typeof s) =>
      sqlite
        .prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '__drizzle%' order by name")
        .all()
        .map((r) => (r as { name: string }).name);
    const dump = (sqlite: typeof s, tables: string[]) =>
      Object.fromEntries(tables.map((table) => [table, sqlite.prepare(`select * from "${table}" order by rowid`).all()]));
    const objects = (sqlite: typeof s) =>
      sqlite.prepare("select type, name, sql from sqlite_master where name not like 'sqlite_%' order by type, name").all() as { type: string; name: string; sql: string | null }[];
    const oldTables = userTables(s);
    const before = dump(s, oldTables);
    const oldObjects = objects(s);
    expect((before.spools as unknown[]).length).toBeGreaterThan(0);
    live.sqlite.close();

    const copyDir = fs.mkdtempSync(path.join(os.tmpdir(), "spoolroom-mig-copy-"));
    tmpDirs.push(copyDir);
    const copy = path.join(copyDir, "spoolroom.db");
    fs.copyFileSync(live.sqlite.name, copy);
    const upgraded = openDatabase(copy);
    // Pinned to 0019 so later migrations don't change what this proves.
    const UP_TO_0019 = migrationsUpTo("0019_cold_guardian");
    try {
      runMigrations(upgraded.db, UP_TO_0019);
      const u = upgraded.sqlite;
      expect(dump(u, oldTables)).toEqual(before);
      const newObjects = objects(u);
      for (const o of oldObjects) expect(newObjects, o.name).toContainEqual(o);
      const added = newObjects.filter((o) => !oldObjects.some((x) => x.name === o.name)).map((o) => `${o.type} ${o.name}`);
      expect(added.sort()).toEqual(["index ha_tokens_revoked_idx", "index ha_tokens_token_hash_uq", "table ha_tokens"]);
      expect(u.pragma("foreign_key_check")).toEqual([]);
      expect(u.pragma("integrity_check", { simple: true })).toBe("ok");
      const everything = dump(u, userTables(u));
      runMigrations(upgraded.db, UP_TO_0019);
      expect(dump(u, userTables(u))).toEqual(everything);
      runMigrations(upgraded.db, MIGRATIONS);

      const db = upgraded.db;
      expect(validateSessionToken(db, ownerSession)?.actor).toEqual({ kind: "owner" });
      const { createHaToken, authenticateHaToken } = await import("@/lib/ha/tokens");
      const { buildHaState } = await import("@/lib/ha/state");
      const { haStateSchema } = await import("@/lib/ha/state-schema");
      const { token } = createHaToken(db, "Home Assistant", now);
      expect(authenticateHaToken(db, token, { now })).not.toBeNull();
      const state = haStateSchema.parse(buildHaState(db, now, { env: { SPOOLROOM_PRINTER_SYNC: "0" } }));
      expect(state.printers.map((p) => p.name).sort()).toEqual(["Garage P1S", "Workshop P2S"]);
      expect(state.lowStock.map((l) => l.name)).toContain("Bambu Lab PLA Matte Test Charcoal");
      expect(state.staples.every((x) => x.minDays === 14)).toBe(true);
      expect(state.summary.maintenanceDueCount).toBe(2);
      expect(JSON.stringify(exportBackup(db))).not.toContain("ha_tokens");
    } finally {
      upgraded.sqlite.close();
    }
  });
});

// 0019 -> the run-out warning (0020): two nullable columns on printer_sync_print_jobs (plan_grams_json
// text, runout_warned_at integer; plain ALTER TABLE ... ADD, no rebuild, no index), nothing else. Every
// old row stays as it was with both null; a print that was running before the upgrade is never looked
// at (the baseline is set at the first start), and its end is still announced by print-done
// notifications as before.
describe("upgrading a Home Assistant link database to the run-out warning (0020)", () => {
  it("keeps every row, adds only the two columns, and prints from before the upgrade are never warned about", async () => {
    const ownerSession = generateToken(32);
    const now = Date.now();
    const live = freshFileDb();
    runMigrations(live.db, migrationsUpTo("0019_cold_guardian"));
    const s = live.sqlite;
    s.prepare("insert into owner (id, password_hash, webauthn_user_id, created_at, updated_at) values (1, ?, 'owner-handle', ?, ?)").run(await hashPassword("the owner's password"), now, now);
    s.prepare("insert into sessions (id, created_at, expires_at, last_seen_at) values (?, ?, ?, ?)").run(hashToken(ownerSession), now, now + 1e9, now);
    seedOnOldSchema(live, { now, withP2S: true, upkeep: true });
    const job = s.prepare(
      "insert into printer_sync_print_jobs (serial, task_id, subtask_name, status, result, started_at, ended_at, last_percent, snapshot, timeline, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, '[]', '[]', ?, ?)",
    );
    job.run(SEED_P2S_SERIAL, "910001", "Ended before the upgrade", "booked", "FINISH", now - 3_600_000, now - 60_000, 100, now, now);
    job.run(SEED_P2S_SERIAL, "910002", "Running across the upgrade", "running", null, now - 600_000, null, 40, now, now);

    const userTables = (sqlite: typeof s) =>
      sqlite
        .prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '__drizzle%' order by name")
        .all()
        .map((r) => (r as { name: string }).name);
    const dump = (sqlite: typeof s, tables: string[]) =>
      Object.fromEntries(tables.map((table) => [table, sqlite.prepare(`select * from "${table}" order by rowid`).all()]));
    const objects = (sqlite: typeof s) =>
      sqlite.prepare("select type, name, sql from sqlite_master where name not like 'sqlite_%' order by type, name").all() as { type: string; name: string; sql: string | null }[];
    const oldTables = userTables(s);
    const before = dump(s, oldTables);
    const oldObjects = objects(s);
    expect((before.printer_sync_print_jobs as unknown[]).length).toBeGreaterThanOrEqual(2);
    live.sqlite.close();

    const copyDir = fs.mkdtempSync(path.join(os.tmpdir(), "spoolroom-mig-copy-"));
    tmpDirs.push(copyDir);
    const copy = path.join(copyDir, "spoolroom.db");
    fs.copyFileSync(live.sqlite.name, copy);
    const upgraded = openDatabase(copy);
    // Pinned to 0020 so later migrations don't change what this proves.
    const UP_TO_0020 = migrationsUpTo("0020_daffy_silvermane");
    try {
      runMigrations(upgraded.db, UP_TO_0020);
      const u = upgraded.sqlite;
      expect(dump(u, oldTables)).toEqual({
        ...before,
        printer_sync_print_jobs: (before.printer_sync_print_jobs as Record<string, unknown>[]).map((r) => ({ ...r, plan_grams_json: null, runout_warned_at: null })),
      });
      const newObjects = objects(u);
      for (const o of oldObjects.filter((x) => x.name !== "printer_sync_print_jobs")) expect(newObjects, o.name).toContainEqual(o);
      expect(newObjects.map((o) => `${o.type} ${o.name}`)).toEqual(oldObjects.map((o) => `${o.type} ${o.name}`));
      const jobsSql = newObjects.find((o) => o.name === "printer_sync_print_jobs")!.sql!;
      expect(jobsSql).toContain("`plan_grams_json` text");
      expect(jobsSql).toContain("`runout_warned_at` integer");
      expect(u.pragma("foreign_key_check")).toEqual([]);
      expect(u.pragma("integrity_check", { simple: true })).toBe("ok");
      const everything = dump(u, userTables(u));
      runMigrations(upgraded.db, UP_TO_0020);
      expect(dump(u, userTables(u))).toEqual(everything);
      runMigrations(upgraded.db, MIGRATIONS);

      const db = upgraded.db;
      expect(validateSessionToken(db, ownerSession)?.actor).toEqual({ kind: "owner" });
      const { collectRunoutNotices } = await import("@/lib/print-notify/runout-service");
      const { nextPlanLookupAt, readRunoutBaseline } = await import("@/lib/printer-sync/runout-plan");
      const running = u.prepare("select id from printer_sync_print_jobs where task_id = '910002'").get() as { id: number };
      // First run after the deploy: the baseline; the print running across the upgrade is never looked at.
      expect(collectRunoutNotices(db, now)).toEqual([]);
      expect(readRunoutBaseline(db)).toBe(now);
      expect(nextPlanLookupAt(db, running.id)).toBeNull();
      expect(collectRunoutNotices(db, now + 60_000)).toEqual([]);
      expect(u.prepare("select task_id, plan_grams_json, runout_warned_at from printer_sync_print_jobs where task_id like '9100%' order by task_id").all()).toEqual([
        { task_id: "910001", plan_grams_json: null, runout_warned_at: null },
        { task_id: "910002", plan_grams_json: null, runout_warned_at: null },
      ]);
      // Print-done notifications still work on the old rows: the running print ends and is announced once.
      const { collectPrintNotices } = await import("@/lib/print-notify/service");
      expect(collectPrintNotices(db, now)).toEqual([]);
      u.prepare("update printer_sync_print_jobs set status = 'needs_review', result = 'FINISH', ended_at = ? where task_id = '910002'").run(now + 120_000);
      expect(collectPrintNotices(db, now + 130_000).map((n) => n.title)).toEqual([expect.stringMatching(/ finished: Running across the upgrade$/)]);
    } finally {
      upgraded.sqlite.close();
    }
  });
});

// 0020 -> projects (0021): two new tables (projects, project_prints) and their three indexes, nothing
// else. Every old row stays as it was; on the upgraded data a project groups prints recorded before
// the upgrade (their grams and cost come out of the old bookings), deleting it leaves every print and
// booking alone, and neither table is in the JSON backup.
describe("upgrading a run-out warning database to projects (0021)", () => {
  it("keeps every row, adds only the two tables, and a project groups prints from before the upgrade", async () => {
    const ownerSession = generateToken(32);
    const now = Date.now();
    const live = freshFileDb();
    runMigrations(live.db, migrationsUpTo("0020_daffy_silvermane"));
    const s = live.sqlite;
    s.prepare("insert into owner (id, password_hash, webauthn_user_id, created_at, updated_at) values (1, ?, 'owner-handle', ?, ?)").run(await hashPassword("the owner's password"), now, now);
    s.prepare("insert into sessions (id, created_at, expires_at, last_seen_at) values (?, ?, ?, ?)").run(hashToken(ownerSession), now, now + 1e9, now);
    seedOnOldSchema(live, { now, withP2S: true, upkeep: true });
    const job = s.prepare(
      "insert into printer_sync_print_jobs (serial, task_id, subtask_name, status, result, started_at, ended_at, last_percent, snapshot, timeline, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, '[]', '[]', ?, ?)",
    );
    job.run(SEED_P2S_SERIAL, "920001", "Shelf bracket", "booked", "FINISH", now - 7_200_000, now - 3_600_000, 100, now, now);
    job.run(SEED_P2S_SERIAL, "920002", "Shelf bracket", "booked", "FAILED", now - 3_000_000, now - 2_400_000, 40, now, now);
    const ids = (s.prepare("select id from printer_sync_print_jobs where task_id like '9200%' order by task_id").all() as { id: number }[]).map((r) => r.id);
    const anySpool = s.prepare("select id from spools order by id limit 1").get() as { id: number };
    const line = s.prepare("insert into printer_sync_print_usage (job_id, unit_index, tray_index, spool_id, grams, factor, status, created_at) values (?, 0, 0, ?, ?, 1, 'booked', ?)");
    line.run(ids[0], anySpool.id, 120, now);
    line.run(ids[1], anySpool.id, 30, now);

    const userTables = (sqlite: typeof s) =>
      sqlite
        .prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '__drizzle%' order by name")
        .all()
        .map((r) => (r as { name: string }).name);
    const dump = (sqlite: typeof s, tables: string[]) =>
      Object.fromEntries(tables.map((table) => [table, sqlite.prepare(`select * from "${table}" order by rowid`).all()]));
    const objects = (sqlite: typeof s) =>
      sqlite.prepare("select type, name, sql from sqlite_master where name not like 'sqlite_%' order by type, name").all() as { type: string; name: string; sql: string | null }[];
    const oldTables = userTables(s);
    const before = dump(s, oldTables);
    const oldObjects = objects(s);
    expect((before.printer_sync_print_usage as unknown[]).length).toBeGreaterThanOrEqual(2);
    live.sqlite.close();

    const copyDir = fs.mkdtempSync(path.join(os.tmpdir(), "spoolroom-mig-copy-"));
    tmpDirs.push(copyDir);
    const copy = path.join(copyDir, "spoolroom.db");
    fs.copyFileSync(live.sqlite.name, copy);
    const upgraded = openDatabase(copy);
    // Pinned to 0021 so later migrations don't change what this proves.
    const UP_TO_0021 = migrationsUpTo("0021_public_serpent_society");
    try {
      runMigrations(upgraded.db, UP_TO_0021);
      const u = upgraded.sqlite;
      expect(dump(u, oldTables)).toEqual(before);
      const newObjects = objects(u);
      for (const o of oldObjects) expect(newObjects, o.name).toContainEqual(o);
      const added = newObjects.filter((o) => !oldObjects.some((x) => x.name === o.name)).map((o) => `${o.type} ${o.name}`);
      expect(added.sort()).toEqual([
        "index project_prints_job_uq",
        "index project_prints_project_idx",
        "index projects_status_idx",
        "table project_prints",
        "table projects",
      ]);
      expect(u.pragma("foreign_key_check")).toEqual([]);
      expect(u.pragma("integrity_check", { simple: true })).toBe("ok");
      const everything = dump(u, userTables(u));
      runMigrations(upgraded.db, UP_TO_0021);
      expect(dump(u, userTables(u))).toEqual(everything);
      runMigrations(upgraded.db, MIGRATIONS);

      const db = upgraded.db;
      expect(validateSessionToken(db, ownerSession)?.actor).toEqual({ kind: "owner" });
      const { createProject, deleteProject, getProject, setPrintsProject } = await import("@/lib/projects/service");
      const project = createProject(db, { name: "Garage shelves" }, null, now);
      expect(setPrintsProject(db, ids, project.id, null, now)).toBe(2);
      const got = getProject(db, project.id)!;
      expect(got.totals).toMatchObject({ prints: 2, finished: 1, failed: 1, successRate: 0.5, gramsTotal: 150 });
      expect(JSON.stringify(exportBackup(db))).not.toContain("Garage shelves");
      const kept = dump(u, oldTables);
      deleteProject(db, project.id);
      expect(dump(u, oldTables)).toEqual(kept);
      expect(u.prepare("select count(*) as n from project_prints").get()).toEqual({ n: 0 });
    } finally {
      upgraded.sqlite.close();
    }
  });
});

// 0021 -> sale alerts for staples (0022): two new tables (sale_watches, sale_price_history) and their
// three indexes, nothing else. Every old row stays as it was; on the upgraded data a staple with a
// store link is watched, its first reading is a baseline and a later drop is announced; neither
// table is in the JSON backup (a cache).
describe("upgrading a projects database to sale alerts (0022)", () => {
  it("keeps every row, adds only the two price watch tables, and an old staple is watched", async () => {
    const ownerSession = generateToken(32);
    const now = Date.now();
    const live = freshFileDb();
    runMigrations(live.db, migrationsUpTo("0021_public_serpent_society"));
    const s = live.sqlite;
    s.prepare("insert into owner (id, password_hash, webauthn_user_id, created_at, updated_at) values (1, ?, 'owner-handle', ?, ?)").run(await hashPassword("the owner's password"), now, now);
    s.prepare("insert into sessions (id, created_at, expires_at, last_seen_at) values (?, ?, ?, ?)").run(hashToken(ownerSession), now, now + 1e9, now);
    seedOnOldSchema(live, { now, withP2S: true, upkeep: true });
    const staple = s.prepare("select product_id from reorder_rules where staple = 1 order by product_id limit 1").get() as { product_id: number } | undefined;
    expect(staple).toBeDefined();
    const PAGE = "https://shop.example.com/products/pla-test";
    s.prepare("update products set store_url = ? where id = ?").run(`${PAGE}?variant=501`, staple!.product_id);

    const userTables = (sqlite: typeof s) =>
      sqlite
        .prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '__drizzle%' order by name")
        .all()
        .map((r) => (r as { name: string }).name);
    const dump = (sqlite: typeof s, tables: string[]) =>
      Object.fromEntries(tables.map((table) => [table, sqlite.prepare(`select * from "${table}" order by rowid`).all()]));
    const objects = (sqlite: typeof s) =>
      sqlite.prepare("select type, name, sql from sqlite_master where name not like 'sqlite_%' order by type, name").all() as { type: string; name: string; sql: string | null }[];
    const oldTables = userTables(s);
    const before = dump(s, oldTables);
    const oldObjects = objects(s);
    expect((before.reorder_rules as unknown[]).length).toBeGreaterThan(0);
    live.sqlite.close();

    const copyDir = fs.mkdtempSync(path.join(os.tmpdir(), "spoolroom-mig-copy-"));
    tmpDirs.push(copyDir);
    const copy = path.join(copyDir, "spoolroom.db");
    fs.copyFileSync(live.sqlite.name, copy);
    const upgraded = openDatabase(copy);
    // Pinned to 0022 so later migrations don't change what this proves.
    const UP_TO_0022 = migrationsUpTo("0022_unknown_hercules");
    try {
      runMigrations(upgraded.db, UP_TO_0022);
      const u = upgraded.sqlite;
      expect(dump(u, oldTables)).toEqual(before);
      const newObjects = objects(u);
      for (const o of oldObjects) expect(newObjects, o.name).toContainEqual(o);
      const added = newObjects.filter((o) => !oldObjects.some((x) => x.name === o.name)).map((o) => `${o.type} ${o.name}`);
      expect(added.sort()).toEqual([
        "index sale_price_history_product_idx",
        "index sale_watches_next_check_idx",
        "index sale_watches_product_uq",
        "table sale_price_history",
        "table sale_watches",
      ]);
      expect(u.pragma("foreign_key_check")).toEqual([]);
      expect(u.pragma("integrity_check", { simple: true })).toBe("ok");
      const everything = dump(u, userTables(u));
      runMigrations(upgraded.db, UP_TO_0022);
      expect(dump(u, userTables(u))).toEqual(everything);
      runMigrations(upgraded.db, MIGRATIONS);

      const db = upgraded.db;
      expect(validateSessionToken(db, ownerSession)?.actor).toEqual({ kind: "owner" });
      const { syncWatches, checkWatch, clearSaleCachesForTests } = await import("@/lib/sale-watch/service");
      clearSaleCachesForTests();
      expect(syncWatches(db, now, false).watched).toBeGreaterThanOrEqual(1);
      const page = (price: number) =>
        `<script>Shopify.currency = {"active":"USD"};</script><script type="application/ld+json">${JSON.stringify({ "@type": "Product", name: "PLA", offers: [{ "@type": "Offer", sku: "501", url: `${PAGE}?variant=501`, price, priceCurrency: "USD", availability: "https://schema.org/InStock" }] })}</script>`;
      const fetcherFor = (price: number) =>
        (async (url: string) => {
          if (url !== PAGE) throw new Error(`unexpected ${url}`);
          return { url, status: 200, contentType: "text/html", headers: { "content-type": "text/html" }, body: Buffer.from(page(price)) };
        }) as never;
      const deps = (price: number, at: number) => ({ fetcher: fetcherFor(price), gapMs: 0, now: () => at, fixtures: false, cacheMs: 0 });
      expect(await checkWatch(db, staple!.product_id, deps(24.99, now))).toMatchObject({ outcome: "ok", change: "baseline", notice: null });
      const drop = await checkWatch(db, staple!.product_id, deps(19.99, now + 86_400_000));
      expect(drop).toMatchObject({ outcome: "ok", change: "drop" });
      expect(drop.notice?.body).toMatch(/^19\.99 USD \(was 24\.99\)/);
      const json = JSON.stringify(exportBackup(db));
      expect(json).not.toContain("sale_watches");
      expect(json).not.toContain("sale_price_history");
      expect(json).not.toContain("saleWatches");
    } finally {
      upgraded.sqlite.close();
    }
  });
});

// 0022 -> the print queue (0023): one new table (print_queue_items) and its two indexes, nothing else.
// Every old row stays as it was; on the upgraded data a model printed before the upgrade can be
// queued, a print that finished before it was added doesn't count, one that finishes after does,
// and the queue is in the JSON backup.
describe("upgrading a sale alerts database to the print queue (0023)", () => {
  it("keeps every row, adds only print_queue_items, and queues a model printed before the upgrade", async () => {
    const ownerSession = generateToken(32);
    const now = Date.now();
    const live = freshFileDb();
    runMigrations(live.db, migrationsUpTo("0022_unknown_hercules"));
    const s = live.sqlite;
    s.prepare("insert into owner (id, password_hash, webauthn_user_id, created_at, updated_at) values (1, ?, 'owner-handle', ?, ?)").run(await hashPassword("the owner's password"), now, now);
    s.prepare("insert into sessions (id, created_at, expires_at, last_seen_at) values (?, ?, ?, ?)").run(hashToken(ownerSession), now, now + 1e9, now);
    seedOnOldSchema(live, { now, withP2S: true, upkeep: true });
    const job = s.prepare(
      "insert into printer_sync_print_jobs (serial, task_id, subtask_name, status, result, started_at, ended_at, last_percent, snapshot, timeline, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, '[]', '[]', ?, ?)",
    );
    job.run(SEED_P2S_SERIAL, "920001", "Desk Hook", "booked", "FINISH", now - 3_600_000, now - 60_000, 100, now, now);

    const userTables = (sqlite: typeof s) =>
      sqlite
        .prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '__drizzle%' order by name")
        .all()
        .map((r) => (r as { name: string }).name);
    const dump = (sqlite: typeof s, tables: string[]) =>
      Object.fromEntries(tables.map((table) => [table, sqlite.prepare(`select * from "${table}" order by rowid`).all()]));
    const objects = (sqlite: typeof s) =>
      sqlite.prepare("select type, name, sql from sqlite_master where name not like 'sqlite_%' order by type, name").all() as { type: string; name: string; sql: string | null }[];
    const oldTables = userTables(s);
    const before = dump(s, oldTables);
    const oldObjects = objects(s);
    expect((before.spools as unknown[]).length).toBeGreaterThan(0);
    live.sqlite.close();

    const copyDir = fs.mkdtempSync(path.join(os.tmpdir(), "spoolroom-mig-copy-"));
    tmpDirs.push(copyDir);
    const copy = path.join(copyDir, "spoolroom.db");
    fs.copyFileSync(live.sqlite.name, copy);
    const upgraded = openDatabase(copy);
    // Pinned to 0023 so later migrations don't change what this proves.
    const UP_TO_0023 = migrationsUpTo("0023_wakeful_mac_gargan");
    try {
      runMigrations(upgraded.db, UP_TO_0023);
      const u = upgraded.sqlite;
      expect(dump(u, oldTables)).toEqual(before);
      const newObjects = objects(u);
      for (const o of oldObjects) expect(newObjects, o.name).toContainEqual(o);
      const added = newObjects.filter((o) => !oldObjects.some((x) => x.name === o.name)).map((o) => `${o.type} ${o.name}`);
      expect(added.sort()).toEqual(["index print_queue_items_model_idx", "index print_queue_items_position_idx", "table print_queue_items"]);
      expect(u.pragma("foreign_key_check")).toEqual([]);
      expect(u.pragma("integrity_check", { simple: true })).toBe("ok");
      const everything = dump(u, userTables(u));
      runMigrations(upgraded.db, UP_TO_0023);
      expect(dump(u, userTables(u))).toEqual(everything);
      runMigrations(upgraded.db, MIGRATIONS);

      const db = upgraded.db;
      expect(validateSessionToken(db, ownerSession)?.actor).toEqual({ kind: "owner" });
      const { addToQueue, loadQueueScreen } = await import("@/lib/print-queue/service");
      addToQueue(db, { key: "desk hook", times: 2 }, null, now);
      expect(loadQueueScreen(db).open.map((i) => [i.name, i.left])).toEqual([["Desk Hook", 2]]);
      u.prepare(
        "insert into printer_sync_print_jobs (serial, task_id, subtask_name, status, result, started_at, ended_at, last_percent, snapshot, timeline, created_at, updated_at) values (?, '920002', 'Desk Hook', 'booked', 'FINISH', ?, ?, 100, '[]', '[]', ?, ?)",
      ).run(SEED_P2S_SERIAL, now + 1000, now + 60_000, now, now);
      expect(loadQueueScreen(db).open.map((i) => [i.name, i.left, i.counted.length])).toEqual([["Desk Hook", 1, 1]]);
      expect(exportBackup(db).tables.print_queue_items).toHaveLength(1);
    } finally {
      upgraded.sqlite.close();
    }
  });
});
