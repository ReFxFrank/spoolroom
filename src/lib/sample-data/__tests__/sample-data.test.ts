import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createOwner } from "@/lib/auth/owner";
import { deliverPendingAlerts } from "@/lib/alerts/deliver";
import { saveDiscordWebhook, savePushSubscription } from "@/lib/alerts/service";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { alerts } from "@/db/schema/alerts";
import { brands, spools, usageEvents } from "@/db/schema/inventory";
import { shoppingItems } from "@/db/schema/shopping";
import { evaluateAlerts } from "@/lib/alerts/evaluate";
import { createBrand } from "@/lib/inventory/brands";
import { createProduct } from "@/lib/inventory/products";
import { createSpools, recordWeighIn } from "@/lib/inventory/spools";
import { createPurchase } from "@/lib/inventory/purchases";
import { createLocation } from "@/lib/inventory/locations";
import { addManualItem } from "@/lib/shopping/service";
import { buildStats } from "@/lib/stats/service";
import { dueSummary } from "@/lib/maintenance/service";
import { listRunningSessions, listDryingHistory } from "@/lib/drying/service";
import { canLoadSampleData, getSampleManifest, isInventoryEmpty, loadSampleData, removeSampleData, sampleDataStatus } from "../service";
import { SAMPLE_PRODUCTS, SAMPLE_SPOOLS } from "../data";

let t: TestDb;
const NOW = Date.UTC(2026, 11, 13, 15, 0, 0);

beforeEach(() => {
  t = openTestDb();
});
afterEach(() => t.close());

/** Row counts of every data table (migrations and catalog caches excluded), to compare before and after. */
function tableCounts(): Record<string, number> {
  const names = t.sqlite
    .prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '\\_\\_%' escape '\\' and name not like 'catalog_%' and name not like 'drizzle%' order by name")
    .all() as { name: string }[];
  return Object.fromEntries(names.map(({ name }) => [name, (t.sqlite.prepare(`select count(*) as n from "${name}"`).get() as { n: number }).n]));
}

describe("loadSampleData", () => {
  it("loads a believable household into an empty database", () => {
    expect(isInventoryEmpty(t.db)).toBe(true);
    expect(canLoadSampleData(t.db)).toBe(true);
    const res = loadSampleData(t.db, NOW);
    expect(res.status).toBe("loaded");
    const c = tableCounts();
    expect(c.spools).toBe(SAMPLE_SPOOLS.length);
    expect(c.spools).toBeGreaterThanOrEqual(25);
    expect(c.spools).toBeLessThanOrEqual(40);
    expect(c.brands).toBeGreaterThanOrEqual(4); // four fictional brands
    expect(c.products).toBe(SAMPLE_PRODUCTS.length);
    expect(c.purchases).toBe(8);
    expect(c.printers).toBe(2);
    expect(c.ams_units).toBe(2);
    expect(c.reorder_rules).toBeGreaterThanOrEqual(3);
    expect(c.accessories).toBeGreaterThanOrEqual(4);
    expect(c.maintenance_tasks).toBe(3);
    expect(c.drying_sessions).toBe(2);
    // Manual printers only: nothing from printer sync, no invented barcodes.
    for (const name of Object.keys(c).filter((n) => n.startsWith("printer_sync_"))) expect(c[name], name).toBe(0);
    expect(c.barcodes).toBe(0);
    // Every spool in a slot is loaded; statuses cover the lifecycle.
    const statuses = new Set(t.db.select({ s: spools.status }).from(spools).all().map((r) => r.s));
    expect([...statuses].sort()).toEqual(["archived", "empty", "loaded", "open", "ordered", "sealed"]);
    expect(sampleDataStatus(t.db)).toEqual({ loaded: true, loadedAt: NOW });
    expect(canLoadSampleData(t.db)).toBe(false);
  });

  it("is relative to now: usage reaches back about six months and never into the future", () => {
    loadSampleData(t.db, NOW);
    const at = t.db.select({ min: sql<number>`min(${usageEvents.occurredAt})`, max: sql<number>`max(${usageEvents.occurredAt})` }).from(usageEvents).get()!;
    expect(NOW - Number(at.min)).toBeGreaterThan(150 * 86_400_000);
    expect(Number(at.max)).toBeLessThanOrEqual(NOW);
    const stats = buildStats(t.db, "6m", new Date(NOW));
    expect(stats.empty).toBe(false);
    expect(stats.spend.flatMap((s) => s.months).filter((m) => m.cents > 0).length).toBeGreaterThanOrEqual(5);
    expect(stats.materials.materials.length).toBeGreaterThanOrEqual(3);
    expect(stats.brands.length).toBeGreaterThanOrEqual(3);
    expect(stats.colors.colors.length).toBeGreaterThan(3);
  });

  it("gives Shopping, Maintenance and Drying something to show", () => {
    loadSampleData(t.db, NOW);
    evaluateAlerts(t.db, NOW);
    const open = t.db.select().from(shoppingItems).all().filter((i) => i.doneAt === null);
    expect(open.some((i) => i.source === "staple")).toBe(true);
    expect(open.some((i) => i.source === "accessory")).toBe(true);
    expect(open.some((i) => i.source === "manual")).toBe(true);
    const due = dueSummary(t.db, NOW);
    expect(due.overdue).toBeGreaterThanOrEqual(1);
    expect(due.dueSoon).toBeGreaterThanOrEqual(1);
    expect(listRunningSessions(t.db)).toHaveLength(1);
    expect(listDryingHistory(t.db)).toHaveLength(1);
  });

  it("is idempotent: a second load changes nothing", () => {
    loadSampleData(t.db, NOW);
    const before = tableCounts();
    expect(loadSampleData(t.db, NOW + 1000)).toEqual({ status: "already_loaded" });
    expect(tableCounts()).toEqual(before);
    expect(getSampleManifest(t.db)?.loadedAt).toBe(NOW);
  });

  it("refuses a database that already has the person's own data, and changes nothing", () => {
    createBrand(t.db, { name: "My Brand" });
    expect(canLoadSampleData(t.db)).toBe(false);
    const before = tableCounts();
    expect(() => loadSampleData(t.db, NOW)).toThrowError(/empty/i);
    expect(tableCounts()).toEqual(before);
    expect(sampleDataStatus(t.db).loaded).toBe(false);
  });

  it("rolls back completely when something fails halfway", () => {
    // A leftover location with the sample rack's name does not matter, but a spool code clash would;
    // simulate a failure with a brand name that collides after the empty check passes.
    t.sqlite.exec("create trigger boom before insert on purchases begin select raise(abort, 'boom'); end");
    expect(() => loadSampleData(t.db, NOW)).toThrow();
    t.sqlite.exec("drop trigger boom");
    expect(isInventoryEmpty(t.db)).toBe(true);
    expect(sampleDataStatus(t.db).loaded).toBe(false);
  });
});

