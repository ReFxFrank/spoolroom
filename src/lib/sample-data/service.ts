/**
 * "Try it with sample data": load a believable household into an empty SPOOLROOM, and take exactly
 * that back out again.
 *
 * Load (owner only, empty database only): brands, products, locations, two manual printers with AMS
 * slots, purchases with prices, spools in every status with ~6 months of usage events, staples,
 * hotends and plates, maintenance jobs, drying sessions and a shopping item. No printer-sync rows
 * and no cloud data: the printers are manual, so the Prints screen stays empty.
 *
 * Remove: every row the load created is listed (ids per table) in the app setting `sample_data`.
 * Removal deletes only those rows (and rows that only exist because of them: usage events of a
 * sample spool, automatic shopping items and alerts about sample products, sample product pictures).
 * Anything the person added afterwards stays. If something they added *uses* a sample row (a spool
 * of a sample product, a location inside the sample rack, ...) removal refuses and says what, and
 * changes nothing, instead of deleting or detaching their data. See docs/how-it-works.md "Sample data".
 */
import "server-only";
import { and, count, eq, inArray, isNotNull, notInArray, or, sql, type SQL } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import {
  amsUnits,
  appSettings,
  barcodes,
  brands,
  locations,
  printers,
  products,
  purchases,
  spools,
  stapleGroups,
  usageEvents,
} from "@/db/schema/inventory";
import {
  accessories,
  accessoryStockRules,
  maintenanceLog,
  maintenanceTasks,
} from "@/db/schema/accessories";
import { alerts } from "@/db/schema/alerts";
import { dryingSessions, dryingSessionSpools } from "@/db/schema/drying";
import { itemPictures } from "@/db/schema/pictures";
import { shoppingItems } from "@/db/schema/shopping";
import { formatSpoolCode } from "@/db/ids";
import { createAccessories, setStockRule } from "@/lib/accessories/service";
import { startDrying, finishDrying } from "@/lib/drying/service";
import { deletePictureFiles } from "@/lib/pictures/files";
import { createBrand } from "@/lib/inventory/brands";
import type { DbLike } from "@/lib/inventory/db";
import { InventoryError } from "@/lib/inventory/errors";
import { addAmsUnit, createLocation, createPrinter } from "@/lib/inventory/locations";
import { createProduct, setStaple } from "@/lib/inventory/products";
import { getSettings } from "@/lib/inventory/settings";
import { createTask, markTaskDone } from "@/lib/maintenance/service";
import { addManualItem } from "@/lib/shopping/service";
import {
  SAMPLE_BRANDS,
  SAMPLE_LOCATIONS,
  SAMPLE_PRINTERS,
  SAMPLE_PRODUCTS,
  SAMPLE_PRODUCT_NOTE,
  SAMPLE_PURCHASES,
  SAMPLE_SPOOLS,
} from "./data";

const DAY = 86_400_000;
const HOUR = 3_600_000;

export const SAMPLE_SETTING_KEY = "sample_data";
export const SAMPLE_MANIFEST_VERSION = 1;

/** Every row the load created. Stored in app_settings (so a backup carries it along with the rows). */
export interface SampleManifest {
  version: number;
  loadedAt: number;
  ids: {
    brands: number[];
    products: number[];
    locations: number[];
    printers: number[];
    amsUnits: number[];
    purchases: number[];
    spools: number[];
    accessories: number[];
    accessorySpecKeys: string[];
    maintenanceTasks: number[];
    dryingSessions: number[];
    dryingKeys: string[];
    shoppingItems: number[];
  };
}

export interface SampleStatus {
  loaded: boolean;
  loadedAt: number | null;
}

export interface SampleCounts {
  brands: number;
  products: number;
  spools: number;
  purchases: number;
  locations: number;
  printers: number;
  accessories: number;
  maintenanceJobs: number;
  dryingSessions: number;
  usageEvents: number;
}

