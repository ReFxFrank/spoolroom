// Adversarial tests for the scan services against a real (migrated) SQLite database: spellings
// that must land on one row, ranking between conflicting rows, rollback of "Mark received", and
// label URLs from APP_URL round-tripping through the classifier.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { barcodes, spools } from "@/db/schema/inventory";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { InventoryError } from "@/lib/inventory/errors";
import { addAmsUnit, createPrinter } from "@/lib/inventory/locations";
import { createSpools } from "@/lib/inventory/spools";
import { bambuJadeWhite, polymakerTeal } from "@/lib/inventory/__tests__/fixtures";
import { labelOrigin, spoolLabelUrl as printedLabelUrl } from "@/lib/labels/data";
import { learnBarcode } from "../barcodes";
import { expandUpcE, gtinCheckDigit, isValidGtin } from "../gtin";
import { classifyScan } from "../payload";
import { markOrderedSpoolsReceived } from "../receive";
import { resolveScan } from "../resolve";

const opts = { appOrigin: "https://spoolroom.my.test" };
const NOW = new Date("2026-12-12T12:00:00Z");

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
});
afterEach(() => t.close());

describe("one box, one row, whatever the decoder says", () => {
  it("a UPC-E that also passes as an EAN-8, reported as UPC-A, matches the same box read as UPC-A", () => {
    const { product } = polymakerTeal(t.db);
    // 08250506 is a UPC-E (-> 082000005056) whose digits also pass the EAN-8 check.
    expect(isValidGtin("08250506")).toBe(true);
    expect(expandUpcE("08250506")).toBe("082000005056");
    const learned = learnBarcode(t.db, { raw: "08250506", format: "upc_a", productId: product.id }, NOW);
    expect(learned).toMatchObject({ code: "0082000005056", symbology: "upca" });
    const r = resolveScan(t.db, "082000005056", "upc_a", opts, NOW);
    expect(r).toMatchObject({ kind: "known", product: { id: product.id } });
  });

  it("an EAN-8 is found whether it was saved as 8 digits or typed zero-padded, and vice versa", () => {
    const { product } = polymakerTeal(t.db);
    const ean8 = "96385074";
    learnBarcode(t.db, { raw: ean8, format: "ean_8", productId: product.id }, NOW);
    expect(resolveScan(t.db, `00000${ean8}`, null, opts, NOW)).toMatchObject({ kind: "known", product: { id: product.id } });
    // Learning the padded spelling for the same product folds into the one row.
    learnBarcode(t.db, { raw: `00000${ean8}`, productId: product.id }, NOW);
    expect(t.db.select().from(barcodes).all()).toHaveLength(1);
  });

  it("a code saved for one product is reported as a conflict in every spelling", () => {
    const jade = bambuJadeWhite(t.db);
    const { product: teal } = polymakerTeal(t.db);
    const body = "08500123456";
    const upca = body + gtinCheckDigit(body);
    learnBarcode(t.db, { raw: upca, format: "upc_a", productId: jade.id }, NOW);
    for (const [raw, format] of [
      [`0${upca}`, "ean_13"],
      [`00${upca}`, "itf"],
      [`(01)00${upca}`, "data_matrix"],
      [`]E00${upca}`, null],
      [`${upca}\r\n`, null],
    ] as const) {
      expect(() => learnBarcode(t.db, { raw, format, productId: teal.id }, NOW), raw).toThrow(InventoryError);
    }
    expect(t.db.select().from(barcodes).all()).toHaveLength(1);
  });

  it("never learns a spool label as a product code, with or without its scheme", () => {
    const { product } = polymakerTeal(t.db);
    for (const raw of [
      "https://spoolroom.my.test/s/S-0001",
      "spoolroom.my.test/s/S-0001",
      "SPOOLROOM.MY.TEST/S/S-0001/",
      "localhost:3000/s/s-1?x=1",
      "S-0001",
    ]) {
      expect(() => learnBarcode(t.db, { raw, format: "qr_code", productId: product.id }, NOW), raw).toThrow(InventoryError);
    }
    // A vendor token that merely contains "/s/" and isn't a spool code is still learnable.
    expect(learnBarcode(t.db, { raw: "LOT/s/ABC", format: "code_128", productId: product.id }, NOW).code).toBe("LOT/s/ABC");
    expect(t.db.select().from(barcodes).all()).toHaveLength(1);
  });

  it("a user mapping beats a seeded one for the same code, whichever row is newer", () => {
    const jade = bambuJadeWhite(t.db);
    const { product: teal } = polymakerTeal(t.db);
    const ean = "6975337" + "12345";
    const code = ean + gtinCheckDigit(ean);
    learnBarcode(t.db, { raw: code, productId: teal.id }, NOW);
    // An older 12-char spelling can't exist for a non-0 EAN, so seed a duplicate under another symbology.
    t.db.insert(barcodes).values({ code, symbology: "other", productId: jade.id, source: "seeded-unverified" }).run();
    expect(resolveScan(t.db, code, "ean_13", opts, NOW)).toMatchObject({
      kind: "known",
      product: { id: teal.id },
      needsConfirmation: false,
    });
  });
});

