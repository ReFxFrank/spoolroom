/**
 * Phase 7 performance guard: the data behind every list screen costs the same number of SQL
 * statements for 60 spools as for 480. A loop that queries per spool, product or event (an N+1)
 * makes the counts differ and fails here long before the owner's iPhone notices.
 *
 * Counting: drizzle on better-sqlite3 prepares one statement per query it runs, so wrapping
 * `sqlite.prepare` counts queries (raw `sqlite.prepare` users are counted too).
 */
import { afterEach, describe, expect, it } from "vitest";
import { products, purchases, SPOOL_STATUSES } from "@/db/schema/inventory";
import { createStapleGroup } from "@/lib/inventory/staple-groups";
import { loadMenuFacts } from "@/app/(app)/more/_lib/load-menu-facts";
import { reorderAlerts } from "@/lib/accessories/service";
import {
  alertDeliverySettled,
  configureAlertDelivery,
} from "@/lib/alerts/deliver";
import { openNozzleChecks } from "@/lib/accessories/nozzle";
import { listBrands } from "@/lib/inventory/brands";
import { locationOptions } from "@/lib/inventory/locations";
import {
  listFilamentTypes,
  listProducts,
  productPickerItems,
} from "@/lib/inventory/products";
import { getPurchaseDetail } from "@/lib/inventory/purchases";
import { listSpools } from "@/lib/inventory/spools";
import { listUnlabeledSpools } from "@/lib/labels/data";
import { homeSummary, listLowStock } from "@/lib/inventory/summary";
import { lastPrints } from "@/lib/home/last-prints";
import { onSaleProductIds } from "@/lib/sale-watch/service";
import { dueSummary } from "@/lib/maintenance/service";
import { productPictures } from "@/lib/pictures/service";
import { getHomeStripView, getPrintersView } from "@/lib/printer-sync/view";
import { loadShoppingScreen } from "@/lib/shopping/screen";
import { buildStats } from "@/lib/stats/service";
import { buildHaState } from "@/lib/ha/state";
import { dryingCardContext, finishDrying, listDryingHistory, listRunningSessions, needsDrying, recentDryingMethods, startDrying } from "@/lib/drying/service";
import { spools } from "@/db/schema/inventory";
import { loadReorderScreen } from "@/lib/reorder/service";
import { stockSpools } from "@/lib/shopping/stock";
import { inArray } from "drizzle-orm";
import { getPrintDetail, listPrintModels, listPrints, printsForSpool } from "@/lib/prints/service";
import { listFitModels, loadFitScreen } from "@/lib/prints/fit-service";
import { createProject, getProject, listProjectOptions, listProjects, projectOfPrint, setPrintsProject, setProjectStatus } from "@/lib/projects/service";
import { printerSyncPrintJobs } from "@/db/schema/printer-sync";
import { addToQueue, loadQueueScreen, loadUpNext } from "@/lib/print-queue/service";
import { itemPictures } from "@/db/schema/pictures";
import { createBrand } from "@/lib/inventory/brands";
import { findSlotLocation } from "@/lib/inventory/locations";
import { createProduct } from "@/lib/inventory/products";
import { createSpools, moveSpool } from "@/lib/inventory/spools";
import { p1sFull } from "@/lib/printer-sync/__fixtures__/p1s-scenario";
import { confirmPrinterSetup, listOpenPrompts } from "@/lib/printer-sync/claims";
import { PrinterSyncDomain } from "@/lib/printer-sync/domain";
import { replaceDevices } from "@/lib/printer-sync/store";
import { openTestDb, type TestDb } from "../db/test-db";
import { seedLargeHousehold } from "./seed-large";

const NOW = new Date("2026-12-01T12:00:00Z");

