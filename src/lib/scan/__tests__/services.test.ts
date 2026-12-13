import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { barcodes, brands, locations, purchases, spools } from "@/db/schema/inventory";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { createBrand } from "@/lib/inventory/brands";
import { InventoryError } from "@/lib/inventory/errors";
import { addAmsUnit, createLocation, createPrinter } from "@/lib/inventory/locations";
import { archiveProduct, createProduct } from "@/lib/inventory/products";
import { createPurchase } from "@/lib/inventory/purchases";
import { rememberStickyDefaults } from "@/lib/inventory/settings";
import { createSpools } from "@/lib/inventory/spools";
import { bambuBrand, bambuJadeWhite, polymakerTeal } from "@/lib/inventory/__tests__/fixtures";
import {
  barcodeCountsBySource,
  confirmBarcode,
  deleteBarcode,
  learnBarcode,
  listBarcodes,
  tryLearnBarcode,
  updateBarcode,
} from "../barcodes";
import { gtinCheckDigit } from "../gtin";
import { markOrderedSpoolsReceived } from "../receive";
import { resolveScan, type ScanResolution } from "../resolve";

const opts = { appOrigin: "https://spoolroom.my.test" };

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
});
afterEach(() => t.close());

function expectInventoryError(fn: () => unknown, code: InventoryError["code"], field?: string): InventoryError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(InventoryError);
    const err = e as InventoryError;
    expect(err.code).toBe(code);
    if (field !== undefined) expect(err.field).toBe(field);
    return err;
  }
  throw new Error("expected an InventoryError");
}

/** A valid UPC-A from 11 digits (check digit appended). */
function upc(body11: string): string {
  return body11 + gtinCheckDigit(body11);
}

function expectKind<K extends ScanResolution["kind"]>(r: ScanResolution, kind: K): Extract<ScanResolution, { kind: K }> {
  expect(r.kind).toBe(kind);
  return r as Extract<ScanResolution, { kind: K }>;
}

const T0 = new Date("2026-12-01T12:00:00Z");
const T1 = new Date("2026-12-05T12:00:00Z");
const T2 = new Date("2026-12-10T12:00:00Z");

// ---------------------------------------------------------------------------

describe("resolveScan: labels and non-products", () => {
  it("opens a spool from its label, and reports an unknown label code", () => {
    const { product } = polymakerTeal(t.db);
    const [spool] = createSpools(t.db, { productId: product.id });
    const r = expectKind(resolveScan(t.db, `HTTPS://SPOOLROOM.MY.TEST/S/${spool.code}`, "qr_code", opts), "spool");
    expect(r.spool).toMatchObject({ id: spool.id, code: spool.code, brandName: "Polymaker" });
    expect(expectKind(resolveScan(t.db, "s1", undefined, opts), "spool").spool.id).toBe(spool.id);
    expect(resolveScan(t.db, "https://spoolroom.my.test/s/S-0999", "qr_code", opts)).toEqual({
      kind: "spool_not_found",
      code: "S-0999",
    });
  });

  it("falls back to a product code for a loosely spelled spool code with no such spool", () => {
    const { product } = polymakerTeal(t.db);
    const [spool] = createSpools(t.db, { productId: product.id });
    // "S12345" typed (or from a QR token): no spool S-12345, so it is a learnable vendor code.
    const unknown = expectKind(resolveScan(t.db, "S12345", undefined, opts), "unknown");
    expect(unknown.code).toBe("S12345");
    learnBarcode(t.db, { raw: "S12345", productId: product.id, source: "manual" });
    expect(expectKind(resolveScan(t.db, "S12345", undefined, opts), "known").product.id).toBe(product.id);
    // An existing spool still wins for typed input; the strict spelling never falls back.
    expect(expectKind(resolveScan(t.db, "s1", undefined, opts), "spool").spool.id).toBe(spool.id);
    expect(resolveScan(t.db, "S-0999", undefined, opts)).toEqual({ kind: "spool_not_found", code: "S-0999" });
  });

  it("keyboard-wedge input only takes the strict S-0042 as a spool code", () => {
    const { product } = polymakerTeal(t.db);
    const [spool] = createSpools(t.db, { productId: product.id });
    const wedge = { ...opts, strictSpoolCodes: true };
    expect(expectKind(resolveScan(t.db, "S1", undefined, wedge), "unknown").code).toBe("S1");
    expect(expectKind(resolveScan(t.db, spool.code, undefined, wedge), "spool").spool.id).toBe(spool.id);
  });

  it("never treats URLs or prose as products", () => {
    expect(resolveScan(t.db, "https://evil.example/s/S-0001", "qr_code", opts)).toEqual({
      kind: "not_a_product",
      type: "url",
      value: "https://evil.example/s/S-0001",
    });
    expect(resolveScan(t.db, "Thank you for shopping", "qr_code", opts)).toEqual({
      kind: "not_a_product",
      type: "text",
      value: "Thank you for shopping",
    });
  });

  it("refuses blank and over-long input", () => {
    expectInventoryError(() => resolveScan(t.db, "  ", undefined, opts), "invalid", "raw");
    expectInventoryError(() => resolveScan(t.db, "1".repeat(513), undefined, opts), "invalid", "raw");
  });
});

