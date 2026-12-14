// Phase 1 gate: backup -> wipe -> restore gives identical data.
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  appSettings,
  barcodes,
  brands,
  products,
  purchases,
  reorderRules,
  spools,
  usageEvents,
} from "@/db/schema/inventory";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import {
  BACKUP_FORMAT,
  BACKUP_TABLES,
  BACKUP_VERSION,
  backupCounts,
  backupTableMeta,
  exportBackup,
  parseBackup,
  restoreBackup,
  snapshotDatabaseFile,
  SNAPSHOT_KEEP,
  wipeInventory,
  type Backup,
} from "../backup";
import { InventoryError } from "../errors";
import { addAmsUnit, createLocation, createPrinter } from "../locations";
import { createProduct, setStaple } from "../products";
import { createStapleGroup } from "../staple-groups";
import { attachSpools, createPurchase } from "../purchases";
import { updateSettings, rememberStickyDefaults } from "../settings";
import { changeSpoolStatus, createSpools, markDried, moveSpool, recordWeighIn, setRemainingManually } from "../spools";
import { createAccessories, installAccessory, setPrinterStartHours, setStockRule } from "@/lib/accessories/service";
import { createTask, markTaskDone } from "@/lib/maintenance/service";
import * as alertsModule from "@/lib/alerts/evaluate";
import { addManualItem, removeShoppingItem } from "@/lib/shopping/service";

let t: TestDb;
beforeEach(() => {
  t = openTestDb({ file: true });
});
afterEach(() => t.close());

/** Every inventory table, every column, with SQLite storage classes made visible via quote(). */
function rawDump(sqlite: Database.Database): Record<string, unknown[]> {
  const out: Record<string, unknown[]> = {};
  for (const table of BACKUP_TABLES) {
    const cols = (sqlite.pragma(`table_info(${table})`) as { name: string }[]).map((c) => c.name);
    const quoted = cols.map((c) => `quote("${c}") as "${c}"`).join(", ");
    out[table] = sqlite.prepare(`select ${quoted} from "${table}" order by 1`).all();
    out[`${table}:plain`] = sqlite.prepare(`select * from "${table}" order by 1`).all();
  }
  return out;
}

function authTables(sqlite: Database.Database): string[] {
  return (
    sqlite
      .prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '__drizzle%'")
      .all() as { name: string }[]
  )
    .map((r) => r.name)
    .filter((n) => !(BACKUP_TABLES as readonly string[]).includes(n))
    .sort();
}

function authDump(sqlite: Database.Database): Record<string, unknown[]> {
  return Object.fromEntries(authTables(sqlite).map((n) => [n, sqlite.prepare(`select * from "${n}" order by 1`).all()]));
}

function withoutExportedAt(b: Backup) {
  const { exportedAt: _ignored, ...rest } = b;
  void _ignored;
  return rest;
}