/** What each screen loads, as its page does (see the page files named in each key). */
const SCREENS: Record<string, (t: TestDb) => unknown> = {
  // src/app/(app)/inventory/page.tsx
  inventory: ({ db }) => {
    const all = listSpools(db, { status: [...SPOOL_STATUSES] });
    const list = listSpools(db, { sort: "recent" });
    productPictures(
      db,
      list.map((s) => s.productId),
    );
    locationOptions(db);
    dryingCardContext(db, NOW.getTime());
    recentDryingMethods(db);
    return all.length;
  },
  "inventory search": ({ db }) =>
    listSpools(db, { q: "pla ivory", sort: "remaining_asc" }),
  // src/app/(app)/page.tsx
  home: ({ db }) => {
    const summary = homeSummary(db, NOW);
    lastPrints(
      db,
      getHomeStripView(db).printers.map((p) => p.serial),
    );
    productPictures(
      db,
      summary.recentSpools.map((s) => s.productId),
    );
    onSaleProductIds(db, NOW.getTime());
    loadUpNext(db);
    dueSummary(db, NOW.getTime());
    reorderAlerts(db, NOW.getTime());
    openNozzleChecks(db);
    dryingCardContext(db, NOW.getTime());
    listRunningSessions(db);
    needsDrying(db, NOW.getTime());
  },
  // src/app/(app)/more/page.tsx
  more: ({ db }) => loadMenuFacts(db, NOW),
  // src/app/(app)/reorder/page.tsx
  reorder: ({ db }) => {
    const productIds = db.select({ id: products.id }).from(products).orderBy(products.id).limit(30).all().map((p) => p.id);
    const screen = loadReorderScreen(db, { kind: "products", productIds });
    stockSpools(db, productIds);
    productPictures(db, productIds);
    return screen;
  },
  // src/app/(app)/drying/page.tsx
  drying: ({ db }) => {
    listRunningSessions(db);
    needsDrying(db, NOW.getTime());
    listDryingHistory(db, { limit: 100 });
    recentDryingMethods(db);
  },
  // src/app/(app)/catalog/page.tsx
  catalog: ({ db }) => {
    const products = listProducts(db, {});
    productPictures(
      db,
      products.map((p) => p.id),
    );
    listBrands(db);
    listFilamentTypes(db);
  },
  // src/app/(app)/stats/page.tsx
  stats: ({ db }) => {
    buildStats(db, "12m", NOW);
    buildStats(db, "all", NOW);
  },
  // src/app/(app)/shopping/page.tsx
  shopping: ({ db }) => {
    loadShoppingScreen(db, null, NOW.getTime());
    productPickerItems(db);
    listLowStock(db);
  },
  // src/app/(app)/purchases/[id]/page.tsx
  "purchase detail": ({ db }) => {
    const first = db.select({ id: purchases.id }).from(purchases).orderBy(purchases.id).limit(1).get();
    const detail = first ? getPurchaseDetail(db, first.id) : null;
    productPictures(
      db,
      (detail?.spools ?? []).map((s) => s.productId),
    );
    return detail;
  },
  // src/app/(app)/labels/page.tsx
  labels: ({ db }) => {
    const rows = listUnlabeledSpools(db, { includeOpen: true });
    productPictures(
      db,
      rows.map((r) => r.productId),
    );
  },
  // src/app/(app)/inventory/count/page.tsx
  count: ({ db }) => {
    const items = productPickerItems(db);
    productPictures(
      db,
      items.map((i) => i.id),
    );
  },
  // src/app/(app)/receive/data.ts: the saved-delivery summary reads every spool's product once
  "receive summary pictures": ({ db }) => {
    const ids = listSpools(db, { sort: "recent" }).map((s) => s.productId);
    productPictures(db, ids);
  },
  // src/app/(app)/printers/page.tsx
  printers: ({ db }) => getPrintersView(db, listSpools(db, {})),
  // src/app/(app)/prints/page.tsx (default view, a search and a filtered page of 200)
  prints: ({ db }) => {
    listPrints(db);
    listPrints(db, { q: "dry pod", outcome: "finished", limit: 200 });
    listPrints(db, { printer: "01P00APERF00001", limit: 1000 });
  },
  // src/app/(app)/prints/models/page.tsx
  "prints by model": ({ db }) => {
    listPrintModels(db, "count");
    listPrintModels(db, "cost", { printer: "22E00APERF00002" });
  },
  // src/app/(app)/prints/fit/page.tsx (the model picker, a search, and one model checked against every printer)
  "will it fit": ({ db }) => {
    listFitModels(db);
    listFitModels(db, "bracket");
    const screen = loadFitScreen(db, "rear dry pod ams 2 pro", { margin: true });
    if (screen.kind !== "ok") throw new Error(`will it fit: expected a reference print, got ${screen.kind}`);
  },
  // src/app/(app)/queue/page.tsx (every item, its counted prints and the totals, plus the model list)
  // and Home's "Up next" card
  "print queue": ({ db }) => {
    const screen = loadQueueScreen(db);
    if (screen.totals.needs.length === 0) throw new Error("print queue: expected filament needs");
    listFitModels(db);
    loadUpNext(db);
  },
  // src/app/api/ha/v1/state/route.ts (the Home Assistant feed)
  "home assistant": ({ db }) => buildHaState(db, NOW.getTime(), { env: { SPOOLROOM_PRINTER_SYNC: "0" } }),
  // src/app/(app)/prints/[id]/page.tsx and the spool page Prints section (plus its Project card)
  "print detail": ({ db }) => {
    const first = listPrints(db, { limit: 1 }).items[0];
    if (first) getPrintDetail(db, first.id);
    printsForSpool(db, first?.lines[0]?.spool?.id ?? 1);
    if (first) projectOfPrint(db, first.id);
    listProjectOptions(db);
  },
  // src/app/(app)/projects/page.tsx
  projects: ({ db }) => listProjects(db),
  // src/app/(app)/projects/[id]/page.tsx (the biggest project) and /prints filtered by it
  "project detail": ({ db }) => {
    const biggest = listProjects(db).projects.reduce((a, b) => (b.totals.prints > a.totals.prints ? b : a));
    getProject(db, biggest.id);
    listPrints(db, { project: biggest.id, all: true });
    listPrints(db, { project: biggest.id });
    listProjectOptions(db);
  },
};