describe("resolveScan: unknown codes", () => {
  it("guesses a non-Bambu brand from its prefix and suggests its most recently used products", () => {
    // Inland's prefix is written against the 12-digit UPC-A form; no Bambu involved.
    const inland = createBrand(t.db, { name: "Inland", barcodePrefixes: ["850012"] });
    createBrand(t.db, { name: "Other", barcodePrefixes: ["850"] }); // shorter prefix loses
    const black = createProduct(t.db, { brandId: inland.id, material: "PLA", colorName: "Black", netWeightG: 1000 });
    const white = createProduct(t.db, { brandId: inland.id, material: "PLA", colorName: "White", netWeightG: 1000 });
    const grey = createProduct(t.db, { brandId: inland.id, material: "PETG", colorName: "Grey", netWeightG: 1000 });
    const gone = createProduct(t.db, { brandId: inland.id, material: "PLA", colorName: "Gone", netWeightG: 1000 });
    archiveProduct(t.db, gone.id);
    createSpools(t.db, { productId: black.id }, T0);
    createSpools(t.db, { productId: white.id }, T1);

    const code = upc("85001234567");
    const r = expectKind(resolveScan(t.db, code, "upc_a", opts), "unknown");
    expect(r).toMatchObject({
      code: `0${code}`,
      display: code,
      symbology: "upca",
      invalidCheckDigit: false,
      brandGuess: { id: inland.id, name: "Inland" },
    });
    // White (used last) first, then Black, then Grey (never used); archived products left out.
    expect(r.suggestions.map((s) => s.id)).toEqual([white.id, black.id, grey.id]);
    expect(r.suggestions[0]).toMatchObject({ label: "Inland PLA White", brandName: "Inland" });

    // The same box read as EAN-13 guesses the same brand.
    expect(expectKind(resolveScan(t.db, `0${code}`, "ean_13", opts), "unknown").brandGuess?.id).toBe(inland.id);
  });

  it("guesses Bambu Lab from its 13-digit prefix like any other brand", () => {
    const bambu = bambuBrand(t.db);
    const code = "6975337" + "12345";
    const full = code + gtinCheckDigit(code);
    const r = expectKind(resolveScan(t.db, full, "ean_13", opts), "unknown");
    expect(r.brandGuess).toEqual({ id: bambu.id, name: "Bambu Lab" });
    expect(r.symbology).toBe("ean13");
  });

  it("has no guess for a code no brand claims, an archived brand, or a raw Code 128", () => {
    const b = createBrand(t.db, { name: "Sunlu", barcodePrefixes: ["694"] });
    const code = upc("12345678901");
    expect(expectKind(resolveScan(t.db, code, "upc_a", opts), "unknown")).toMatchObject({ brandGuess: null, suggestions: [] });
    expect(expectKind(resolveScan(t.db, "SUN-PLA-01", "code_128", opts), "unknown")).toMatchObject({
      code: "SUN-PLA-01",
      symbology: "code128",
      brandGuess: null,
    });
    t.db.update(brands).set({ archivedAt: T0 }).where(eq(brands.id, b.id)).run();
    const sunlu = "694" + "123456789";
    expect(expectKind(resolveScan(t.db, sunlu + gtinCheckDigit(sunlu), "ean_13", opts), "unknown").brandGuess).toBeNull();
  });

  it("flags a bad check digit", () => {
    const r = expectKind(resolveScan(t.db, "4006381333932", "ean_13", opts), "unknown");
    expect(r).toMatchObject({ invalidCheckDigit: true, code: "4006381333932", symbology: "other" });
  });
});


