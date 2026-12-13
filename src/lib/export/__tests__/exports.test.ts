import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { printers } from "@/db/schema/inventory";
import { printerSyncDevices, printerSyncPrintJobs, type PrintSnapshotSlot } from "@/db/schema/printer-sync";
import { nameTranslations } from "@/db/schema/translations";
import { createBrand } from "@/lib/inventory/brands";
import { createLocation } from "@/lib/inventory/locations";
import { createProduct } from "@/lib/inventory/products";
import { createPurchase } from "@/lib/inventory/purchases";
import { createSpools, recordWeighIn } from "@/lib/inventory/spools";
import { bookPrintJob } from "@/lib/printer-sync/usage";
import { CSV_BOM } from "../csv";
import { PRINTS_CSV_HEADER, PURCHASES_CSV_HEADER, printsCsv, purchasesCsv, SPOOLS_CSV_HEADER, spoolsCsv, USAGE_CSV_HEADER, usageCsv } from "../service";

/** Minimal RFC 4180 parser for round-trip checks. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r" && text[i + 1] === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      i++;
    } else field += ch;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function record(header: readonly string[], row: string[]): Record<string, string> {
  return Object.fromEntries(header.map((h, i) => [h, row[i]]));
}

const P1 = "01P00A000000001";

describe("exports", () => {
  let t: TestDb;
  beforeEach(() => {
    t = openTestDb();
  });
  afterEach(() => t.close());

  it("spoolsCsv: header, one row per spool (archived too), escaped values round-trip", () => {
    const brand = createBrand(t.db, { name: "Acme, Inc." });
    const product = createProduct(t.db, { brandId: brand.id, material: "PLA", colorName: '=cmd|"/c calc"!A1', netWeightG: 1000, storeHex: "#00AE42" });
    const shelf = createLocation(t.db, { name: "Shelf", type: "shelf" });
    const purchase = createPurchase(t.db, { vendor: "Store", orderNumber: "-123" });
    createSpools(t.db, { productId: product.id, pricePaidCents: 2490, purchaseId: purchase.id, locationId: shelf.id, notes: 'multi\nline "note"' });
    createSpools(t.db, { productId: product.id, status: "open", fill: "half" });

    const text = spoolsCsv(t.db);
    expect(text.startsWith(CSV_BOM)).toBe(true);
    const rows = parseCsv(text.slice(1));
    expect(rows[0]).toEqual([...SPOOLS_CSV_HEADER]);
    expect(rows).toHaveLength(3);
    expect(record(SPOOLS_CSV_HEADER, rows[1])).toMatchObject({
      code: "S-0001",
      status: "sealed",
      brand: "Acme, Inc.",
      color_name: `'=cmd|"/c calc"!A1`,
      hex: "#00AE42",
      initial_net_g: "1000",
      remaining_g: "1000",
      percent_remaining: "100",
      location: "Shelf",
      vendor: "Store",
      order_number: "'-123",
      price_paid: "24.90",
      currency: "USD",
      notes: 'multi\nline "note"',
      archived: "no",
    });
    expect(rows[2][SPOOLS_CSV_HEADER.indexOf("remaining_g")]).toBe("500");
    expect(rows[2][SPOOLS_CSV_HEADER.indexOf("price_paid")]).toBe("");
  });

  it("purchasesCsv: totals as decimals, items and linked spool codes", () => {
    const brand = createBrand(t.db, { name: "Bambu Lab" });
    const product = createProduct(t.db, { brandId: brand.id, material: "PLA", colorName: "Black", netWeightG: 1000 });
    const purchase = createPurchase(t.db, { vendor: "Bambu Lab store", shippingCents: 499, notes: "gift, wrapped" });
    createSpools(t.db, { productId: product.id, quantity: 2, pricePaidCents: 1999, purchaseId: purchase.id });
    const rows = parseCsv(purchasesCsv(t.db).slice(1));
    expect(rows[0]).toEqual([...PURCHASES_CSV_HEADER]);
    expect(record(PURCHASES_CSV_HEADER, rows[1])).toMatchObject({
      vendor: "Bambu Lab store",
      status: "ordered",
      items: "2 x Bambu Lab PLA Black",
      shipping: "4.99",
      tax: "0.00",
      subtotal: "",
      total: "44.97",
      currency: "USD",
      spool_count: "2",
      spool_codes: "S-0001 S-0002",
      notes: "gift, wrapped",
    });
  });

  it("printsCsv and usageCsv: names, English title, result, grams, cost and spools used", () => {
    const { db } = t;
    const brand = createBrand(db, { name: "Sunlu" });
    const product = createProduct(db, { brandId: brand.id, material: "PLA", colorName: "Grey", netWeightG: 1000 });
    const [a] = createSpools(db, { productId: product.id, status: "open", pricePaidCents: 2000 }, new Date(2026, 4, 1));
    db.insert(printerSyncDevices).values({ serial: P1, name: "P1S", productName: "P1S" }).run();
    db.insert(printers).values({ name: "Workshop", model: "P1S", cloudDeviceId: P1 }).run();
    db.insert(nameTranslations).values({ source: "龙猫", english: "Totoro", model: "m", createdAt: 1, updatedAt: 1 }).run();
    const slot: PrintSnapshotSlot = { unit: 0, tray: 0, flat: 0, locationId: null, spoolId: a.id, trayUuid: null, filamentId: null, type: "PLA", color: "FFFFFFFF", mapped: true };
    const start = new Date(2026, 5, 1, 9).getTime();
    const j = db
      .insert(printerSyncPrintJobs)
      .values({ serial: P1, taskId: "1", subtaskName: "龙猫", status: "awaiting_task", startedAt: start, endedAt: start + 90 * 60_000, result: "FINISH", snapshot: [slot] })
      .returning()
      .get();
    bookPrintJob(db, j.id, { id: "9001", status: 2, weightG: null, title: null, amsDetailMapping: [{ ams: 0, weightG: 100, filamentId: null, filamentType: "PLA" }] }, start + 100 * 60_000);
    recordWeighIn(db, { spoolId: a.id, grossG: 1100, emptySpoolG: 200 }, new Date(2026, 5, 2));

    const prints = parseCsv(printsCsv(db).slice(1));
    expect(prints[0]).toEqual([...PRINTS_CSV_HEADER]);
    expect(prints).toHaveLength(2);
    expect(record(PRINTS_CSV_HEADER, prints[1])).toMatchObject({
      started_at: "2026-06-01 09:00:00",
      ended_at: "2026-06-01 10:30:00",
      printer: "Workshop",
      name: "龙猫",
      english_title: "Totoro",
      result: "finished",
      duration_min: "90",
      grams_total: "100",
      filament_cost: "2.00",
      cost_currency: "USD",
      spools_used: "S-0001 100 g",
    });

    const usage = parseCsv(usageCsv(db).slice(1));
    expect(usage[0]).toEqual([...USAGE_CSV_HEADER]);
    const events = usage.slice(1).map((r) => record(USAGE_CSV_HEADER, r));
    expect(events[0]).toMatchObject({ spool: "S-0001", kind: "weigh_in", by: "owner" });
    expect(events.some((k) => k.kind === "manual" && k.grams_change === "-100")).toBe(true);
  });
});