function countQueries(t: TestDb, run: () => unknown): number {
  const original = t.sqlite.prepare.bind(t.sqlite);
  let n = 0;
  t.sqlite.prepare = ((source: string) => {
    n++;
    return original(source);
  }) as typeof t.sqlite.prepare;
  try {
    run();
  } finally {
    t.sqlite.prepare = original as typeof t.sqlite.prepare;
  }
  return n;
}

function seeded(spoolCount: number): TestDb {
  const t = openTestDb();
  seedLargeHousehold(t.db, {
    spools: spoolCount,
    products: Math.max(30, Math.round(spoolCount / 3.5)),
    brands: 12,
    months: 8,
    now: NOW.getTime(),
  });
  // Drying log: one finished session per 10 open or loaded spools (two spools each), one running.
  const dryable = t.db.select({ id: spools.id }).from(spools).where(inArray(spools.status, ["open", "loaded"])).all().map((r) => r.id);
  const pairs = Math.floor(dryable.length / 10);
  for (let i = 0; i < pairs; i++) {
    const at = NOW.getTime() - (i + 2) * 86_400_000;
    const { session } = startDrying(t.db, { spoolIds: dryable.slice(i * 2, i * 2 + 2), method: i % 2 ? "Sunlu S4" : "oven", temperatureC: 55 }, null, at);
    finishDrying(t.db, session.key, null, at + 6 * 3_600_000);
  }
  startDrying(t.db, { spoolIds: dryable.slice(-3), plannedHours: 8 }, null, NOW.getTime() - 3_600_000);
  // Print queue: four models added two weeks ago (so the later prints count against them), each
  // planned often enough to stay open.
  for (const key of ["benchy", "bracket", "hook", "cable clip"]) addToQueue(t.db, { key, times: 99 }, null, NOW.getTime() - 14 * 86_400_000);
  // Any-brand staples with a days-left reminder (runs-out forecast): one rule per type + color of
  // the first products, so Home and Shopping walk every matching product's usage (one query).
  for (const product of t.db.select({ id: products.id }).from(products).orderBy(products.id).limit(6).all()) {
    try {
      createStapleGroup(t.db, { productId: product.id }, { minSealed: 1, minGrams: null, minDays: 21 });
    } catch {
      // Same type + color as an earlier one: that rule already counts it.
    }
  }
  // Projects: four, one done; every third print in one of them, so the bigger seed has more prints per project.
  const made = ["Garage shelves", "Desk organizer", "Gifts", "Old jig"].map((name, i) => createProject(t.db, { name }, null, NOW.getTime() - (10 - i) * 86_400_000));
  setProjectStatus(t.db, made[3]!.id, "done", NOW.getTime());
  const jobIds = t.db.select({ id: printerSyncPrintJobs.id }).from(printerSyncPrintJobs).orderBy(printerSyncPrintJobs.id).all().map((r) => r.id);
  made.forEach((p, i) => {
    const ids = jobIds.filter((id, k) => k % 3 === 0 && (k / 3) % made.length === i);
    if (ids.length) setPrintsProject(t.db, ids, p.id, null, NOW.getTime());
  });
  return t;
}