describe("resolveScan: known codes", () => {
  it("learns a third-party UPC-A, then finds it scanned as EAN-13 on another device", () => {
    const { product } = polymakerTeal(t.db);
    const code = upc("63212345678");
    const learned = learnBarcode(t.db, { raw: code, format: "upc_a", productId: product.id }, T0);
    expect(learned).toMatchObject({ code: `0${code}`, symbology: "upca", source: "learned", productId: product.id });
    expect(learned.verifiedAt).toEqual(T0);

    const r = expectKind(resolveScan(t.db, `0${code}`, "ean_13", opts, T1), "known");
    expect(r.product).toMatchObject({ id: product.id, brand: { name: "Polymaker" }, label: "Polymaker PLA Teal", archived: false });
    expect(r.barcode.id).toBe(learned.id);
    expect(r.barcode.lastSeenAt).toEqual(T1);
    expect(r.needsConfirmation).toBe(false);
    expect(r.display).toBe(code);
    // Typed with spaces on a desktop: same row.
    expect(expectKind(resolveScan(t.db, `${code.slice(0, 1)} ${code.slice(1, 6)} ${code.slice(6)}`, undefined, opts), "known").barcode.id).toBe(learned.id);
  });

  it("matches an older row that stored a UPC-A as 12 digits", () => {
    const { product } = polymakerTeal(t.db);
    const code = upc("63299999999");
    const old = t.db.insert(barcodes).values({ code, symbology: "upca", productId: product.id, source: "learned" }).returning().get();
    expect(expectKind(resolveScan(t.db, `0${code}`, "ean_13", opts), "known").barcode.id).toBe(old.id);
    expect(expectKind(resolveScan(t.db, code, "upc_a", opts), "known").barcode.id).toBe(old.id);
  });

  it("matches a raw Code 128 and a QR token from a third-party box", () => {
    const { product } = polymakerTeal(t.db);
    learnBarcode(t.db, { raw: "PM70912-TEAL", format: "code_128", productId: product.id });
    expect(expectKind(resolveScan(t.db, "PM70912-TEAL", "code_128", opts), "known").product.id).toBe(product.id);
    learnBarcode(t.db, { raw: "PMQR123", format: "qr_code", productId: product.id });
    expect(expectKind(resolveScan(t.db, "PMQR123", "qr_code", opts), "known").product.id).toBe(product.id);
  });

  it("offers ordered spools oldest first, the last price and sticky defaults", () => {
    const product = bambuJadeWhite(t.db);
    const shelf = createLocation(t.db, { name: "Shelf A", type: "shelf" });
    rememberStickyDefaults(t.db, { vendor: "Micro Center", locationId: shelf.id });
    const purchase = createPurchase(t.db, { vendor: "Bambu Lab store", orderedAt: T0 });
    const [newer] = createSpools(t.db, { productId: product.id, status: "ordered", orderedAt: T1, purchaseId: purchase.id });
    const [older] = createSpools(t.db, { productId: product.id, status: "ordered", orderedAt: T0, pricePaidCents: 1799 });
    createSpools(t.db, { productId: product.id, status: "sealed" });
    learnBarcode(t.db, { raw: "6975337000001", format: "ean_13", productId: product.id });

    const r = expectKind(resolveScan(t.db, "6975337000001", "ean_13", opts), "known");
    expect(r.orderedSpools.map((s) => s.id)).toEqual([older.id, newer.id]);
    expect(r.lastPricePaidCents).toBe(1799);
    expect(r.defaults).toEqual({ quantity: 1, pricePaidCents: 1799, vendor: "Micro Center", locationId: shelf.id, currency: "USD" });
  });

  it("falls back to the product price and the default vendor, and skips an archived sticky location", () => {
    const product = bambuJadeWhite(t.db);
    const shelf = createLocation(t.db, { name: "Old shelf", type: "shelf" });
    rememberStickyDefaults(t.db, { locationId: shelf.id });
    t.db.update(locations).set({ archivedAt: T0 }).where(eq(locations.id, shelf.id)).run();
    learnBarcode(t.db, { raw: "ABC-1", format: "code_128", productId: product.id });
    const r = expectKind(resolveScan(t.db, "ABC-1", "code_128", opts), "known");
    expect(r.orderedSpools).toEqual([]);
    expect(r.defaults).toEqual({ quantity: 1, pricePaidCents: 1999, vendor: "Bambu Lab store", locationId: null, currency: "USD" });
  });

  it("asks to confirm a seeded-unverified mapping and only confirmBarcode verifies it", () => {
    const product = bambuJadeWhite(t.db);
    const seeded = t.db
      .insert(barcodes)
      .values({ code: "6975337000002", symbology: "ean13", productId: product.id, source: "seeded-unverified" })
      .returning()
      .get();
    const r = expectKind(resolveScan(t.db, "6975337000002", "ean_13", opts, T1), "known");
    expect(r.needsConfirmation).toBe(true);
    const after = t.db.select().from(barcodes).where(eq(barcodes.id, seeded.id)).get()!;
    expect(after).toMatchObject({ source: "seeded-unverified", verifiedAt: null, lastSeenAt: T1 });

    const confirmed = confirmBarcode(t.db, seeded.id, T2);
    expect(confirmed).toMatchObject({ source: "seeded", verifiedAt: T2, lastSeenAt: T2 });
    expect(expectKind(resolveScan(t.db, "6975337000002", "ean_13", opts), "known").needsConfirmation).toBe(false);
    // Confirming again keeps the first verification date.
    expect(confirmBarcode(t.db, seeded.id, new Date("2027-01-01")).verifiedAt).toEqual(T2);
    expectInventoryError(() => confirmBarcode(t.db, 9999), "not_found");
  });

  it("prefers a user-learned mapping over a seeded-unverified one for the same code", () => {
    const product = bambuJadeWhite(t.db);
    const { product: teal } = polymakerTeal(t.db);
    const code = upc("63211111111");
    t.db.insert(barcodes).values({ code: `0${code}`, symbology: "upca", productId: product.id, source: "seeded-unverified" }).run();
    t.db.insert(barcodes).values({ code, symbology: "other", productId: teal.id, source: "manual" }).run();
    expect(expectKind(resolveScan(t.db, code, "upc_a", opts), "known").product.id).toBe(teal.id);
  });
});