describe("alerts about sample data", () => {
  it("are listed in the app but never pushed or sent to Discord, even when both channels are set up", async () => {
    createOwner(t.db, { passwordHash: "$argon2id$x" });
    saveDiscordWebhook(t.db, "https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz_ABCDEFG-123");
    savePushSubscription(
      t.db,
      { endpoint: "https://fcm.googleapis.com/fcm/send/device-owner-1", keys: { p256dh: `B${"A".repeat(86)}`, auth: "tBHItJI5svbpez7KI4CCXg" } },
      null,
      "Mozilla/5.0",
    );
    evaluateAlerts(t.db, NOW - 1000, { env: { SPOOLROOM_PRINTER_SYNC: "0" } }); // the quiet first run
    loadSampleData(t.db, NOW);
    const result = evaluateAlerts(t.db, NOW, { env: { SPOOLROOM_PRINTER_SYNC: "0" } });
    expect(result.opened.length).toBeGreaterThanOrEqual(2);
    for (const a of result.opened) expect(a).toMatchObject({ pushStatus: "skipped", pushDetail: "Sample data", discordStatus: "skipped" });

    const sender = vi.fn(async () => {});
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 204 }));
    const env = { SPOOLROOM_VAPID_PUBLIC_KEY: `B${"A".repeat(86)}`, SPOOLROOM_VAPID_PRIVATE_KEY: "C".repeat(43), SPOOLROOM_VAPID_SUBJECT: "mailto:a@example.com", APP_URL: "https://spoolroom.example.test" };
    expect(await deliverPendingAlerts(t.db, { env, pushSender: sender, fetch: fetchImpl })).toBe(0);
    expect(sender).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
    // Still visible in the app.
    expect(t.db.select().from(alerts).all().length).toBeGreaterThan(0);
  });
});

