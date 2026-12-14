// Test-only seeding, run in its own Node process by e2e/support/seed.ts (never imported by the app
// or the test runner). It opens the e2e server's SQLite file and calls the app's own domain
// services, so seeded rows go through the same validation, code allocation and transactions as
// the UI. No test routes are added to the app.
//
//   node --conditions=react-server --import tsx e2e/support/seed-runner.ts '<json ops>'
//
// "react-server" makes `import "server-only"` resolve to its empty module, exactly as inside
// Next's server bundle. DATABASE_PATH must point at the test server's database.

import fs from "node:fs";
import { exportBackup, parseBackup, restoreBackup, wipeInventory } from "@/lib/inventory/backup";
import { and, asc, count, eq, inArray, isNull, sql } from "drizzle-orm";
import { openDatabase } from "@/db/client";
import { householdInvites, householdMembers, knownDevices, sessions, webauthnCredentials } from "@/db/schema/auth";
import { accessories, maintenanceLog } from "@/db/schema/accessories";
import { barcodes, brands, locations, printers, products, purchases, spools, usageEvents } from "@/db/schema/inventory";
import { labelPhotoCalls } from "@/db/schema/label-photo";
import { dryingSessions, dryingSessionSpools } from "@/db/schema/drying";
import { projects } from "@/db/schema/projects";
import { createProject, setPrintsProject } from "@/lib/projects/service";
import { printQueueItems } from "@/db/schema/print-queue";
import { addToQueue } from "@/lib/print-queue/service";
import { shoppingItems } from "@/db/schema/shopping";
import { printerSyncAccount, printerSyncPrintJobs, printerSyncPrintUsage, printerSyncPrompts, type PrintSnapshotSlot } from "@/db/schema/printer-sync";
import { getCatalogCounts, getCatalogStatus, refreshCatalogs } from "@/lib/catalog/refresh";
import { addAmsUnit, createLocation, createPrinter } from "@/lib/inventory/locations";
import { createProduct, setStaple } from "@/lib/inventory/products";
import { salePriceHistory, saleWatches } from "@/db/schema/sale-watch";
import { getLabelPhotoSettings, setLabelPhotoSettings, unmarkBothPackagingGtins } from "@/lib/inventory/settings";
import { createPurchase } from "@/lib/inventory/purchases";
import { changeSpoolStatus, createSpools, getSpoolByCode, moveSpool, recordPrintUsage, recordWeighIn, setRemainingManually } from "@/lib/inventory/spools";
import { monthKey } from "@/lib/stats/range";
import { logLabelPhotoCall } from "@/lib/label-photo/log";
import { bookPrintJob, listPrintJobs, listPrintUsage } from "@/lib/printer-sync/usage";
import { learnBarcode, learnableCode } from "@/lib/scan/barcodes";
import { findBarcodeRows } from "@/lib/scan/lookup";
import type { SeedOp, SeedResult } from "./seed-types";

async function main(): Promise<void> {
  const file = process.env.DATABASE_PATH;
  if (!file) throw new Error("DATABASE_PATH is not set");
  const ops = JSON.parse(process.argv[2] ?? "[]") as SeedOp[];
  const { sqlite, db } = openDatabase(file);
  const results: SeedResult[] = [];
  try {
    for (const op of ops) results.push(await run(db, op));
  } finally {
    sqlite.close();
  }
  process.stdout.write(`${JSON.stringify(results)}\n`);
}

type Db = ReturnType<typeof openDatabase>["db"];

function findProduct(db: Db, op: Extract<SeedOp, { op: "product" }>): number | null {
  const rows = db
    .select({ id: products.id, line: products.line })
    .from(products)
    .innerJoin(brands, eq(products.brandId, brands.id))
    .where(
      and(
        eq(brands.name, op.brandName),
        eq(products.material, op.material),
        eq(products.colorName, op.colorName),
        isNull(products.archivedAt),
      ),
    )
    .all();
  return rows.find((r) => (r.line ?? null) === (op.line ?? null))?.id ?? null;
}