// ---------------------------------------------------------------------------

describe("learnBarcode", () => {
  it("refuses re-learning a code for a different product, naming the existing product, unless replaced", () => {
    const jade = bambuJadeWhite(t.db);
    const { product: teal } = polymakerTeal(t.db, { brandEmptyWeight: null });
    const code = upc("63222222222");
    const first = learnBarcode(t.db, { raw: code, format: "upc_a", productId: jade.id }, T0);

    const err = expectInventoryError(
      () => learnBarcode(t.db, { raw: `0${code}`, format: "ean_13", productId: teal.id }),
      "conflict",
      "raw",
    );
    expect(err.message).toContain("Bambu Lab PLA Basic Jade White");
    expect(tryLearnBarcode(t.db, { raw: code, productId: teal.id })).toMatchObject({
      outcome: "conflict",
      barcodeId: first.id,
      existingProductId: jade.id,
      existingProductLabel: "Bambu Lab PLA Basic Jade White",
    });

    const replaced = tryLearnBarcode(t.db, { raw: code, productId: teal.id, replace: true }, T1);
    expect(replaced.outcome).toBe("replaced");
    const rows = t.db.select().from(barcodes).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: first.id, productId: teal.id, source: "learned", verifiedAt: T1, firstSeenAt: T0 });
  });

  it("confirms an existing mapping for the same product and folds old spellings into one canonical row", () => {
    const { product } = polymakerTeal(t.db);
    const code = upc("63233333333");
    t.db
      .insert(barcodes)
      .values({ code, symbology: "upca", productId: product.id, source: "seeded-unverified", firstSeenAt: T0 })
      .returning()
      .get();
    t.db.insert(barcodes).values({ code: `00${code}`, symbology: "other", productId: product.id, source: "manual" }).run();

    const r = tryLearnBarcode(t.db, { raw: code, format: "upc_a", productId: product.id }, T1);
    expect(r.outcome).toBe("confirmed");
    const rows = t.db.select().from(barcodes).all();
    expect(rows).toHaveLength(1);
    // Ranked first: the user-made "manual" row is kept and moved to the canonical spelling.
    expect(rows[0]).toMatchObject({ code: `0${code}`, symbology: "upca", productId: product.id, lastSeenAt: T1 });
  });

  it("upgrades a seeded-unverified row when the user learns it for the same product", () => {
    const product = bambuJadeWhite(t.db);
    t.db.insert(barcodes).values({ code: "6975337000003", symbology: "ean13", productId: product.id, source: "seeded-unverified" }).run();
    const b = learnBarcode(t.db, { raw: "6975337000003", format: "ean_13", productId: product.id }, T1);
    expect(b).toMatchObject({ source: "seeded", verifiedAt: T1 });
  });

  it("stores typed codes as manual, keeps bad-check-digit codes learnable, and refuses non-barcodes", () => {
    const { product } = polymakerTeal(t.db);
    expect(learnBarcode(t.db, { raw: "96385074", productId: product.id, source: "manual" })).toMatchObject({
      code: "96385074",
      symbology: "other",
      source: "manual",
    });
    expect(learnBarcode(t.db, { raw: "4006381333932", format: "ean_13", productId: product.id })).toMatchObject({
      code: "4006381333932",
      symbology: "other",
    });
    expect(expectKind(resolveScan(t.db, "4006381333932", "ean_13", opts), "known").product.id).toBe(product.id);

    expectInventoryError(() => learnBarcode(t.db, { raw: "S-0042", productId: product.id }), "invalid", "raw");
    expectInventoryError(
      () => learnBarcode(t.db, { raw: "https://spoolroom.my.test/s/S-0042", format: "qr_code", productId: product.id }),
      "invalid",
      "raw",
    );
    expectInventoryError(() => learnBarcode(t.db, { raw: "hello there", format: "qr_code", productId: product.id }), "invalid", "raw");
    expect(tryLearnBarcode(t.db, { raw: "S-0042", productId: product.id }).outcome).toBe("skipped");
    expectInventoryError(() => learnBarcode(t.db, { raw: "12345", productId: 9999 }), "invalid", "productId");
    expectInventoryError(() => learnBarcode(t.db, { raw: "", productId: product.id }), "invalid", "raw");
  });
});