/** A dataset touching every table, column type and awkward value we can think of. */
function buildRichDataset(db: TestDb["db"], sqlite: Database.Database) {
  const t0 = new Date("2026-03-01T09:30:15.123Z");
  const bambu = db
    .insert(brands)
    .values({
      name: "Bambu Lab",
      website: "https://bambulab.com",
      defaultEmptySpoolWeightG: 249.5,
      barcodePrefixes: ["6975337", "6975338"],
      dataSource: "bambu_seed",
      sourceRef: "bambu",
      sourceUrl: "https://us.store.bambulab.com",
      notes: "",
    })
    .returning()
    .get();
  const poly = db.insert(brands).values({ name: "Polymaker", defaultEmptySpoolWeightG: 140 }).returning().get();
  const weird = db
    .insert(brands)
    .values({ name: "Ünïcode “Filament” Co. 🧵", notes: 'Line 1\nLine 2, with "quotes" and \'apostrophes\'\r\nand a tab\t.' })
    .returning()
    .get();

  const jade = db
    .insert(products)
    .values({
      brandId: bambu.id,
      line: "PLA Basic",
      material: "PLA",
      modifiers: [],
      colorName: "Jade White",
      colorHexes: ["#FFFFFF"],
      storeHex: "#FFFFFF",
      amsHex: "#FFFFFFFF",
      bambuColorCode: "10100",
      bambuFilamentId: "GFA00",
      netWeightG: 1000,
      emptySpoolWeightG: 250.05,
      density: 1.26,
      nozzleTempMinC: 190,
      nozzleTempMaxC: 230,
      bedTempMinC: 35,
      bedTempMaxC: 45,
      storeUrl: "https://us.store.bambulab.com/products/pla-basic-filament?id=1",
      defaultPriceCents: 1999,
      dataSource: "bambu_seed",
      sourceRef: "pla-basic-10100",
      locallyEditedAt: t0,
    })
    .returning()
    .get();
  const gradient = db
    .insert(products)
    .values({
      brandId: bambu.id,
      line: "PLA Silk Multi-Color",
      material: "PLA",
      modifiers: ["silk", "multi-color"],
      colorName: "Dawn Radiance",
      colorHexes: ["#F4A9A8", "#B3D9F2", "#FDE68A"],
      storeHex: "#F4A9A8",
      bambuColorCode: "01234",
      format: "refill",
      netWeightG: 1000,
      diameterMm: 1.75,
    })
    .returning()
    .get();
  const teal = createProduct(db, { brandId: poly.id, material: "PLA", modifiers: ["matte"], colorName: "Teal", netWeightG: 1000 });
  const odd = db
    .insert(products)
    .values({ brandId: weird.id, material: "PETG", colorName: "=SUM(A1:A9)", netWeightG: 333.3, format: "bulk", diameterMm: 2.85, notes: "" })
    .returning()
    .get();

  db.insert(barcodes)
    .values([
      { code: "6975337031234", symbology: "ean13", productId: jade.id, source: "seeded-unverified" },
      { code: "697533703123", symbology: "upca", productId: jade.id, source: "seeded", verifiedAt: t0, lastSeenAt: t0 },
      { code: "PM-TEAL-1KG", symbology: "code128", productId: teal.id, source: "learned" },
      { code: "https://example.com/spool?id=1&x=2", symbology: "qr", productId: teal.id, source: "manual" },
      { code: "(01)00012345678905", symbology: "datamatrix", productId: odd.id, source: "manual" },
      { code: "weird code ✓", symbology: "other", productId: odd.id, source: "learned" },
    ])
    .run();

  const order = createPurchase(db, {
    vendor: "Bambu Lab store",
    orderNumber: "US-0001",
    orderedAt: new Date("2026-11-20T15:00:00Z"),
    receivedAt: new Date("2026-11-27T18:00:00Z"),
    subtotalCents: 5997,
    shippingCents: 499,
    taxCents: 412,
    discountCents: 600,
    totalCents: 6308,
    currency: "USD",
    notes: "Black Friday 🎉",
  });
  const receipt = db.insert(purchases).values({ vendor: "Micro Center", currency: "CAD", notes: "" }).returning().get();

  const printer = createPrinter(db, { name: "P1S", model: "P1S", serial: "01P00A123456789", notes: "Garage" });
  const a1 = createPrinter(db, { name: "A1 mini", model: "A1 mini" });
  const ams = addAmsUnit(db, { printerId: printer.id, kind: "ams" });
  addAmsUnit(db, { printerId: printer.id, kind: "external" });
  addAmsUnit(db, { printerId: a1.id, kind: "ams_lite", name: "Lite" });
  const garage = createLocation(db, { name: "Garage", type: "shelf", sortOrder: 2 });
  const rack = createLocation(db, { name: "Rack › Top", type: "shelf", parentId: garage.id });
  const box = createLocation(db, { name: "Dry box 2", type: "dry_box", parentId: rack.id, notes: "Silica swapped" });

  // Spools in every status.
  const [sealed] = createSpools(db, { productId: jade.id, purchaseId: order.id, pricePaidCents: 1999, receivedAt: t0, locationId: box.id, batchNumber: "B-2026-11" });
  const [ordered] = createSpools(db, { productId: gradient.id, status: "ordered", pricePaidCents: 2499 });
  const [open] = createSpools(db, { productId: teal.id, status: "open", fill: "half", notes: "Ünïcode notes 🧵\nsecond line" });
  const [loaded] = createSpools(db, { productId: jade.id, status: "sealed", purchaseId: order.id, pricePaidCents: 1999 });
  moveSpool(db, loaded.id, ams.slots[2].id);
  recordWeighIn(db, { spoolId: loaded.id, grossG: 1000.1, note: "float noise: 1000.1 - 250.05" });
  const [empty] = createSpools(db, { productId: odd.id, status: "open", remainingG: 12.3, purchaseId: receipt.id, pricePaidCents: 0 });
  changeSpoolStatus(db, empty.id, "empty");
  const [archived] = createSpools(db, { productId: teal.id, status: "open" });
  setRemainingManually(db, { spoolId: archived.id, remainingG: 5.55, note: "" });
  changeSpoolStatus(db, archived.id, "empty");
  changeSpoolStatus(db, archived.id, "archived");
  markDried(db, open.id, new Date("2026-12-01T00:00:00Z"));
  attachSpools(db, receipt.id, [open.id]);
  // An AMS sync event (Phase 5 will write these; the table already holds them).
  db.insert(usageEvents)
    .values({ spoolId: loaded.id, kind: "ams_sync", amsPercent: 73, remainingG: 730.25, gramsDelta: null, occurredAt: t0, note: null })
    .run();

  setStaple(db, jade.id, true, { minSealed: 2 });
  db.insert(reorderRules).values({ productId: teal.id, staple: false, minSealed: 0, notes: "Maybe later" }).run();
  // Any-brand staple (0011): any PLA Teal, whichever brand, with a grams limit and a note.
  const group = createStapleGroup(db, { productId: teal.id }, { minSealed: 0, minGrams: 1234.5 });
  sqlite.prepare("update staple_groups set notes = ? where id = ?").run("Any teal ✓", group.id);
  updateSettings(db, { currency: "USD", default_vendor: "Bambu Lab store", label_template: "avery-5160" });
  rememberStickyDefaults(db, { vendor: "Bambu Lab store", locationId: box.id });
  db.insert(appSettings).values({ key: "future_setting", value: { nested: { list: [1, 2.5, "x", null, true] } } }).run();
  sqlite.prepare("insert into app_settings (key, value) values ('null_setting', 'null')").run();

  // Accessories and maintenance (0006): an installed hotend with history, a plate in a box, a reorder
  // rule, the printer's starting hours, a job and a log entry by a member.
  const [hotend, spare] = createAccessories(db, { kind: "hotend", nozzleDiameterMm: 0.4, nozzleMaterial: "hardened_steel", quantity: 2, fitsModels: ["P1S"], startHours: 12.5 }, 2).created;
  createAccessories(db, { kind: "build_plate", plateType: "textured_pei", label: "Plate ✓", locationId: box.id, notes: "Wash with soap" }, null);
  installAccessory(db, { accessoryId: spare.id, printerId: printer.id }, null, t0.getTime());
  installAccessory(db, { accessoryId: hotend.id, printerId: printer.id, previousLocationId: box.id }, 2, t0.getTime() + 1000);
  setStockRule(db, { kind: "hotend", nozzleDiameterMm: 0.4, nozzleMaterial: "hardened_steel", minInStock: 2 });
  setPrinterStartHours(db, { printerId: printer.id, startHours: 321.5 });
  const job = createTask(db, { printerId: printer.id, title: "Clean the wiper", intervalHours: 100, hoursSinceDone: 7 }, null, t0.getTime());
  markTaskDone(db, { taskId: job.id, note: "Done 🧽" }, 2, t0.getTime() + 2000);

  // Shopping list (0007): an automatic staple item (the evaluator writes these), a manual one by a
  // member with a link and a note, and a done one.
  const { evaluateAlerts } = alertsModule;
  evaluateAlerts(db, t0.getTime());
  addManualItem(db, { title: "Glue stick ✓", quantity: 3, storeUrl: "https://example.com/glue?x=1", note: "the purple one" }, 2, t0.getTime());
  const doneItem = addManualItem(db, { productId: teal.id }, null, t0.getTime());
  removeShoppingItem(db, doneItem.id, t0.getTime() + 5);

  // Pictures (0008): an official picture of a product, a member's own photo of a hotend, a pasted
  // link on another product, and a catalog plate's queued official picture. Rows only: the files
  // are not in the JSON backup. The hotend also carries a catalog ref.
  sqlite.prepare("update accessories set catalog_ref = 'bambu-lab:hotend-p1-series:hotend-0-4-mm-hardened-steel' where id = ?").run(hotend.id);
  const pic = sqlite.prepare(
    "insert into item_pictures (product_id, accessory_id, catalog_ref, source, own_kind, page_url, image_url, status, file_key, width, height, attempts, next_attempt_at, last_error, fetched_at, created_by_member_id, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const t = t0.getTime();
  pic.run(jade.id, null, null, "official", null, "https://us.store.bambulab.com/products/pla-basic-filament?id=1", "https://store.bblcdn.com/jade.png", "ready", "0123456789abcdef0123456789abcdef", 1200, 900, 0, null, null, t, null, t, t);
  pic.run(null, hotend.id, null, "own", "upload", null, null, "ready", "fedcba9876543210fedcba9876543210", 256, 192, 0, null, null, t, 2, t, t + 1);
  pic.run(teal.id, null, null, "own", "link", "https://example.com/teal?c=%E2%9C%93", "https://cdn.example.com/teal.webp", "ready", "00112233445566778899aabbccddeeff", 640, 640, 0, null, null, t, null, t, t);
  pic.run(null, null, "biqu:panda-build-plate:x", "official", null, "https://biqu.equipment/products/panda?variant=1", null, "pending", null, null, null, 2, t + 60_000, "biqu.equipment answered HTTP 503.", null, null, t, t);

  // Print queue (0021): a model planned twice by a member, with a note and automatic counting off.
  sqlite
    .prepare("insert into print_queue_items (model_key, name, count, printed_by_hand, auto_count, note, position, created_by_member_id, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run("龙猫 摆件", "龙猫 摆件", 2, 1, 0, "For the shelf ✓", 1, 2, t, t + 1);

  // Auth rows that restore must never touch.
  sqlite
    .prepare("insert into owner (id, password_hash, webauthn_user_id, created_at, updated_at) values (1, 'argon-hash', 'webauthn-user', 1, 2)")
    .run();
  sqlite.prepare("insert into login_attempts (ip, kind, at, success) values ('203.0.113.9', 'password', 5, 0)").run();

  return { jade, teal, sealed, ordered, open, loaded, empty, archived };
}

describe("backup format", () => {
  it("exports every inventory table, every column, raw values, ordered by primary key", () => {
    buildRichDataset(t.db, t.sqlite);
    const b = exportBackup(t.db, new Date("2026-12-11T12:00:00Z"));
    expect(b).toMatchObject({ format: BACKUP_FORMAT, version: BACKUP_VERSION, app: "SPOOLROOM", exportedAt: "2026-12-11T12:00:00.000Z" });
    expect(b.migration).toMatch(/^\d{4}_[a-z_]+$/); // latest migration tag
    expect(Object.keys(b.tables)).toEqual([...BACKUP_TABLES]);
    // No auth data in the file.
    const text = JSON.stringify(b);
    expect(text).not.toContain("argon-hash");
    expect(text).not.toContain("203.0.113.9");
    // Columns match the live schema exactly.
    const meta = backupTableMeta();
    for (const table of BACKUP_TABLES) {
      const live = (t.sqlite.pragma(`table_info(${table})`) as { name: string }[]).map((c) => c.name).sort();
      expect(meta[table].columns.map((c) => c.name).sort()).toEqual(live);
      for (const row of b.tables[table]) expect(Object.keys(row).sort()).toEqual(live);
    }
    // Raw values: timestamps as integers, JSON parsed, REAL kept.
    const spool = b.tables.spools[0];
    expect(typeof spool.created_at).toBe("number");
    expect(b.tables.products.find((p) => p.color_name === "Dawn Radiance")!.color_hexes).toEqual(["#F4A9A8", "#B3D9F2", "#FDE68A"]);
    expect(b.tables.reorder_rules.map((r) => r.staple)).toEqual([1, 0]);
    expect(b.tables.app_settings.map((r) => r.key)).toEqual([...b.tables.app_settings.map((r) => r.key)].sort());
    const ids = b.tables.usage_events.map((r) => r.id as number);
    expect(ids).toEqual([...ids].sort((x, y) => x - y));
  });
});

describe("backups from before accessories (0006)", () => {
  it("restore with the accessory and maintenance tables empty", () => {
    buildRichDataset(t.db, t.sqlite);
    const old = JSON.parse(JSON.stringify(exportBackup(t.db))) as { tables: Record<string, unknown> };
    for (const table of ["accessories", "accessory_installs", "accessory_stock_rules", "printer_maintenance", "maintenance_tasks", "maintenance_log", "shopping_items", "item_pictures"]) delete old.tables[table];
    const counts = restoreBackup(t.db, parseBackup(old));
    expect(counts.accessories).toBe(0);
    expect(counts.maintenance_log).toBe(0);
    expect(counts.spools).toBeGreaterThan(0);
    expect((t.sqlite.prepare("select count(*) as n from accessories").get() as { n: number }).n).toBe(0);
  });
});

describe("backups from before pictures (0008)", () => {
  it("restore with no picture rows; a current backup carries picture rows but never the catalog or image files", () => {
    buildRichDataset(t.db, t.sqlite);
    const backup = exportBackup(t.db);
    expect(backup.tables.item_pictures).toHaveLength(4);
    expect(backup.tables.accessories.some((a) => a.catalog_ref !== null)).toBe(true);
    expect(JSON.stringify(backup)).not.toContain("accessory_catalog_items");
    const old = JSON.parse(JSON.stringify(backup)) as { tables: Record<string, Record<string, unknown>[]> };
    delete old.tables.item_pictures;
    for (const a of old.tables.accessories!) delete a.catalog_ref;
    const counts = restoreBackup(t.db, parseBackup(old));
    expect(counts.item_pictures).toBe(0);
    expect(counts.accessories).toBeGreaterThan(0);
    expect((t.sqlite.prepare("select count(*) as n from accessories where catalog_ref is not null").get() as { n: number }).n).toBe(0);
  });

  it("refuses a picture row with a non-web address", () => {
    buildRichDataset(t.db, t.sqlite);
    const bad = JSON.parse(JSON.stringify(exportBackup(t.db))) as { tables: Record<string, Record<string, unknown>[]> };
    bad.tables.item_pictures![0]!.image_url = "javascript:alert(1)";
    expect(() => parseBackup(bad)).toThrow(/item_pictures row with a image_url/);
  });
});

describe("backups from before the shopping list (0007)", () => {
  it("restore with the shopping list empty, and leave alerts, push devices and the Discord webhook alone", () => {
    buildRichDataset(t.db, t.sqlite);
    const backup = exportBackup(t.db);
    expect(backup.tables.shopping_items.length).toBeGreaterThanOrEqual(3);
    const text = JSON.stringify(backup);
    expect(text).not.toContain("push_subscriptions");
    expect(text).not.toContain("discord");
    const old = JSON.parse(JSON.stringify(backup)) as { tables: Record<string, unknown> };
    delete old.tables.shopping_items;
    t.sqlite.prepare("update alert_config set discord_url = 'https://discord.com/api/webhooks/123456/abcdefghijklmnopqrstuvwxyz' where id = 1").run();
    t.sqlite.prepare("insert into push_subscriptions (endpoint, p256dh, auth) values ('https://fcm.googleapis.com/fcm/send/x', 'k', 'a')").run();
    const counts = restoreBackup(t.db, parseBackup(old));
    expect(counts.shopping_items).toBe(0);
    expect(counts.spools).toBeGreaterThan(0);
    expect((t.sqlite.prepare("select count(*) as n from shopping_items").get() as { n: number }).n).toBe(0);
    expect((t.sqlite.prepare("select count(*) as n from push_subscriptions").get() as { n: number }).n).toBe(1);
    expect((t.sqlite.prepare("select discord_url from alert_config").get() as { discord_url: string }).discord_url).toMatch(/webhooks/);
  });
});

describe("backup -> wipe -> restore (Phase 1 gate)", () => {
  it("gives identical data, byte for byte, and leaves auth tables untouched", () => {
    buildRichDataset(t.db, t.sqlite);
    const beforeRaw = rawDump(t.sqlite);
    const beforeAuth = authDump(t.sqlite);
    const backup = exportBackup(t.db);
    const counts = backupCounts(backup);
    expect(Object.values(counts).every((n) => n > 0)).toBe(true);

    wipeInventory(t.db);
    for (const table of BACKUP_TABLES) {
      expect((t.sqlite.prepare(`select count(*) as n from "${table}"`).get() as { n: number }).n).toBe(0);
    }
    expect(authDump(t.sqlite)).toEqual(beforeAuth);

    // Through JSON text, exactly like a downloaded file.
    const restoredCounts = restoreBackup(t.db, parseBackup(JSON.parse(JSON.stringify(backup))));
    expect(restoredCounts).toEqual(counts);

    expect(withoutExportedAt(exportBackup(t.db))).toEqual(withoutExportedAt(backup));
    expect(rawDump(t.sqlite)).toEqual(beforeRaw);
    expect(authDump(t.sqlite)).toEqual(beforeAuth);
    expect(t.sqlite.pragma("foreign_key_check")).toEqual([]);
    expect(t.sqlite.pragma("integrity_check", { simple: true })).toBe("ok");
  });

  it("restores over existing data (no wipe first) and is idempotent", () => {
    buildRichDataset(t.db, t.sqlite);
    const beforeRaw = rawDump(t.sqlite);
    const backup = parseBackup(JSON.parse(JSON.stringify(exportBackup(t.db))));
    // Change things after the backup.
    createSpools(t.db, { productId: 1, quantity: 3 });
    t.sqlite.prepare("update brands set name = 'Renamed' where id = 2").run();
    restoreBackup(t.db, backup);
    expect(rawDump(t.sqlite)).toEqual(beforeRaw);
    restoreBackup(t.db, backup);
    expect(rawDump(t.sqlite)).toEqual(beforeRaw);
  });

  it("a new spool after restore gets the next code", () => {
    buildRichDataset(t.db, t.sqlite);
    const backup = exportBackup(t.db);
    const maxSeq = Math.max(...backup.tables.spools.map((s) => s.seq as number));
    wipeInventory(t.db);
    restoreBackup(t.db, parseBackup(JSON.parse(JSON.stringify(backup))));
    const [next] = createSpools(t.db, { productId: 1 });
    expect(next.seq).toBe(maxSeq + 1);
    const maxId = Math.max(...backup.tables.spools.map((s) => s.id as number));
    expect(next.id).toBe(maxId + 1);
  });

  it("restores an empty backup (wipes inventory)", () => {
    const emptyBackup = exportBackup(t.db);
    buildRichDataset(t.db, t.sqlite);
    restoreBackup(t.db, parseBackup(JSON.parse(JSON.stringify(emptyBackup))));
    expect(t.db.select().from(spools).all()).toHaveLength(0);
    expect(t.db.select().from(brands).all()).toHaveLength(0);
  });
});

describe("corrupt backups roll back and leave data intact", () => {
  function expectRejected(mutate: (b: Backup) => void, pattern?: RegExp) {
    buildRichDataset(t.db, t.sqlite);
    const beforeRaw = rawDump(t.sqlite);
    const backup = JSON.parse(JSON.stringify(exportBackup(t.db))) as Backup;
    mutate(backup);
    let error: unknown;
    try {
      restoreBackup(t.db, parseBackup(backup));
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(InventoryError);
    if (pattern) expect((error as Error).message).toMatch(pattern);
    expect(rawDump(t.sqlite)).toEqual(beforeRaw);
  }

  it("a spool pointing at a missing product (bad foreign key)", () => {
    expectRejected((b) => {
      b.tables.spools[0].product_id = 9999;
    }, /broken link/);
  });
  it("a location parent that doesn't exist", () => {
    expectRejected((b) => {
      b.tables.locations[b.tables.locations.length - 1].parent_id = 4242;
    }, /broken link/);
  });
  it("a wrong format version", () => {
    expectRejected((b) => {
      (b as { version: number }).version = 2;
    }, /version 2/);
  });
  it("not a SPOOLROOM backup at all", () => {
    expectRejected((b) => {
      (b as { format: string }).format = "other-app";
    }, /isn't a SPOOLROOM backup/);
  });
  it("a value of the wrong type", () => {
    expectRejected((b) => {
      b.tables.spools[0].remaining_g = "lots";
    }, /damaged/);
  });
  it("a store link or website that isn't http(s) (e.g. javascript:)", () => {
    expectRejected((b) => {
      b.tables.products[0].store_url = "javascript:alert(1)";
    }, /store_url/);
  });
  it("a brand website that isn't http(s)", () => {
    expectRejected((b) => {
      b.tables.brands[0].website = "data:text/html,x";
    }, /website/);
  });
  it("a fractional integer", () => {
    expectRejected((b) => {
      b.tables.spools[0].seq = 1.5;
    }, /damaged/);
  });
  it("an unknown column", () => {
    expectRejected((b) => {
      b.tables.brands[0].surprise = 1;
    }, /damaged/);
  });
  it("a missing table", () => {
    expectRejected((b) => {
      delete (b.tables as Partial<Backup["tables"]>).usage_events;
    }, /damaged/);
  });
  it("a value a CHECK constraint refuses (status not in the enum)", () => {
    expectRejected((b) => {
      b.tables.spools[0].status = "melted";
    }, /rejected/);
  });
  it("a code that doesn't match its seq", () => {
    expectRejected((b) => {
      b.tables.spools[0].code = "S-9999";
    }, /rejected/);
  });
  it("duplicate primary keys", () => {
    expectRejected((b) => {
      b.tables.brands.push({ ...b.tables.brands[0] });
    }, /two brands rows/);
  });
  it("a missing required column", () => {
    expectRejected((b) => {
      delete b.tables.products[0].material;
    }, /damaged/);
  });

  it("rejects non-objects outright", () => {
    for (const bad of [null, 42, "backup", []]) expect(() => parseBackup(bad)).toThrow(InventoryError);
  });

  it("accepts a backup missing a defaulted column (older schema) and fills the default", () => {
    buildRichDataset(t.db, t.sqlite);
    const backup = JSON.parse(JSON.stringify(exportBackup(t.db))) as Backup;
    delete backup.tables.locations[0].sort_order;
    restoreBackup(t.db, parseBackup(backup));
    expect((t.sqlite.prepare("select sort_order from locations order by id limit 1").get() as { sort_order: number }).sort_order).toBe(0);
  });
});

describe("snapshotDatabaseFile", () => {
  it("writes a consistent copy with VACUUM INTO and prunes old snapshots", () => {
    buildRichDataset(t.db, t.sqlite);
    const dir = path.join(t.dir!, "backups");
    const file = snapshotDatabaseFile(t.db, dir, new Date("2026-12-11T12:00:00.000Z"));
    expect(path.basename(file)).toBe("pre-restore-2026-12-11T12-00-00-000Z.db");
    const copy = new Database(file, { readonly: true });
    try {
      expect((copy.prepare("select count(*) as n from spools").get() as { n: number }).n).toBe(6);
      expect((copy.prepare("select count(*) as n from owner").get() as { n: number }).n).toBe(1);
    } finally {
      copy.close();
    }
    // Same timestamp twice gets a suffix rather than failing.
    expect(path.basename(snapshotDatabaseFile(t.db, dir, new Date("2026-12-11T12:00:00.000Z")))).toBe(
      "pre-restore-2026-12-11T12-00-00-000Z-1.db",
    );
    for (let i = 0; i < SNAPSHOT_KEEP + 3; i++) snapshotDatabaseFile(t.db, dir, new Date(Date.UTC(2027, 0, 1, 0, 0, i)));
    const left = fs.readdirSync(dir).filter((f) => f.startsWith("pre-restore-"));
    expect(left).toHaveLength(SNAPSHOT_KEEP);
    expect(left.sort().at(-1)).toContain("2027-01-01T00-00-12");
  });
});