async function run(db: Db, op: SeedOp): Promise<SeedResult> {
  switch (op.op) {
    case "product": {
      const existing = findProduct(db, op);
      if (existing !== null) return { op: "product", productId: existing };
      const created = createProduct(db, {
        brandName: op.brandName,
        line: op.line ?? null,
        material: op.material,
        colorName: op.colorName,
        storeHex: op.storeHex ?? null,
        netWeightG: op.netWeightG ?? 1000,
        defaultPriceCents: op.defaultPriceCents ?? null,
        storeUrl: op.storeUrl ?? null,
        bambuColorCode: op.bambuColorCode ?? null,
        bambuFilamentId: op.bambuFilamentId ?? null,
      });
      return { op: "product", productId: created.id };
    }
    case "purchase": {
      const existing = db.select().from(purchases).where(and(eq(purchases.vendor, op.vendor), eq(purchases.orderNumber, op.orderNumber))).get();
      if (existing) return { op: "purchase", purchaseId: existing.id };
      const order = createPurchase(db, { vendor: op.vendor, orderNumber: op.orderNumber, orderedAt: new Date(2026, 10, 1, 12) });
      for (const l of op.lines) createSpools(db, { productId: l.productId, quantity: l.quantity, status: l.status ?? "sealed", pricePaidCents: l.pricePaidCents ?? null, purchaseId: order.id });
      return { op: "purchase", purchaseId: order.id };
    }
    case "barcode": {
      const row = learnBarcode(db, { raw: op.raw, format: op.format, productId: op.productId, source: op.source ?? "manual", replace: true });
      return { op: "barcode", barcodeId: row.id, code: row.code };
    }
    case "forgetBarcode": {
      const rows = findBarcodeRows(db, learnableCode(op.raw, op.format));
      if (rows.length) db.delete(barcodes).where(inArray(barcodes.id, rows.map((r) => r.id))).run();
      // Also forget "on both spool and refill boxes", so the code is a fresh catalog GTIN again.
      unmarkBothPackagingGtins(db, [op.raw, learnableCode(op.raw, op.format).code]);
      return { op: "forgetBarcode", deleted: rows.length };
    }
    case "location": {
      const existing = db.select().from(locations).where(eq(locations.name, op.name)).get();
      const id = existing?.id ?? createLocation(db, { name: op.name, type: "shelf" }).id;
      return { op: "location", locationId: id };
    }
    case "printer": {
      const existing = db.select().from(printers).where(eq(printers.name, op.name)).get();
      const id = existing?.id ?? createPrinter(db, { name: op.name, model: op.model }).id;
      return { op: "printer", printerId: id };
    }
    case "upkeepInfo":
      return {
        op: "upkeepInfo",
        accessories: db
          .select({ id: accessories.id, kind: accessories.kind, installedPrinterId: accessories.installedPrinterId, createdByMemberId: accessories.createdByMemberId })
          .from(accessories)
          .orderBy(asc(accessories.id))
          .all(),
        log: db.select({ title: maintenanceLog.title, note: maintenanceLog.note, printerId: maintenanceLog.printerId }).from(maintenanceLog).orderBy(asc(maintenanceLog.id)).all(),
      };
    case "openSpools": {
      const openedAt = new Date(Date.now() - op.openedDaysAgo * 86_400_000);
      const created = createSpools(db, { productId: op.productId, quantity: op.quantity, status: "open", openedAt }, openedAt);
      return { op: "openSpools", spools: created.map((s) => ({ id: s.id, code: s.code })) };
    }
    case "dryingInfo": {
      const rows = db.select({ id: spools.id, code: spools.code, driedAt: spools.driedAt }).from(spools).where(inArray(spools.code, op.codes)).all();
      return {
        op: "dryingInfo",
        spools: rows.map((r) => ({
          code: r.code,
          driedAt: r.driedAt ? r.driedAt.getTime() : null,
          sessions: db
            .select({ startedAt: dryingSessions.startedAt, endedAt: dryingSessions.endedAt, quick: dryingSessions.quick, temperatureC: dryingSessions.temperatureC, method: dryingSessions.method })
            .from(dryingSessionSpools)
            .innerJoin(dryingSessions, eq(dryingSessionSpools.sessionId, dryingSessions.id))
            .where(eq(dryingSessionSpools.spoolId, r.id))
            .orderBy(asc(dryingSessions.startedAt))
            .all(),
        })),
      };
    }
    case "spools": {
      const created = createSpools(db, {
        productId: op.productId,
        quantity: op.quantity ?? 1,
        status: op.status ?? "sealed",
        pricePaidCents: op.pricePaidCents ?? null,
      });
      return { op: "spools", spools: created.map((s) => ({ id: s.id, code: s.code })) };
    }
    case "ensureSpool": {
      // Spool codes are allocated in order and never hard-deleted, so S-0001 exists as soon as
      // any spool does; on an empty database the first spool created is S-0001.
      let spool = getSpoolByCode(db, op.code);
      while (!spool) {
        const [created] = createSpools(db, { productId: op.productId, quantity: 1, status: "sealed" });
        if (created.code === op.code) spool = created;
        else if (created.seq > 9999) throw new Error(`could not reach ${op.code}`);
        else spool = getSpoolByCode(db, op.code);
      }
      return { op: "ensureSpool", spool: { id: spool.id, code: spool.code } };
    }
    case "spoolInfo": {
      const rows = db
        .select({ id: spools.id, code: spools.code, status: spools.status, labelPrintedAt: spools.labelPrintedAt, productId: spools.productId, locationId: spools.locationId })
        .from(spools)
        .where(inArray(spools.code, op.codes))
        .all();
      return {
        op: "spoolInfo",
        spools: rows.map((r) => ({ ...r, labelPrintedAt: r.labelPrintedAt ? r.labelPrintedAt.getTime() : null })),
      };
    }
    case "barcodeInfo": {
      const rows = findBarcodeRows(db, learnableCode(op.raw, op.format));
      return {
        op: "barcodeInfo",
        barcodes: rows.map((r) => ({
          id: r.id,
          code: r.code,
          productId: r.productId,
          source: r.source,
          verifiedAt: r.verifiedAt ? new Date(r.verifiedAt).getTime() : null,
        })),
      };
    }
    case "latestSpools": {
      const rows = db
        .select({ id: spools.id, code: spools.code, status: spools.status, productId: spools.productId })
        .from(spools)
        .where(eq(spools.productId, op.productId))
        .all();
      return { op: "latestSpools", spools: rows };
    }
    case "catalogStatus": {
      const sources = getCatalogStatus(db).map((s) => ({
        source: s.source,
        label: s.label,
        license: s.license,
        version: s.version,
        importedAt: s.importedAt,
        checkedAt: s.checkedAt,
        itemCount: s.itemCount,
        gtinCount: s.gtinCount,
        lastError: s.lastError,
      }));
      return { op: "catalogStatus", sources, counts: getCatalogCounts(db) };
    }
    case "catalogRefresh": {
      const r = await refreshCatalogs(db, { force: op.force ?? true, fixtureDir: op.fixtureDir });
      return { op: "catalogRefresh", changed: r.changed, skipped: r.skipped, errors: r.errors, counts: r.counts };
    }
    case "productInfo": {
      const row = db
        .select({ p: products, brandName: brands.name })
        .from(products)
        .innerJoin(brands, eq(products.brandId, brands.id))
        .where(eq(products.id, op.productId))
        .get();
      if (!row) return { op: "productInfo", product: null };
      const p = row.p;
      return {
        op: "productInfo",
        product: {
          id: p.id,
          brandName: row.brandName,
          line: p.line,
          material: p.material,
          colorName: p.colorName,
          storeHex: p.storeHex,
          amsHex: p.amsHex,
          colorHexes: p.colorHexes,
          bambuColorCode: p.bambuColorCode,
          format: p.format,
          netWeightG: p.netWeightG,
          dataSource: p.dataSource,
          sourceRef: p.sourceRef,
          archivedAt: p.archivedAt ? p.archivedAt.getTime() : null,
        },
      };
    }
    case "brandInfo": {
      const b = db
        .select({ id: brands.id, name: brands.name, barcodePrefixes: brands.barcodePrefixes })
        .from(brands)
        .where(sql`${brands.name} = ${op.name} collate nocase`)
        .get();
      return { op: "brandInfo", brand: b ?? null };
    }
    case "dropBrandPrefixes": {
      const b = db.select().from(brands).where(sql`${brands.name} = ${op.name} collate nocase`).get();
      if (!b) return { op: "dropBrandPrefixes", barcodePrefixes: [] };
      const kept = b.barcodePrefixes.filter((p) => !op.prefixes.includes(p));
      db.update(brands).set({ barcodePrefixes: kept }).where(eq(brands.id, b.id)).run();
      return { op: "dropBrandPrefixes", barcodePrefixes: kept };
    }
    case "counts": {
      const s = db.select({ n: count() }).from(spools).get();
      const p = db.select({ n: count() }).from(products).get();
      return { op: "counts", spools: s?.n ?? 0, products: p?.n ?? 0 };
    }
    case "findProducts": {
      const rows = db
        .select({ id: products.id })
        .from(products)
        .innerJoin(brands, eq(products.brandId, brands.id))
        .where(
          and(
            sql`${brands.name} = ${op.brandName} collate nocase`,
            sql`${products.colorName} = ${op.colorName} collate nocase`,
            isNull(products.archivedAt),
          ),
        )
        .orderBy(asc(products.id))
        .all();
      return { op: "findProducts", productIds: rows.map((r) => r.id) };
    }
    case "labelPhotoInfo": {
      const calls = db
        .select({
          model: labelPhotoCalls.model,
          inputTokens: labelPhotoCalls.inputTokens,
          outputTokens: labelPhotoCalls.outputTokens,
          estCostCents: labelPhotoCalls.estCostCents,
          outcome: labelPhotoCalls.outcome,
          errorCode: labelPhotoCalls.errorCode,
        })
        .from(labelPhotoCalls)
        .orderBy(asc(labelPhotoCalls.id))
        .all();
      return { op: "labelPhotoInfo", calls, ...getLabelPhotoSettings(db) };
    }
    case "labelPhotoSpend": {
      logLabelPhotoCall(db, { model: "e2e-seed", inputTokens: 0, outputTokens: 0, estCostCents: op.cents, outcome: "ok" });
      return { op: "labelPhotoSpend" };
    }
    case "labelPhotoReset": {
      db.delete(labelPhotoCalls).run();
      setLabelPhotoSettings(db, { enabled: "on", capDollars: "50" });
      return { op: "labelPhotoReset" };
    }
    case "householdInfo": {
      const sessionCount = (memberId: number) =>
        db.select({ n: count() }).from(sessions).where(eq(sessions.memberId, memberId)).get()?.n ?? 0;
      const passkeyCount = (memberId: number) =>
        db.select({ n: count() }).from(webauthnCredentials).where(eq(webauthnCredentials.memberId, memberId)).get()?.n ?? 0;
      const deviceCount = (memberId: number) =>
        db.select({ n: count() }).from(knownDevices).where(eq(knownDevices.memberId, memberId)).get()?.n ?? 0;
      const members = db
        .select()
        .from(householdMembers)
        .orderBy(asc(householdMembers.id))
        .all()
        .map((m) => ({
          id: m.id,
          displayName: m.displayName,
          loginName: m.loginName,
          hasPassword: m.passwordHash !== null,
          removedAt: m.removedAt ? m.removedAt.getTime() : null,
          sessions: sessionCount(m.id),
          passkeys: passkeyCount(m.id),
          knownDevices: deviceCount(m.id),
        }));
      const invites = db
        .select()
        .from(householdInvites)
        .orderBy(asc(householdInvites.id))
        .all()
        .map((i) => ({
          id: i.id,
          displayName: i.displayName,
          expiresAt: i.expiresAt.getTime(),
          usedAt: i.usedAt ? i.usedAt.getTime() : null,
          usedByMemberId: i.usedByMemberId,
          revokedAt: i.revokedAt ? i.revokedAt.getTime() : null,
        }));
      return { op: "householdInfo", members, invites };
    }
    case "expireInvite": {
      // Test-only time travel: the invite rule (expires_at + 24 h) is the app's; this just moves it.
      const result = db
        .update(householdInvites)
        .set({ expiresAt: new Date(Date.now() - 60_000) })
        .where(and(eq(householdInvites.displayName, op.displayName), isNull(householdInvites.usedAt), isNull(householdInvites.revokedAt)))
        .run();
      return { op: "expireInvite", expired: result.changes };
    }
    case "spoolAttribution": {
      const spool = db
        .select({ id: spools.id, createdByMemberId: spools.createdByMemberId })
        .from(spools)
        .where(eq(spools.code, op.code))
        .get();
      if (!spool) throw new Error(`no spool ${op.code}`);
      const events = db
        .select({ kind: usageEvents.kind, createdByMemberId: usageEvents.createdByMemberId })
        .from(usageEvents)
        .where(eq(usageEvents.spoolId, spool.id))
        .orderBy(asc(usageEvents.id))
        .all();
      return { op: "spoolAttribution", createdByMemberId: spool.createdByMemberId, events };
    }
    case "spoolUsage": {
      const rows = db
        .select({ s: spools, locationName: locations.name })
        .from(spools)
        .leftJoin(locations, eq(spools.locationId, locations.id))
        .where(op.trayUuids?.length ? inArray(spools.bambuTrayUuid, op.trayUuids) : inArray(spools.code, op.codes ?? []))
        .all();
      return {
        op: "spoolUsage",
        spools: rows.map(({ s, locationName }) => ({
          id: s.id,
          code: s.code,
          status: s.status,
          remainingG: s.remainingG,
          remainingSource: s.remainingSource,
          locationName: locationName ?? null,
          bambuTrayUuid: s.bambuTrayUuid ?? null,
          events: db
            .select()
            .from(usageEvents)
            .where(eq(usageEvents.spoolId, s.id))
            .orderBy(asc(usageEvents.id))
            .all()
            .map((e) => ({
              kind: e.kind,
              gramsDelta: e.gramsDelta,
              remainingG: e.remainingG,
              printTaskId: e.printTaskId,
              note: e.note,
              byPrinter: e.byPrinter ?? null,
              occurredAt: e.occurredAt.getTime(),
              createdAt: e.createdAt.getTime(),
            })),
        })),
      };
    }
    case "syncAccount": {
      const a = db.select().from(printerSyncAccount).get();
      if (!a) return { op: "syncAccount", account: null };
      // Only how the token is stored is reported, never the token itself.
      const raw = JSON.stringify(a);
      return {
        op: "syncAccount",
        account: {
          email: a.email,
          uid: a.uid,
          tokenStoredEncrypted: /^v1\.[\w-]+\.[\w-]+\.[\w-]+$/.test(a.tokenCiphertext),
          tokenPlaintextFound: op.tokenMarker.length > 0 && raw.includes(op.tokenMarker),
          expiresAt: a.tokenExpiresAt,
          authState: a.authState,
        },
      };
    }
    case "printJobs": {
      const jobs = listPrintJobs(db, op.serial ? { serial: op.serial } : {});
      return {
        op: "printJobs",
        jobs: jobs.map((j) => ({
          id: j.id,
          serial: j.serial,
          taskId: j.taskId,
          status: j.status,
          result: j.result,
          lastPercent: j.lastPercent,
          reviewReason: j.reviewReason,
          planState: (j.planGramsJson as { state?: string } | null)?.state ?? null,
          runoutWarnedAt: j.runoutWarnedAt,
          usage: listPrintUsage(db, j.id).map((u) => ({
            unitIndex: u.unitIndex,
            trayIndex: u.trayIndex,
            spoolId: u.spoolId,
            grams: u.grams,
            factor: u.factor,
            status: u.status,
          })),
        })),
      };
    }
    case "syncPrompts": {
      const rows = db.select().from(printerSyncPrompts).where(eq(printerSyncPrompts.status, "open")).orderBy(asc(printerSyncPrompts.id)).all();
      return {
        op: "syncPrompts",
        prompts: rows.map((p) => ({ id: p.id, kind: p.kind, serial: p.serial, unitIndex: p.unitIndex, trayIndex: p.trayIndex })),
      };
    }
    case "statsHistory": {
      const now = new Date();
      const day = (monthOffset: number, d: number) => new Date(now.getFullYear(), now.getMonth() - op.monthsAgo + monthOffset, d, 12);
      const months = { purchase: monthKey(day(0, 1)), next: monthKey(day(1, 1)) };
      const productId =
        findProduct(db, { op: "product", brandName: op.brandName, line: null, material: op.material, colorName: op.colorName }) ??
        createProduct(db, { brandName: op.brandName, line: null, material: op.material, colorName: op.colorName, storeHex: op.storeHex, netWeightG: 1000 }).id;
      const existing = db.select().from(purchases).where(and(eq(purchases.vendor, "Stats e2e"), eq(purchases.orderNumber, op.orderNumber))).get();
      if (existing) return { op: "statsHistory", productId, months };
      const order = createPurchase(db, { vendor: "Stats e2e", orderNumber: op.orderNumber, orderedAt: day(0, 10), totalCents: 4500 });
      const [a] = createSpools(db, { productId, quantity: 1, status: "open", pricePaidCents: 2000, purchaseId: order.id }, day(0, 11));
      createSpools(db, { productId, quantity: 1, status: "sealed", pricePaidCents: 1000, purchaseId: order.id }, day(0, 11));
      recordPrintUsage(db, { spoolId: a.id, grams: 150, printTaskId: null, note: "e2e print", occurredAt: day(0, 12) }, day(0, 12), null);
      recordWeighIn(db, { spoolId: a.id, grossG: 880 + 200, emptySpoolG: 200 }, day(0, 14));
      recordPrintUsage(db, { spoolId: a.id, grams: 60, printTaskId: null, note: "e2e print", occurredAt: day(1, 5) }, day(1, 5), null);
      return { op: "statsHistory", productId, months };
    }
    case "usageHistory": {
      const day = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000);
      const [spool] = createSpools(db, { productId: op.productId, quantity: 1, status: "open" }, day(op.startDaysAgo));
      for (const [daysAgo, grams] of op.readings) setRemainingManually(db, { spoolId: spool.id, remainingG: grams }, day(daysAgo));
      return { op: "usageHistory", spool: { id: spool.id, code: spool.code } };
    }
    case "printHistory":
      return printHistory(db);
    case "willItFit":
      return willItFit(db);
    case "projectHistory":
      return projectHistory(db);
    case "project": {
      const found = db.select({ id: projects.id }).from(projects).where(eq(projects.name, op.name)).get();
      const id = found?.id ?? createProject(db, { name: op.name }, null).id;
      if (op.printJobIds.length) setPrintsProject(db, op.printJobIds, id, null);
      return { op: "project", projectId: id };
    }
    case "saleWatch": {
      if (op.staple !== undefined) setStaple(db, op.productId, op.staple, op.staple ? { minSealed: 1 } : undefined);
      if (op.reset) {
        db.delete(salePriceHistory).where(eq(salePriceHistory.productId, op.productId)).run();
        db.delete(saleWatches).where(eq(saleWatches.productId, op.productId)).run();
      }
      if (op.rewind) {
        const DAY = 86_400_000;
        db.update(saleWatches)
          .set({
            manualAt: null,
            readAt: sql`${saleWatches.readAt} - ${DAY}`,
            checkedAt: sql`${saleWatches.checkedAt} - ${DAY}`,
            nextCheckAt: sql`${saleWatches.nextCheckAt} - ${DAY}`,
          })
          .where(eq(saleWatches.productId, op.productId))
          .run();
      }
      const w = db.select().from(saleWatches).where(eq(saleWatches.productId, op.productId)).get();
      return {
        op: "saleWatch",
        watch: w ? { status: w.status, priceCents: w.priceCents, currency: w.currency, available: w.available, saleFromCents: w.saleFromCents, lowestCents: w.lowestCents } : null,
      };
    }
    case "printQueue":
      return printQueue(db, op.fill === true);
    case "printQueueFinish": {
      const at = Date.now();
      const job = db
        .insert(printerSyncPrintJobs)
        .values({ serial: QUEUE_SERIAL, subtaskName: op.name, status: "booked", result: "FINISH", startedAt: at - 3_600_000, endedAt: at, lastPercent: 100 })
        .returning()
        .get();
      return { op: "printQueueFinish", jobId: job.id };
    }
    case "snapshotInventory":
      fs.writeFileSync(op.file, JSON.stringify(exportBackup(db)));
      return { op: "snapshotInventory" };
    case "wipeInventory":
      wipeInventory(db);
      return { op: "wipeInventory" };
    case "restoreInventory":
      restoreBackup(db, parseBackup(JSON.parse(fs.readFileSync(op.file, "utf8"))));
      return { op: "restoreInventory" };
  }
}