describe("barcode management", () => {
  it("lists with product labels, filters, fixes, deletes and counts", () => {
    const jade = bambuJadeWhite(t.db);
    const { product: teal } = polymakerTeal(t.db);
    const code = upc("63244444444");
    const a = learnBarcode(t.db, { raw: code, format: "upc_a", productId: teal.id }, T0);
    const b = learnBarcode(t.db, { raw: "PM-XYZ", format: "code_128", productId: teal.id, source: "manual" }, T1);
    t.db.insert(barcodes).values({ code: "6975337000004", symbology: "ean13", productId: jade.id, source: "seeded-unverified", firstSeenAt: T0 }).run();

    const all = listBarcodes(t.db);
    expect(all).toHaveLength(3);
    expect(all[0].id).toBe(b.id); // most recently seen first
    const item = all.find((x) => x.id === a.id)!;
    expect(item).toMatchObject({ display: code, productLabel: "Polymaker PLA Teal", brandName: "Polymaker", productArchived: false });

    expect(listBarcodes(t.db, { q: code }).map((x) => x.id)).toEqual([a.id]);
    expect(listBarcodes(t.db, { q: "teal" })).toHaveLength(2);
    expect(listBarcodes(t.db, { q: "jade white" })).toHaveLength(1);
    expect(listBarcodes(t.db, { source: "manual" }).map((x) => x.id)).toEqual([b.id]);
    expect(listBarcodes(t.db, { productId: jade.id })).toHaveLength(1);

    expect(barcodeCountsBySource(t.db)).toEqual({ "seeded-unverified": 1, seeded: 0, learned: 1, manual: 1, total: 3 });

    const fixed = updateBarcode(t.db, a.id, { productId: jade.id }, T2);
    expect(fixed).toMatchObject({ productId: jade.id, source: "manual", verifiedAt: T2 });
    expectInventoryError(() => updateBarcode(t.db, a.id, { productId: 9999 }), "invalid", "productId");

    deleteBarcode(t.db, a.id);
    expect(expectKind(resolveScan(t.db, code, "upc_a", opts), "unknown").code).toBe(`0${code}`);
    expectInventoryError(() => deleteBarcode(t.db, a.id), "not_found");
  });
});