export type LoadResult = { status: "loaded"; counts: SampleCounts } | { status: "already_loaded" };
export type RemoveResult = { status: "removed"; counts: SampleCounts } | { status: "nothing_to_remove" };

/* ------------------------------------------------------------------ status */

export function getSampleManifest(db: DbLike): SampleManifest | null {
  const row = db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, SAMPLE_SETTING_KEY)).get();
  const v = row?.value as Partial<SampleManifest> | null | undefined;
  if (!v || typeof v !== "object" || v.version !== SAMPLE_MANIFEST_VERSION || !v.ids) return null;
  return v as SampleManifest;
}

/** Alert / shopping subject keys that exist only because of sample rows ("product:12", "accessory:...", "drying:<key>"). */
export function sampleSubjectKeys(m: SampleManifest): string[] {
  return [...m.ids.products.map((id) => `product:${id}`), ...m.ids.accessorySpecKeys.map((k) => `accessory:${k}`), ...m.ids.dryingKeys.map((k) => `drying:${k}`)];
}

/** One cheap query: is sample data present? */
export function sampleDataStatus(db: DbLike): SampleStatus {
  const m = getSampleManifest(db);
  return { loaded: m !== null, loadedAt: m?.loadedAt ?? null };
}

/** True when nothing of the person's own exists yet: the only time sample data can be loaded. */
export function isInventoryEmpty(db: DbLike): boolean {
  const tables = [brands, products, spools, purchases, locations, printers, accessories, maintenanceTasks, shoppingItems, dryingSessions, stapleGroups] as const;
  for (const t of tables) {
    const n = db.select({ n: count() }).from(t).get()?.n ?? 0;
    if (n > 0) return false;
  }
  return true;
}

/** Can the owner be offered "Load sample data" right now? */
export function canLoadSampleData(db: DbLike): boolean {
  return getSampleManifest(db) === null && isInventoryEmpty(db);
}

/* -------------------------------------------------------------------- load */

/** Deterministic PRNG (mulberry32) so every load looks the same. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Loads the sample household. Refuses (conflict) unless the database is empty; does nothing when
 * sample data is already loaded. One transaction: all of it or none of it.
 */