const HISTORY_P1S = "01P00E2EHIST001";
const HISTORY_P2S = "22E00E2EHIST002";

function printHistory(db: Db): Extract<SeedResult, { op: "printHistory" }> {
  const HOUR = 3_600_000;
  const now = Date.now();
  const before = new Date(now - 3 * 24 * HOUR);
  const product = (o: Omit<Extract<SeedOp, { op: "product" }>, "op">) =>
    findProduct(db, { op: "product", ...o }) ??
    createProduct(db, { brandName: o.brandName, line: o.line ?? null, material: o.material, colorName: o.colorName, storeHex: o.storeHex ?? null, netWeightG: 1000 }).id;
  const white = product({ brandName: "Bambu Lab", line: "PLA Basic", material: "PLA", colorName: "History White", storeHex: "#F4F4F0" });
  const teal = product({ brandName: "Overture", line: null, material: "PETG", colorName: "History Teal", storeHex: "#11AA99" });
  const grey = product({ brandName: "Sunlu", line: null, material: "PLA", colorName: "History Grey", storeHex: "#808080" });

  const existing = db.select().from(printerSyncPrintJobs).where(eq(printerSyncPrintJobs.serial, HISTORY_P1S)).all();
  const order = db.select().from(purchases).where(and(eq(purchases.vendor, "History e2e"), eq(purchases.orderNumber, "HIST-1"))).get();
  if (existing.length && order) {
    const spoolOf = (productId: number) => {
      const r = db.select({ id: spools.id, code: spools.code }).from(spools).where(eq(spools.productId, productId)).orderBy(asc(spools.id)).get()!;
      return { id: r.id, code: r.code };
    };
    const all = db.select().from(printerSyncPrintJobs).where(inArray(printerSyncPrintJobs.serial, [HISTORY_P1S, HISTORY_P2S])).all();
    const byTask = (t: string) => all.find((j) => j.taskId === t)!.id;
    return {
      op: "printHistory",
      serials: { p1s: HISTORY_P1S, p2s: HISTORY_P2S },
      spools: { white: spoolOf(white), teal: spoolOf(teal), grey: spoolOf(grey) },
      jobs: { pod1: byTask("70000001"), pod2: byTask("70000003"), cjk: byTask("70000002"), running: byTask("70000004") },
    };
  }

  const p = createPurchase(db, { vendor: "History e2e", orderNumber: "HIST-1", orderedAt: before, totalCents: 4500 });
  const [w] = createSpools(db, { productId: white, quantity: 1, status: "open", pricePaidCents: 2000, purchaseId: p.id }, before);
  createSpools(db, { productId: white, quantity: 1, status: "sealed", pricePaidCents: 1000, purchaseId: p.id }, before);
  const [t] = createSpools(db, { productId: teal, quantity: 1, status: "open", pricePaidCents: 1500 }, before);
  const [g] = createSpools(db, { productId: grey, quantity: 1, status: "open", pricePaidCents: null }, before);

  const slot = (unit: number, tray: number, spoolId: number, type: string): PrintSnapshotSlot => ({
    unit, tray, flat: unit * 4 + tray, locationId: null, spoolId, trayUuid: null, filamentId: null, type, color: null, mapped: true,
  });
  const job = (v: { serial: string; taskId: string; name: string; startedAt: number; endedAt?: number; result?: "FINISH" | "FAILED"; lastPercent?: number; snapshot: PrintSnapshotSlot[]; running?: boolean }) =>
    db
      .insert(printerSyncPrintJobs)
      .values({
        serial: v.serial,
        taskId: v.taskId,
        subtaskName: v.name,
        status: v.running ? "running" : "awaiting_task",
        result: v.result ?? null,
        startedAt: v.startedAt,
        endedAt: v.endedAt ?? null,
        lastPercent: v.lastPercent ?? null,
        snapshot: v.snapshot,
      })
      .returning()
      .get();
  const book = (jobId: number, taskId: string, status: number, mapping: [number, number, string][]) =>
    bookPrintJob(db, jobId, { id: taskId, status, weightG: null, title: null, amsDetailMapping: mapping.map(([ams, weightG, filamentType]) => ({ ams, weightG, filamentId: null, filamentType })) }, now);

  const pod1 = job({ serial: HISTORY_P1S, taskId: "70000001", name: "Dry Pod Holder", startedAt: now - 5 * HOUR, endedAt: now - 3 * HOUR, result: "FINISH", snapshot: [slot(0, 0, w.id, "PLA"), slot(0, 1, t.id, "PETG")] });
  book(pod1.id, "70000001", 2, [[0, 100, "PLA"], [1, 40, "PETG"]]);
  const cjk = job({ serial: HISTORY_P2S, taskId: "70000002", name: "龙猫 摆件", startedAt: now - 8 * HOUR, endedAt: now - 7 * HOUR, result: "FAILED", lastPercent: 50, snapshot: [slot(0, 0, g.id, "PLA")] });
  book(cjk.id, "70000002", 3, [[0, 30, "PLA"]]);
  const pod2 = job({ serial: HISTORY_P2S, taskId: "70000003", name: "Dry Pod Holder ", startedAt: now - 30 * HOUR, endedAt: now - 29 * HOUR, result: "FINISH", snapshot: [slot(0, 1, w.id, "PLA")] });
  book(pod2.id, "70000003", 2, [[1, 20, "PLA"]]);
  const running = job({ serial: HISTORY_P1S, taskId: "70000004", name: "Cable clip", startedAt: now - 40 * 60_000, lastPercent: 35, snapshot: [{ ...slot(0, 1, t.id, "PETG"), activeFrom: now - 40 * 60_000 }], running: true });

  return {
    op: "printHistory",
    serials: { p1s: HISTORY_P1S, p2s: HISTORY_P2S },
    spools: { white: { id: w.id, code: w.code }, teal: { id: t.id, code: t.code }, grey: { id: g.id, code: g.code } },
    jobs: { pod1: pod1.id, pod2: pod2.id, cjk: cjk.id, running: running.id },
  };
}