describe("Mark received is all or nothing", () => {
  it("a full printer slot rolls back the flip and the purchase stamp", () => {
    const { product } = polymakerTeal(t.db);
    const printer = createPrinter(t.db, { name: "P1S", model: "P1S" });
    const { slots } = addAmsUnit(t.db, { printerId: printer.id, kind: "ams" });
    const [inSlot] = createSpools(t.db, { productId: product.id, status: "open" }, NOW);
    t.db.update(spools).set({ locationId: slots[0].id, status: "loaded" }).where(eq(spools.id, inSlot.id)).run();
    const [ordered] = createSpools(t.db, { productId: product.id, status: "ordered" }, NOW);
    expect(() => markOrderedSpoolsReceived(t.db, { spoolIds: [ordered.id], locationId: slots[0].id }, NOW)).toThrow(
      InventoryError,
    );
    const after = t.db.select().from(spools).where(eq(spools.id, ordered.id)).get()!;
    expect(after).toMatchObject({ status: "ordered", receivedAt: null, locationId: null });
  });

  it("refuses ids as junk strings without touching anything", () => {
    const { product } = polymakerTeal(t.db);
    const [ordered] = createSpools(t.db, { productId: product.id, status: "ordered" }, NOW);
    for (const spoolIds of ["", "abc", "1,abc", "-1", "0", [], "1e3"]) {
      expect(() => markOrderedSpoolsReceived(t.db, { spoolIds }, NOW), JSON.stringify(spoolIds)).toThrow(InventoryError);
    }
    expect(t.db.select().from(spools).where(eq(spools.id, ordered.id)).get()!.status).toBe("ordered");
  });
});

describe("printed label URLs come from APP_URL and scan back to the spool", () => {
  it("round-trips through the classifier with the same origin, and never with a look-alike", () => {
    const env = { APP_URL: "https://spoolroom.my.test/", NODE_ENV: "production" };
    const { product } = polymakerTeal(t.db);
    const [spool] = createSpools(t.db, { productId: product.id }, NOW);
    const url = printedLabelUrl(spool.code, env);
    expect(url).toBe(`https://spoolroom.my.test/s/${spool.code}`);
    expect(classifyScan(url, "qr_code", { appOrigin: labelOrigin(env) })).toEqual({ type: "spool_label", code: spool.code });
    expect(resolveScan(t.db, url, "qr_code", { appOrigin: labelOrigin(env) }, NOW)).toMatchObject({ kind: "spool" });
    const evil = { APP_URL: "https://spoolroom.my.test.evil.com", NODE_ENV: "production" };
    expect(classifyScan(printedLabelUrl(spool.code, evil), "qr_code", opts).type).toBe("url");
  });

  it("an APP_URL without a real http(s) origin never ends up on a sticker", () => {
    for (const APP_URL of ["spoolroom.my.test:443", "javascript:alert(1)", "mailto:robin@example.com", "ftp://spoolroom.my.test"]) {
      expect(() => labelOrigin({ APP_URL, NODE_ENV: "production" }), APP_URL).toThrow(/APP_URL/);
      expect(labelOrigin({ APP_URL, NODE_ENV: "development" })).toBe("http://localhost:3000");
    }
    expect(labelOrigin({ APP_URL: "http://localhost:3000", NODE_ENV: "development" })).toBe("http://localhost:3000");
  });
});