export function loadSampleData(db: DbLike, now: number = Date.now()): LoadResult {
  return db.transaction((tx) => {
    if (getSampleManifest(tx)) return { status: "already_loaded" } as const;
    if (!isInventoryEmpty(tx)) {
      throw new InventoryError("conflict", "Sample data can only be loaded into an empty SPOOLROOM, so it never mixes with your own spools.");
    }
    const currency = getSettings(tx).currency;
    const rand = prng(2026);
    const ids: SampleManifest["ids"] = {
      brands: [], products: [], locations: [], printers: [], amsUnits: [], purchases: [], spools: [],
      accessories: [], accessorySpecKeys: [], maintenanceTasks: [], dryingSessions: [], dryingKeys: [], shoppingItems: [],
    };

    // Brands and products.
    const brandId = new Map<string, number>();
    const emptyG = new Map<string, number>();
    for (const b of SAMPLE_BRANDS) {
      const row = createBrand(tx, { name: b.name, defaultEmptySpoolWeightG: b.emptySpoolG });
      brandId.set(b.key, row.id);
      emptyG.set(b.key, b.emptySpoolG);
      ids.brands.push(row.id);
    }
    const productId = new Map<string, number>();
    const productDef = new Map(SAMPLE_PRODUCTS.map((x) => [x.key, x]));
    for (const d of SAMPLE_PRODUCTS) {
      const row = createProduct(tx, {
        brandId: brandId.get(d.brand)!,
        line: d.line,
        material: d.material,
        modifiers: d.modifiers,
        colorName: d.colorName,
        storeHex: d.hex,
        netWeightG: d.netG ?? 1000,
        defaultPriceCents: d.priceCents,
        notes: SAMPLE_PRODUCT_NOTE,
      });
      productId.set(d.key, row.id);
      ids.products.push(row.id);
      if (d.staple) setStaple(tx, row.id, true, { minSealed: d.staple });
    }

    // Locations and printers with AMS slots.
    const locationId = new Map<string, number>();
    for (const l of SAMPLE_LOCATIONS) {
      const row = createLocation(tx, { name: l.name, type: l.type, parentId: l.parent ? locationId.get(l.parent) : undefined });
      locationId.set(l.key, row.id);
      ids.locations.push(row.id);
    }
    const printerId = new Map<string, number>();
    for (const pr of SAMPLE_PRINTERS) {
      const printer = createPrinter(tx, { name: pr.name, model: pr.model });
      printerId.set(pr.key, printer.id);
      ids.printers.push(printer.id);
      const unit = addAmsUnit(tx, { printerId: printer.id, kind: pr.ams });
      ids.amsUnits.push(unit.unit.id);
      unit.slots.forEach((slot, i) => {
        locationId.set(`${pr.key}${i}`, slot.id);
        ids.locations.push(slot.id);
      });
    }

    // Purchases: the subtotal is the sum of their spools' prices.
    const purchaseRows = SAMPLE_PURCHASES.map((pu, idx) => {
      const lines = SAMPLE_SPOOLS.filter((sp) => sp.purchase === idx);
      const subtotal = lines.reduce((sum, sp) => sum + productDef.get(sp.product)!.priceCents, 0);
      const tax = Math.round((subtotal * pu.taxPct) / 100);
      const orderedAt = now - pu.daysAgo * DAY;
      const receivedAt = pu.pending ? null : orderedAt + 4 * DAY;
      const row = tx
        .insert(purchases)
        .values({
          vendor: pu.vendor,
          orderNumber: `SAMPLE-${1001 + idx}`,
          orderedAt: new Date(orderedAt),
          receivedAt: receivedAt === null ? null : new Date(receivedAt),
          subtotalCents: subtotal,
          shippingCents: pu.shippingCents,
          taxCents: tax,
          totalCents: subtotal + pu.shippingCents + tax,
          currency,
          notes: "Sample data.",
          createdAt: new Date(orderedAt),
          updatedAt: new Date(orderedAt),
        })
        .returning({ id: purchases.id })
        .get();
      ids.purchases.push(row.id);
      return { id: row.id, orderedAt, receivedAt };
    });

    // Spools with their usage history.
    let seq = 0;
    for (const sp of SAMPLE_SPOOLS) {
      seq++;
      const def = productDef.get(sp.product)!;
      const pu = purchaseRows[sp.purchase]!;
      const initial = def.netG ?? 1000;
      const opened = sp.status === "open" || sp.status === "loaded" || sp.status === "empty" || sp.status === "archived";
      const left = opened ? (sp.left ?? 1) : 1;
      const remaining = Math.round(initial * left);
      const openedAt = opened ? now - (sp.openedAgo ?? 5) * DAY : null;
      const lastAt = opened ? now - (sp.lastAgo ?? 1) * DAY - Math.floor(rand() * 6) * HOUR : null;
      const gone = sp.status === "empty" || sp.status === "archived";
      const received = pu.receivedAt;
      const spoolRow = tx
        .insert(spools)
        .values({
          seq,
          code: formatSpoolCode(seq),
          productId: productId.get(sp.product)!,
          status: sp.status,
          purchaseId: pu.id,
          pricePaidCents: def.priceCents,
          orderedAt: new Date(pu.orderedAt),
          receivedAt: received === null ? null : new Date(received),
          openedAt: openedAt === null ? null : new Date(openedAt),
          emptiedAt: gone && lastAt !== null ? new Date(lastAt) : null,
          archivedAt: sp.status === "archived" && lastAt !== null ? new Date(Math.min(lastAt + DAY, now - HOUR)) : null,
          initialNetG: initial,
          remainingG: remaining,
          remainingSource: opened ? "manual" : "estimate",
          remainingUpdatedAt: lastAt === null ? null : new Date(lastAt),
          locationId: sp.where ? locationId.get(sp.where)! : null,
          lastSlotLocationId: sp.status === "loaded" && sp.where ? locationId.get(sp.where)! : null,
          batchNumber: null,
          notes: null,
          createdAt: new Date(received ?? pu.orderedAt),
          updatedAt: new Date(lastAt ?? received ?? pu.orderedAt),
        })
        .returning({ id: spools.id })
        .get();
      ids.spools.push(spoolRow.id);

      tx.insert(usageEvents)
        .values({
          spoolId: spoolRow.id,
          occurredAt: new Date(received ?? pu.orderedAt),
          kind: "initial",
          remainingG: initial,
          createdAt: new Date(received ?? pu.orderedAt),
        })
        .run();

      if (openedAt !== null && lastAt !== null) {
        const used = initial - remaining;
        const n = used === 0 ? 0 : 3 + Math.floor(rand() * 4);
        const weights = Array.from({ length: n }, () => 0.5 + rand());
        const total = weights.reduce((a, b) => a + b, 0);
        let left2 = initial;
        for (let k = 0; k < n; k++) {
          const at = n === 1 ? lastAt : Math.round(openedAt + ((lastAt - openedAt) * k) / (n - 1));
          const delta = k === n - 1 ? left2 - remaining : Math.min(left2 - remaining, Math.round((used * weights[k]!) / total));
          left2 -= delta;
          const weigh = k === n - 1 && !gone && rand() < 0.5;
          tx.insert(usageEvents)
            .values({
              spoolId: spoolRow.id,
              occurredAt: new Date(Math.min(at, now - 60_000)),
              kind: weigh ? "weigh_in" : "manual",
              gramsDelta: -delta,
              remainingG: left2,
              grossG: weigh ? left2 + (emptyG.get(def.brand) ?? 200) : null,
              createdAt: new Date(Math.min(at, now - 60_000)),
            })
            .run();
        }
        if (n > 0 && !gone) {
          // A spool last weighed keeps that as its source.
          const last = tx.select({ kind: usageEvents.kind }).from(usageEvents).where(eq(usageEvents.spoolId, spoolRow.id)).orderBy(sql`${usageEvents.occurredAt} desc, ${usageEvents.id} desc`).get();
          if (last?.kind === "weigh_in") tx.update(spools).set({ remainingSource: "weigh_in" }).where(eq(spools.id, spoolRow.id)).run();
        }
      }
    }

    // Hotends and plates: a spare hardened nozzle below its minimum, so Shopping has a part to buy.
    const added = (spec: Parameters<typeof createAccessories>[1]) => {
      const out = createAccessories(tx, spec, null, now - 170 * DAY);
      for (const a of out.created) ids.accessories.push(a.id);
    };
    const p1s = printerId.get("p1s")!;
    const p2s = printerId.get("p2s")!;
    added({ kind: "hotend", nozzleDiameterMm: 0.4, nozzleMaterial: "stainless_steel", label: "Stock hotend", startHours: 230, installOnPrinterId: p1s });
    added({ kind: "hotend", nozzleDiameterMm: 0.4, nozzleMaterial: "stainless_steel", label: "Stock hotend", startHours: 90, installOnPrinterId: p2s });
    added({ kind: "hotend", nozzleDiameterMm: 0.4, nozzleMaterial: "hardened_steel", label: "Spare", locationId: locationId.get("shelf3") });
    added({ kind: "build_plate", plateType: "textured_pei", startHours: 150, installOnPrinterId: p1s });
    added({ kind: "build_plate", plateType: "textured_pei", startHours: 60, installOnPrinterId: p2s });
    added({ kind: "build_plate", plateType: "smooth_pei", label: "Spare", locationId: locationId.get("shelf3") });
    const rule = setStockRule(tx, { kind: "hotend", nozzleDiameterMm: 0.4, nozzleMaterial: "hardened_steel", minInStock: 2 }, now);
    ids.accessorySpecKeys.push(rule.specKey);

    // Maintenance jobs: one overdue, one due soon, one done recently (with a log entry).
    const task = (input: Parameters<typeof createTask>[1], at = now) => {
      const view = createTask(tx, input, null, at);
      ids.maintenanceTasks.push(view.id);
      return view;
    };
    task({ printerId: p1s, title: "Clean the carbon rods", intervalHours: 200, hoursSinceDone: 185 });
    task({ printerId: p1s, title: "Lubricate the Z axis lead screws", intervalHours: 100, hoursSinceDone: 130 });
    const belts = task({ printerId: p2s, title: "Check the belt tension", intervalHours: 300, hoursSinceDone: 20 }, now - 60 * DAY);
    markTaskDone(tx, { taskId: belts.id, note: "Sample entry." }, null, now - 20 * DAY);

    // Drying: one finished session 9 days ago, one running now (two hours in of eight).
    const spoolByProduct = (product: string, status: string) => {
      const idx = SAMPLE_SPOOLS.findIndex((sp) => sp.product === product && sp.status === status);
      return ids.spools[idx]!;
    };
    const first = startDrying(tx, { spoolIds: [spoolByProduct("sf_black", "open"), spoolByProduct("dp_grey", "open")], temperatureC: 55, plannedHours: 8, method: "Sample filament dryer" }, null, now - 9 * DAY);
    finishDrying(tx, first.session.key, null, now - 9 * DAY + 8 * HOUR);
    const running = startDrying(tx, { spoolIds: [spoolByProduct("ex_carbon", "open")], temperatureC: 50, plannedHours: 8, method: "Sample filament dryer" }, null, now - 2 * HOUR - 10 * 60_000);
    for (const s of [first.session, running.session]) {
      ids.dryingSessions.push(s.id);
      ids.dryingKeys.push(s.key);
    }

    // A manual shopping item (the staples and the hotend add theirs when alerts are evaluated).
    ids.shoppingItems.push(addManualItem(tx, { title: "Spare PTFE tube", quantity: 1, note: "Sample data." }, null, now).id);

    const manifest: SampleManifest = { version: SAMPLE_MANIFEST_VERSION, loadedAt: now, ids };
    tx.insert(appSettings).values({ key: SAMPLE_SETTING_KEY, value: manifest }).onConflictDoUpdate({ target: appSettings.key, set: { value: manifest } }).run();
    return { status: "loaded", counts: countsOf(tx, manifest) } as const;
  });
}