const QUEUE_SERIAL = "01P00E2EQUEUE01";
const QUEUE_PRINTER = "Queue Bench";

function printQueue(db: Db, fill: boolean): Extract<SeedResult, { op: "printQueue" }> {
  const result = printQueueBase(db);
  if (fill) {
    addToQueue(db, { key: "queue bracket", times: 2 }, null);
    addToQueue(db, { key: "queue hook" }, null);
  }
  return result;
}

function printQueueBase(db: Db): Extract<SeedResult, { op: "printQueue" }> {
  const HOUR = 3_600_000;
  const now = Date.now();
  const before = new Date(now - 5 * 24 * HOUR);
  const product = (o: Omit<Extract<SeedOp, { op: "product" }>, "op">) =>
    findProduct(db, { op: "product", ...o }) ??
    createProduct(db, { brandName: o.brandName, line: o.line ?? null, material: o.material, colorName: o.colorName, storeHex: o.storeHex ?? null, netWeightG: 1000 }).id;
  const grey = product({ brandName: "Bambu Lab", line: "PLA Basic", material: "PLA", colorName: "Queue Grey", storeHex: "#8A8D8F" });
  const orange = product({ brandName: "Overture", line: null, material: "PETG", colorName: "Queue Orange", storeHex: "#F28C28" });

  // Reset: no queue item for these models, no open shopping item for these products.
  db.delete(printQueueItems).where(inArray(printQueueItems.modelKey, ["queue bracket", "queue hook"])).run();
  db.update(shoppingItems)
    .set({ doneAt: now, doneReason: "cleared", updatedAt: now })
    .where(and(isNull(shoppingItems.doneAt), eq(shoppingItems.source, "manual"), inArray(shoppingItems.productId, [grey, orange])))
    .run();

  const seeded = db.select().from(printerSyncPrintJobs).where(and(eq(printerSyncPrintJobs.serial, QUEUE_SERIAL), inArray(printerSyncPrintJobs.taskId, ["72000001", "72000002"]))).orderBy(asc(printerSyncPrintJobs.taskId)).all();
  const firstSpool = (productId: number, status: "sealed" | "loaded") => {
    const r = db.select({ id: spools.id, code: spools.code }).from(spools).where(and(eq(spools.productId, productId), eq(spools.status, status))).orderBy(asc(spools.id)).get()!;
    return { id: r.id, code: r.code };
  };
  if (seeded.length === 2) {
    // After a wipe and restore (the sample-data spec) the booking lines lost their spool: re-tie them.
    for (const job of seeded) {
      for (const line of db.select().from(printerSyncPrintUsage).where(and(eq(printerSyncPrintUsage.jobId, job.id), isNull(printerSyncPrintUsage.spoolId))).all()) {
        const snap = job.snapshot.find((s) => s.unit === line.unitIndex && s.tray === line.trayIndex);
        if (snap?.spoolId) db.update(printerSyncPrintUsage).set({ spoolId: snap.spoolId }).where(eq(printerSyncPrintUsage.id, line.id)).run();
      }
    }
    return { op: "printQueue", printerName: QUEUE_PRINTER, jobs: { bracket: seeded[0].id, hook: seeded[1].id }, spools: { grey: firstSpool(grey, "loaded"), orange: firstSpool(orange, "sealed") } };
  }

  // The spools the prints used hold just what they will book (100 + 20 g grey, 50 g orange), so
  // marking them empty afterwards records no extra use (Stats' most-used colors stay as they were).
  const [usedGrey] = createSpools(db, { productId: grey, quantity: 1, status: "open", remainingG: 120 }, before);
  const [usedOrange] = createSpools(db, { productId: orange, quantity: 1, status: "open", remainingG: 50 }, before);
  const bench = createPrinter(db, { name: QUEUE_PRINTER, model: "other" });
  const { slots } = addAmsUnit(db, { printerId: bench.id, kind: "ams_lite" });
  const [lg] = createSpools(db, { productId: grey, quantity: 1, status: "open", remainingG: 120 }, before);
  moveSpool(db, lg.id, slots[0]!.id, before);
  const [so] = createSpools(db, { productId: orange, quantity: 1, status: "sealed" }, before);
  const snapshot: PrintSnapshotSlot[] = [
    { unit: 0, tray: 0, flat: 0, locationId: null, spoolId: usedGrey.id, trayUuid: null, filamentId: null, type: "PLA", color: null, mapped: true },
    { unit: 0, tray: 1, flat: 1, locationId: null, spoolId: usedOrange.id, trayUuid: null, filamentId: null, type: "PETG", color: null, mapped: true },
  ];
  const bracket = db
    .insert(printerSyncPrintJobs)
    .values({ serial: QUEUE_SERIAL, taskId: "72000001", subtaskName: "Queue Bracket", status: "awaiting_task", result: "FINISH", startedAt: now - 4 * 24 * HOUR, endedAt: now - 4 * 24 * HOUR + HOUR, lastPercent: 100, snapshot })
    .returning()
    .get();
  bookPrintJob(db, bracket.id, { id: "72000001", status: 2, weightG: null, title: null, amsDetailMapping: [{ ams: 0, weightG: 100, filamentId: null, filamentType: "PLA" }, { ams: 1, weightG: 50, filamentId: null, filamentType: "PETG" }] }, now);
  const hook = db
    .insert(printerSyncPrintJobs)
    .values({ serial: QUEUE_SERIAL, taskId: "72000002", subtaskName: "Queue Hook", status: "awaiting_task", result: "FAILED", startedAt: now - 3 * 24 * HOUR, endedAt: now - 3 * 24 * HOUR + HOUR, lastPercent: 30, snapshot: snapshot.slice(0, 1) })
    .returning()
    .get();
  bookPrintJob(db, hook.id, { id: "72000002", status: 3, weightG: null, title: null, amsDetailMapping: [{ ams: 0, weightG: 20, filamentId: null, filamentType: "PLA" }] }, now);
  // The spools those prints used are finished: the stock is only the loaded grey (120 g) and the sealed orange (1,000 g).
  changeSpoolStatus(db, usedGrey.id, "empty", new Date(now - HOUR));
  changeSpoolStatus(db, usedOrange.id, "empty", new Date(now - HOUR));
  return { op: "printQueue", printerName: QUEUE_PRINTER, jobs: { bracket: bracket.id, hook: hook.id }, spools: { grey: { id: lg.id, code: lg.code }, orange: { id: so.id, code: so.code } } };
}