describe("list screens stay O(1) in queries", () => {
  let small: TestDb | null = null;
  let large: TestDb | null = null;
  afterEach(async () => {
    // Shopping opens alerts and queues a delivery run: let it finish on the test database.
    await alertDeliverySettled();
    small?.close();
    large?.close();
    small = large = null;
  });

  it("costs the same number of queries for 60 spools as for 480", async () => {
    small = seeded(60);
    large = seeded(480);
    const target = large;
    configureAlertDelivery({ getDb: () => target.db });
    const counts: Record<string, [number, number]> = {};
    for (const [name, load] of Object.entries(SCREENS)) {
      // Warm up once: the first Shopping visit files the list items for every staple that needs
      // one (a write per new need, once). Every later visit is the steady state measured here.
      load(small);
      load(large);
      counts[name] = [
        countQueries(small, () => load(small!)),
        countQueries(large, () => load(large!)),
      ];
    }
    // One readable failure listing every screen whose count grew with the data.
    const grew = Object.entries(counts).filter(([, [a, b]]) => b !== a);
    expect(grew, JSON.stringify(counts)).toEqual([]);
    // And none of them is chatty to begin with (the prints screen runs listPrints three times, each with one query for the English titles).
    for (const [name, [, b]] of Object.entries(counts))
      expect(b, name).toBeLessThan(50);
  }, 60_000);
});

/**
 * AMS slot pictures: the large seed's printers aren't synced (no slot tiles), so this builds a synced
 * P1S + AMS from the test fixture with 1 and then 4 loaded slots, each spool a different product
 * with a picture, and counts the statements that read item_pictures: one per page, never per slot.
 */
describe("AMS slot pictures", () => {
  const SERIAL = "01P00A391800123";
  let t: TestDb | null = null;
  afterEach(() => {
    t?.close();
    t = null;
  });

  function syncedPrinter(loadedSlots: number): TestDb {
    const db = openTestDb();
    let clock = 1_800_000_000_000;
    const domain = new PrinterSyncDomain({ getDb: () => db.db, now: () => clock, setTimer: () => ({}), clearTimer: () => {} });
    replaceDevices(db.db, [{ serial: SERIAL, name: "Perf P1S", modelCode: "C12", productName: "P1S", online: true }]);
    domain.handleReport(SERIAL, p1sFull(), clock);
    clock += 1000;
    const [setup] = listOpenPrompts(db.db, { kind: "printer_setup" });
    const printer = confirmPrinterSetup(db.db, { promptId: setup!.id, printerId: null, name: "Perf P1S" }, clock);
    domain.stop();
    const brand = createBrand(db.db, { name: "Polymaker" });
    for (let tray = 0; tray < loadedSlots; tray++) {
      const product = createProduct(db.db, { brandId: brand.id, material: "PLA", colorName: `Color ${tray}`, storeHex: "#D357FE", netWeightG: 1000 });
      db.db.insert(itemPictures).values({ productId: product.id, source: "own", ownKind: "upload", status: "ready", fileKey: String(tray + 1).padStart(32, "0"), width: 256, height: 256 }).run();
      const [spool] = createSpools(db.db, { productId: product.id, status: "open" });
      moveSpool(db.db, spool!.id, findSlotLocation(db.db, printer.id, 0, tray)!.id);
    }
    return db;
  }

  function pictureQueries(db: TestDb, run: () => unknown): number {
    const original = db.sqlite.prepare.bind(db.sqlite);
    let n = 0;
    db.sqlite.prepare = ((source: string) => {
      if (source.includes("item_pictures")) n++;
      return original(source);
    }) as typeof db.sqlite.prepare;
    try {
      run();
    } finally {
      db.sqlite.prepare = original as typeof db.sqlite.prepare;
    }
    return n;
  }

  it("loads every slot's picture in one query on Printers and Home, for 1 or 4 loaded slots", () => {
    for (const loaded of [1, 4]) {
      t = syncedPrinter(loaded);
      const db = t;
      const slots = getPrintersView(db.db, listSpools(db.db, {})).printers[0]!.units[0]!.slots;
      expect(slots.filter((s) => s.picture?.source === "own")).toHaveLength(loaded);
      expect(pictureQueries(db, () => getPrintersView(db.db, listSpools(db.db, {}))), `printers, ${loaded} loaded`).toBe(1);
      expect(pictureQueries(db, () => getHomeStripView(db.db)), `home, ${loaded} loaded`).toBe(1);
      t.close();
      t = null;
    }
  });
});