function countsOf(db: DbLike, m: SampleManifest): SampleCounts {
  const usage = m.ids.spools.length ? (db.select({ n: count() }).from(usageEvents).where(inArray(usageEvents.spoolId, m.ids.spools)).get()?.n ?? 0) : 0;
  return {
    brands: m.ids.brands.length,
    products: m.ids.products.length,
    spools: m.ids.spools.length,
    purchases: m.ids.purchases.length,
    locations: m.ids.locations.length,
    printers: m.ids.printers.length,
    accessories: m.ids.accessories.length,
    maintenanceJobs: m.ids.maintenanceTasks.length,
    dryingSessions: m.ids.dryingSessions.length,
    usageEvents: usage,
  };
}

/* ------------------------------------------------------------------ remove */

/** `column in (ids)`, and false for an empty list (Drizzle's inArray rejects []). */
function anyOf(column: SQLiteColumn, list: readonly (number | string)[]): SQL {
  return list.length ? inArray(column, list as (number | string)[]) : sql`0`;
}
/** `column not in (ids)`, and true for an empty list. */
function noneOf(column: SQLiteColumn, list: readonly number[]): SQL {
  return list.length ? notInArray(column, [...list]) : sql`1`;
}

/** Verb agreement: "uses" for one, "use" for more. */
function v(n: number, one = "uses", many = "use"): string {
  return n === 1 ? one : many;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * What the person added that still uses sample rows, in words. Empty = safe to remove. Rows with
 * ON DELETE CASCADE / SET NULL would otherwise be deleted or silently changed.
 */
export function sampleDataBlockers(db: DbLike, m: SampleManifest): string[] {
  const i = m.ids;
  const out: string[] = [];
  const n = (q: { n: number } | undefined) => q?.n ?? 0;
  const spoolUse = n(
    db
      .select({ n: count() })
      .from(spools)
      .where(
        and(
          noneOf(spools.id, i.spools),
          or(anyOf(spools.productId, i.products), anyOf(spools.locationId, i.locations), anyOf(spools.lastSlotLocationId, i.locations), anyOf(spools.purchaseId, i.purchases)),
        ),
      )
      .get(),
  );
  if (spoolUse) out.push(`${plural(spoolUse, "spool")} you added ${v(spoolUse)} a sample product, place or order`);
  const productUse = n(db.select({ n: count() }).from(products).where(and(noneOf(products.id, i.products), anyOf(products.brandId, i.brands))).get());
  if (productUse) out.push(`${plural(productUse, "product")} you added ${v(productUse, "belongs", "belong")} to a sample brand`);
  const barcodeUse = n(db.select({ n: count() }).from(barcodes).where(anyOf(barcodes.productId, i.products)).get());
  if (barcodeUse) out.push(`${plural(barcodeUse, "barcode")} you scanned ${v(barcodeUse, "is", "are")} saved on sample products`);
  const placeUse = n(
    db.select({ n: count() }).from(locations).where(and(noneOf(locations.id, i.locations), or(anyOf(locations.parentId, i.locations), anyOf(locations.printerId, i.printers)))).get(),
  );
  if (placeUse) out.push(`${plural(placeUse, "place")} you added ${v(placeUse, "sits", "sit")} inside sample places or printers`);
  const unitUse = n(db.select({ n: count() }).from(amsUnits).where(and(noneOf(amsUnits.id, i.amsUnits), anyOf(amsUnits.printerId, i.printers))).get());
  if (unitUse) out.push(`${plural(unitUse, "AMS unit")} you added ${v(unitUse, "is", "are")} on sample printers`);
  const accessoryUse = n(
    db
      .select({ n: count() })
      .from(accessories)
      .where(and(noneOf(accessories.id, i.accessories), or(anyOf(accessories.installedPrinterId, i.printers), anyOf(accessories.locationId, i.locations))))
      .get(),
  );
  if (accessoryUse) out.push(`${plural(accessoryUse, "hotend or plate", "hotends or plates")} you added ${v(accessoryUse)} a sample printer or place`);
  const jobUse = n(
    db
      .select({ n: count() })
      .from(maintenanceTasks)
      .where(and(noneOf(maintenanceTasks.id, i.maintenanceTasks), or(anyOf(maintenanceTasks.printerId, i.printers), anyOf(maintenanceTasks.accessoryId, i.accessories))))
      .get(),
  );
  if (jobUse) out.push(`${plural(jobUse, "maintenance job")} you added ${v(jobUse, "is", "are")} for sample printers or parts`);
  const listUse = n(
    db
      .select({ n: count() })
      .from(shoppingItems)
      .where(and(eq(shoppingItems.source, "manual"), noneOf(shoppingItems.id, i.shoppingItems), anyOf(shoppingItems.productId, i.products)))
      .get(),
  );
  if (listUse) out.push(`${plural(listUse, "shopping list item")} you added ${v(listUse, "points", "point")} at sample products`);
  return out;
}

/**
 * Removes what the load created and nothing else. Refuses (conflict, nothing changed) while
 * something the person added uses a sample row. No sample data: does nothing.
 */
export function removeSampleData(db: DbLike): RemoveResult {
  const orphanFiles: { source: "official" | "own"; key: string }[] = [];
  const result = db.transaction((tx): RemoveResult => {
    const m = getSampleManifest(tx);
    if (!m) return { status: "nothing_to_remove" };
    const i = m.ids;
    const blockers = sampleDataBlockers(tx, m);
    if (blockers.length) {
      throw new InventoryError(
        "conflict",
        `Sample data stays for now because ${blockers.join("; ")}. Change or remove those first, then try again. Nothing was removed.`,
      );
    }
    const counts = countsOf(tx, m);

    // Automatic shopping items and alerts that only exist because of sample rows.
    const subjects = sampleSubjectKeys(m);
    tx.delete(shoppingItems).where(or(anyOf(shoppingItems.id, i.shoppingItems), anyOf(shoppingItems.subjectKey, subjects), and(isNotNull(shoppingItems.productId), anyOf(shoppingItems.productId, i.products)))).run();
    tx.delete(alerts).where(anyOf(alerts.subjectKey, subjects)).run();

    // Maintenance (log rows first: their task link is only SET NULL).
    tx.delete(maintenanceLog).where(or(anyOf(maintenanceLog.taskId, i.maintenanceTasks), anyOf(maintenanceLog.printerId, i.printers), anyOf(maintenanceLog.accessoryId, i.accessories))).run();
    tx.delete(maintenanceTasks).where(anyOf(maintenanceTasks.id, i.maintenanceTasks)).run();
    tx.delete(accessories).where(anyOf(accessories.id, i.accessories)).run(); // installs and pictures cascade
    for (const key of i.accessorySpecKeys) {
      // The stock rule is the person's setting once they own a part of that kind: keep it then.
      const rule = tx.select().from(accessoryStockRules).where(eq(accessoryStockRules.specKey, key)).get();
      if (!rule) continue;
      const still = tx.select({ id: accessories.id, kind: accessories.kind, d: accessories.nozzleDiameterMm, m: accessories.nozzleMaterial, t: accessories.plateType }).from(accessories).all();
      const has = still.some((a) => (a.kind === "hotend" ? `hotend:${a.d}:${a.m}` : `build_plate:${a.t}`) === key);
      if (!has) tx.delete(accessoryStockRules).where(eq(accessoryStockRules.specKey, key)).run();
    }

    // Drying sessions, then the spools (usage events and drying links cascade).
    tx.delete(dryingSessions).where(anyOf(dryingSessions.id, i.dryingSessions)).run();
    tx.delete(spools).where(anyOf(spools.id, i.spools)).run();
    // A session that only held sample spools is empty now.
    tx.delete(dryingSessions).where(sql`not exists (select 1 from ${dryingSessionSpools} where ${dryingSessionSpools.sessionId} = ${dryingSessions.id})`).run();
    tx.delete(purchases).where(anyOf(purchases.id, i.purchases)).run();

    // Products: remember their picture files, then delete (rules and pictures cascade).
    const pics = i.products.length
      ? tx.select({ source: itemPictures.source, key: itemPictures.fileKey }).from(itemPictures).where(anyOf(itemPictures.productId, i.products)).all()
      : [];
    tx.delete(products).where(anyOf(products.id, i.products)).run();
    for (const pic of pics) {
      if (!pic.key) continue;
      const shared = tx.select({ id: itemPictures.id }).from(itemPictures).where(and(eq(itemPictures.fileKey, pic.key), eq(itemPictures.source, pic.source))).get();
      if (!shared) orphanFiles.push({ source: pic.source, key: pic.key });
    }
    tx.delete(brands).where(anyOf(brands.id, i.brands)).run();

    // Places and printers: slots, AMS units and installs go with their printer.
    tx.delete(locations).where(and(anyOf(locations.id, i.locations), sql`${locations.printerId} is null`)).run();
    tx.delete(printers).where(anyOf(printers.id, i.printers)).run();
    tx.delete(locations).where(anyOf(locations.id, i.locations)).run();

    tx.delete(appSettings).where(eq(appSettings.key, SAMPLE_SETTING_KEY)).run();
    return { status: "removed", counts };
  });
  // Files only after the transaction committed.
  for (const f of orphanFiles) {
    try {
      deletePictureFiles(f.source, f.key);
    } catch {
      /* a picture file that is already gone is fine */
    }
  }
  return result;
}