const FIT_SERIAL = "01P00E2EFIT0001";
const FIT_PRINTER = "Fit Bench";

function willItFit(db: Db): Extract<SeedResult, { op: "willItFit" }> {
  const HOUR = 3_600_000;
  const now = Date.now();
  const before = new Date(now - 5 * 24 * HOUR);
  const product = (o: Omit<Extract<SeedOp, { op: "product" }>, "op">) =>
    findProduct(db, { op: "product", ...o }) ??
    createProduct(db, { brandName: o.brandName, line: o.line ?? null, material: o.material, colorName: o.colorName, storeHex: o.storeHex ?? null, netWeightG: 1000 }).id;
  const white = product({ brandName: "Bambu Lab", line: "PLA Basic", material: "PLA", colorName: "Fit White", storeHex: "#FAFAFA" });
  const sunluWhite = product({ brandName: "Sunlu", line: null, material: "PLA", colorName: "Fit White", storeHex: "#F2F2F2" });
  const teal = product({ brandName: "Overture", line: null, material: "PETG", colorName: "Fit Teal", storeHex: "#119988" });
  const firstSpool = (productId: number, status: "open" | "sealed" | "loaded") => {
    const r = db
      .select({ id: spools.id, code: spools.code })
      .from(spools)
      .where(and(eq(spools.productId, productId), eq(spools.status, status)))
      .orderBy(asc(spools.id))
      .get()!;
    return { id: r.id, code: r.code };
  };

  const existing = db.select().from(printerSyncPrintJobs).where(eq(printerSyncPrintJobs.serial, FIT_SERIAL)).orderBy(asc(printerSyncPrintJobs.startedAt)).all();
  if (existing.length === 4) {
    const [old, reference, never, failed] = existing;
    // A spec that wipes and restores the inventory in between (sample data) sets the booking
    // lines' spool to null (ON DELETE SET NULL); the restore reuses the spool ids, so re-tie each
    // line to the spool its print's start snapshot names.
    for (const job of existing) {
      const lines = db
        .select()
        .from(printerSyncPrintUsage)
        .where(and(eq(printerSyncPrintUsage.jobId, job.id), isNull(printerSyncPrintUsage.spoolId)))
        .all();
      for (const line of lines) {
        const snap = job.snapshot.find((s) => s.unit === line.unitIndex && s.tray === line.trayIndex);
        if (snap?.spoolId) db.update(printerSyncPrintUsage).set({ spoolId: snap.spoolId }).where(eq(printerSyncPrintUsage.id, line.id)).run();
      }
    }
    return {
      op: "willItFit",
      printerName: FIT_PRINTER,
      jobs: { old: old.id, reference: reference.id, failed: failed.id, never: never.id },
      spools: { loadedWhite: firstSpool(sunluWhite, "loaded"), loadedTeal: firstSpool(teal, "loaded"), shelfTeal: firstSpool(teal, "sealed") },
    };
  }

  const [w] = createSpools(db, { productId: white, quantity: 1, status: "open" }, before);
  const [usedTeal] = createSpools(db, { productId: teal, quantity: 1, status: "open" }, before);
  const bench = createPrinter(db, { name: FIT_PRINTER, model: "other" });
  const { slots } = addAmsUnit(db, { printerId: bench.id, kind: "ams_lite" });
  const [lw] = createSpools(db, { productId: sunluWhite, quantity: 1, status: "open" }, before);
  setRemainingManually(db, { spoolId: lw.id, remainingG: 300 }, before);
  const [lt] = createSpools(db, { productId: teal, quantity: 1, status: "open" }, before);
  setRemainingManually(db, { spoolId: lt.id, remainingG: 20 }, before);
  moveSpool(db, lw.id, slots[0]!.id, before);
  moveSpool(db, lt.id, slots[1]!.id, before);
  const shelf = createLocation(db, { name: "Fit Shelf", type: "shelf" });
  const [st] = createSpools(db, { productId: teal, quantity: 1, status: "sealed", locationId: shelf.id }, before);

  const slot = (unit: number, tray: number, spoolId: number, type: string): PrintSnapshotSlot => ({
    unit, tray, flat: unit * 4 + tray, locationId: null, spoolId, trayUuid: null, filamentId: null, type, color: null, mapped: true,
  });
  const job = (v: { taskId: string; name: string; startedAt: number; result: "FINISH" | "FAILED"; snapshot: PrintSnapshotSlot[] }) =>
    db
      .insert(printerSyncPrintJobs)
      .values({ serial: FIT_SERIAL, taskId: v.taskId, subtaskName: v.name, status: "awaiting_task", result: v.result, startedAt: v.startedAt, endedAt: v.startedAt + HOUR, lastPercent: v.result === "FAILED" ? 20 : 100, snapshot: v.snapshot })
      .returning()
      .get();
  const book = (jobId: number, taskId: string, status: number, mapping: [number, number, string][]) =>
    bookPrintJob(db, jobId, { id: taskId, status, weightG: null, title: null, amsDetailMapping: mapping.map(([ams, weightG, filamentType]) => ({ ams, weightG, filamentId: null, filamentType })) }, now);

  const old = job({ taskId: "71000001", name: "Fit Bracket", startedAt: now - 4 * 24 * HOUR, result: "FINISH", snapshot: [slot(0, 0, w.id, "PLA")] });
  book(old.id, "71000001", 2, [[0, 50, "PLA"]]);
  const reference = job({ taskId: "71000002", name: "Fit Bracket", startedAt: now - 3 * 24 * HOUR, result: "FINISH", snapshot: [slot(0, 0, w.id, "PLA"), slot(0, 1, usedTeal.id, "PETG")] });
  book(reference.id, "71000002", 2, [[0, 100, "PLA"], [1, 40, "PETG"]]);
  const never = job({ taskId: "71000003", name: "Fit Never Done", startedAt: now - 2 * 24 * HOUR, result: "FAILED", snapshot: [slot(0, 0, w.id, "PLA")] });
  book(never.id, "71000003", 3, [[0, 30, "PLA"]]);
  const failed = job({ taskId: "71000004", name: "Fit Bracket", startedAt: now - 1 * 24 * HOUR, result: "FAILED", snapshot: [slot(0, 0, w.id, "PLA")] });
  book(failed.id, "71000004", 3, [[0, 100, "PLA"]]);

  return {
    op: "willItFit",
    printerName: FIT_PRINTER,
    jobs: { old: old.id, reference: reference.id, failed: failed.id, never: never.id },
    spools: { loadedWhite: { id: lw.id, code: lw.code }, loadedTeal: { id: lt.id, code: lt.code }, shelfTeal: { id: st.id, code: st.code } },
  };
}