describe("removeSampleData", () => {
  it("returns an untouched database to exactly how it was", () => {
    const empty = tableCounts();
    loadSampleData(t.db, NOW);
    evaluateAlerts(t.db, NOW);
    expect(removeSampleData(t.db).status).toBe("removed");
    expect(tableCounts()).toEqual({ ...empty, alert_config: tableCounts().alert_config });
    expect(sampleDataStatus(t.db).loaded).toBe(false);
    expect(canLoadSampleData(t.db)).toBe(true);
    expect(t.db.select().from(alerts).all()).toEqual([]);
  });

  it("does nothing when there is no sample data", () => {
    expect(removeSampleData(t.db)).toEqual({ status: "nothing_to_remove" });
  });

  it("can be loaded again after removal, and the spool codes start over", () => {
    loadSampleData(t.db, NOW);
    removeSampleData(t.db);
    expect(loadSampleData(t.db, NOW).status).toBe("loaded");
    expect(t.db.select({ code: spools.code }).from(spools).orderBy(spools.seq).get()?.code).toBe("S-0001");
  });

  it("leaves everything the person added afterwards intact", () => {
    loadSampleData(t.db, NOW);
    evaluateAlerts(t.db, NOW);
    // Their own brand, product, order, place, spools, a weigh-in and a shopping item.
    const brand = createBrand(t.db, { name: "My Own Brand", defaultEmptySpoolWeightG: 200 });
    const product = createProduct(t.db, { brandId: brand.id, material: "PLA", colorName: "Mine", storeHex: "#112233", netWeightG: 1000 });
    const place = createLocation(t.db, { name: "My cupboard", type: "shelf" });
    const purchase = createPurchase(t.db, { vendor: "My shop", orderedAt: new Date(NOW) });
    const made = createSpools(t.db, { productId: product.id, quantity: 2, status: "open", pricePaidCents: 1500, purchaseId: purchase.id, locationId: place.id, remainingG: 800 });
    recordWeighIn(t.db, { spoolId: made[0]!.id, grossG: 900 });
    const item = addManualItem(t.db, { title: "My own thing", quantity: 2 }, null, NOW);
    const before = {
      brand: t.db.select().from(brands).all().filter((b) => b.name === "My Own Brand"),
      spools: t.db.select().from(spools).all().filter((s) => s.productId === product.id),
      events: t.db.select().from(usageEvents).all().filter((e) => made.some((m) => m.id === e.spoolId)),
    };
    removeSampleData(t.db);
    expect(t.db.select().from(brands).all().map((b) => b.name)).toEqual(["My Own Brand"]);
    expect(t.db.select().from(spools).all()).toEqual(before.spools);
    expect(t.db.select().from(usageEvents).all()).toEqual(before.events);
    expect(t.db.select().from(shoppingItems).all().map((i) => i.id)).toEqual([item.id]);
    expect(tableCounts()).toMatchObject({ products: 1, purchases: 1, locations: 1, printers: 0, accessories: 0, maintenance_tasks: 0, drying_sessions: 0, reorder_rules: 0, app_settings: expect.any(Number) });
  });

  it("removes usage the person recorded on a sample spool together with that spool", () => {
    loadSampleData(t.db, NOW);
    const open = t.db.select().from(spools).all().find((s) => s.status === "open")!;
    recordWeighIn(t.db, { spoolId: open.id, grossG: 700, emptySpoolG: 200 });
    removeSampleData(t.db);
    expect(t.db.select().from(usageEvents).all()).toEqual([]);
  });

  it("refuses, and changes nothing, while something they added uses a sample row", () => {
    loadSampleData(t.db, NOW);
    const sample = t.db.select().from(spools).all()[0]!;
    // A new spool of a sample product, a place inside the sample rack, a list item for a sample product.
    createSpools(t.db, { productId: sample.productId, quantity: 1, status: "sealed", pricePaidCents: 1000 });
    const rack = t.sqlite.prepare("select id from locations where name = 'Filament rack'").get() as { id: number };
    createLocation(t.db, { name: "My shelf", type: "shelf", parentId: rack.id });
    addManualItem(t.db, { productId: sample.productId, quantity: 1 }, null, NOW);
    const before = tableCounts();
    let message = "";
    try {
      removeSampleData(t.db);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/spool you added uses/);
    expect(message).toMatch(/place you added sits/);
    expect(message).toMatch(/shopping list item/);
    expect(message).toMatch(/Nothing was removed/);
    expect(tableCounts()).toEqual(before);
    expect(sampleDataStatus(t.db).loaded).toBe(true);
  });

  it("removes the shopping items and alerts that only existed for sample products", () => {
    loadSampleData(t.db, NOW);
    evaluateAlerts(t.db, NOW);
    expect(t.db.select().from(alerts).all().length).toBeGreaterThan(0);
    removeSampleData(t.db);
    expect(t.db.select().from(shoppingItems).all()).toEqual([]);
    expect(t.db.select().from(alerts).all()).toEqual([]);
  });
});