// ---------------------------------------------------------------------------

describe("markOrderedSpoolsReceived", () => {
  it("seals ordered spools, puts them on a shelf, and completes the purchase when the last one arrives", () => {
    const product = bambuJadeWhite(t.db);
    const shelf = createLocation(t.db, { name: "Shelf A", type: "shelf" });
    const purchase = createPurchase(t.db, { vendor: "Bambu Lab store", orderedAt: T0 });
    const [s1, s2] = createSpools(t.db, { productId: product.id, status: "ordered", quantity: 2, purchaseId: purchase.id }, T0);

    const [r1] = markOrderedSpoolsReceived(t.db, { spoolIds: [s1.id], locationId: shelf.id }, T1);
    expect(r1).toMatchObject({ status: "sealed", receivedAt: T1, locationId: shelf.id });
    expect(t.db.select().from(purchases).where(eq(purchases.id, purchase.id)).get()!.receivedAt).toBeNull();

    const [r2] = markOrderedSpoolsReceived(t.db, { spoolIds: String(s2.id), receivedAt: "2026-12-09" }, T2);
    expect(r2.status).toBe("sealed");
    expect(r2.receivedAt).toEqual(new Date(2026, 11, 9));
    expect(r2.locationId).toBeNull();
    expect(t.db.select().from(purchases).where(eq(purchases.id, purchase.id)).get()!.receivedAt).toEqual(new Date(2026, 11, 9));
  });

  it("is all or nothing and refuses spools that aren't on order", () => {
    const { product } = polymakerTeal(t.db);
    const [ordered] = createSpools(t.db, { productId: product.id, status: "ordered" });
    const [sealed] = createSpools(t.db, { productId: product.id, status: "sealed" });
    const err = expectInventoryError(
      () => markOrderedSpoolsReceived(t.db, { spoolIds: [ordered.id, sealed.id] }),
      "invalid",
      "spoolIds",
    );
    expect(err.message).toContain(sealed.code);
    expect(t.db.select().from(barcodes).all()).toHaveLength(0);
    expectInventoryError(() => markOrderedSpoolsReceived(t.db, { spoolIds: [ordered.id, 9999] }), "invalid", "spoolIds");
    expectInventoryError(() => markOrderedSpoolsReceived(t.db, { spoolIds: [] }), "invalid", "spoolIds");
    // Nothing changed.
    const [again] = markOrderedSpoolsReceived(t.db, { spoolIds: [ordered.id] }, T1);
    expect(again).toMatchObject({ status: "sealed", receivedAt: T1 });
  });

  it("loads a single received spool straight into a free AMS slot, but not several", () => {
    const { product } = polymakerTeal(t.db);
    const printer = createPrinter(t.db, { name: "P1S", model: "P1S" });
    const { slots } = addAmsUnit(t.db, { printerId: printer.id, kind: "ams" });
    const [a, b] = createSpools(t.db, { productId: product.id, status: "ordered", quantity: 2 });
    expectInventoryError(
      () => markOrderedSpoolsReceived(t.db, { spoolIds: [a.id, b.id], locationId: slots[0].id }),
      "invalid",
      "locationId",
    );
    const [loaded] = markOrderedSpoolsReceived(t.db, { spoolIds: [a.id], locationId: slots[0].id }, T1);
    expect(loaded).toMatchObject({ status: "loaded", locationId: slots[0].id, lastSlotLocationId: slots[0].id, receivedAt: T1 });
    // The slot is taken now: the whole receive rolls back.
    expectInventoryError(() => markOrderedSpoolsReceived(t.db, { spoolIds: [b.id], locationId: slots[0].id }), "conflict");
    expect(t.db.select().from(spools).where(eq(spools.id, b.id)).get()!.status).toBe("ordered");
  });
});