const PROJECT_SERIAL = "01P00E2EPROJ001";

function projectHistory(db: Db): Extract<SeedResult, { op: "projectHistory" }> {
  const HOUR = 3_600_000;
  const now = Date.now();
  const before = new Date(now - 4 * 24 * HOUR);
  const existing = db.select().from(printerSyncPrintJobs).where(eq(printerSyncPrintJobs.serial, PROJECT_SERIAL)).all();
  if (existing.length === 4) {
    // A spec that wipes and restores the inventory in between (sample data) sets the booking lines'
    // spool to null (ON DELETE SET NULL); the restore reuses the spool ids, so re-tie each line to
    // the spool its print's start snapshot names.
    for (const job of existing) {
      const lines = db.select().from(printerSyncPrintUsage).where(and(eq(printerSyncPrintUsage.jobId, job.id), isNull(printerSyncPrintUsage.spoolId))).all();
      for (const line of lines) {
        const snap = job.snapshot.find((s) => s.unit === line.unitIndex && s.tray === line.trayIndex);
        if (snap?.spoolId) db.update(printerSyncPrintUsage).set({ spoolId: snap.spoolId }).where(eq(printerSyncPrintUsage.id, line.id)).run();
      }
    }
    const byTask = (t: string) => existing.find((j) => j.taskId === t)!.id;
    return { op: "projectHistory", jobs: { bracket: byTask("72000001"), failed: byTask("72000002"), cap: byTask("72000003"), running: byTask("72000004") } };
  }

  const product = (o: Omit<Extract<SeedOp, { op: "product" }>, "op">) =>
    findProduct(db, { op: "product", ...o }) ??
    createProduct(db, { brandName: o.brandName, line: o.line ?? null, material: o.material, colorName: o.colorName, storeHex: o.storeHex ?? null, netWeightG: 1000 }).id;
  const oak = product({ brandName: "Bambu Lab", line: "PLA Basic", material: "PLA", colorName: "Project Oak", storeHex: "#8B5A2B" });
  const slate = product({ brandName: "Sunlu", line: null, material: "PETG", colorName: "Project Slate", storeHex: "#5A6470" });
  const fog = product({ brandName: "Elegoo", line: null, material: "PLA", colorName: "Project Fog", storeHex: "#C8CCD0" });
  const order = createPurchase(db, { vendor: "Projects e2e", orderNumber: "PROJ-1", orderedAt: before, totalCents: 2000 });
  const [o] = createSpools(db, { productId: oak, quantity: 1, status: "open", pricePaidCents: 2000, purchaseId: order.id }, before);
  const [s] = createSpools(db, { productId: slate, quantity: 1, status: "open", pricePaidCents: 1500 }, before);
  const [f] = createSpools(db, { productId: fog, quantity: 1, status: "open", pricePaidCents: null }, before);

  const slot = (unit: number, tray: number, spoolId: number, type: string): PrintSnapshotSlot => ({
    unit, tray, flat: unit * 4 + tray, locationId: null, spoolId, trayUuid: null, filamentId: null, type, color: null, mapped: true,
  });
  const job = (v: { taskId: string; name: string; startedAt: number; endedAt?: number; result?: "FINISH" | "FAILED"; lastPercent?: number; snapshot: PrintSnapshotSlot[]; running?: boolean }) =>
    db
      .insert(printerSyncPrintJobs)
      .values({
        serial: PROJECT_SERIAL,
        taskId: v.taskId,
        subtaskName: v.name,
        status: v.running ? "running" : "awaiting_task",
        result: v.result ?? null,
        startedAt: v.startedAt,
        endedAt: v.endedAt ?? null,
        lastPercent: v.lastPercent ?? null,
        snapshot: v.snapshot,
      })
      .returning()
      .get();
  const book = (jobId: number, taskId: string, status: number, mapping: [number, number, string][]) =>
    bookPrintJob(db, jobId, { id: taskId, status, weightG: null, title: null, amsDetailMapping: mapping.map(([ams, weightG, filamentType]) => ({ ams, weightG, filamentId: null, filamentType })) }, now);

  const bracket = job({ taskId: "72000001", name: "Shelf bracket", startedAt: now - 30 * HOUR, endedAt: now - 28 * HOUR, result: "FINISH", snapshot: [slot(0, 0, o.id, "PLA"), slot(0, 1, s.id, "PETG")] });
  book(bracket.id, "72000001", 2, [[0, 100, "PLA"], [1, 40, "PETG"]]);
  const failed = job({ taskId: "72000002", name: "Shelf bracket", startedAt: now - 26 * HOUR, endedAt: now - 25 * HOUR, result: "FAILED", lastPercent: 50, snapshot: [slot(0, 2, f.id, "PLA")] });
  book(failed.id, "72000002", 3, [[2, 30, "PLA"]]);
  const cap = job({ taskId: "72000003", name: "Shelf end cap", startedAt: now - 24 * HOUR, endedAt: now - 23 * HOUR, result: "FINISH", snapshot: [slot(0, 0, o.id, "PLA")] });
  book(cap.id, "72000003", 2, [[0, 20, "PLA"]]);
  const running = job({ taskId: "72000004", name: "Shelf peg", startedAt: now - 20 * 60_000, lastPercent: 10, snapshot: [{ ...slot(0, 0, o.id, "PLA"), activeFrom: now - 20 * 60_000 }], running: true });
  return { op: "projectHistory", jobs: { bracket: bracket.id, failed: failed.id, cap: cap.id, running: running.id } };
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  process.exit(1);
});
