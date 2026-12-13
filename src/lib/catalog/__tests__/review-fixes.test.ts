// Phase 3 review fixes: renames, loose brand matching, hand-made twins, clear and multi-color hexes,
// picker exclusions, ordered spools and null-format GTINs in the scan and receive paths, the
// refresh backoff marker and the gzip cap.
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { barcodes, products, spools } from "@/db/schema/inventory";
import { addCatalogScannedSpools } from "@/app/(app)/scan/_lib/quick-add";
import { catalogCandidateViews } from "@/app/(app)/scan/_lib/views";
import { createBrand } from "@/lib/inventory/brands";
import { InventoryError } from "@/lib/inventory/errors";
import { createProduct } from "@/lib/inventory/products";
import { createSpools } from "@/lib/inventory/spools";
import { saveReceivingSession } from "@/lib/receiving/session";
import { resolveScan } from "@/lib/scan/resolve";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { findCatalogProduct, materializeCatalogItem, suggestProductLinks } from "../materialize";
import { listCatalogBrands, listCatalogColors, listCatalogLines, searchCatalog } from "../query";
import { AUTO_REFRESH_MARKER, autoRefreshBackingOff, getCatalogStatus, needsAutoRefresh } from "../refresh";
import { MAX_INFLATED_BYTES, maybeGunzip } from "../sources/fetch";
import { mergeCatalog } from "../sources";
import { markSourceError, replaceCatalog } from "../store";
import type { CatalogRecord } from "../types";
import {
  ALL_TEST_RECORDS,
  ALL_VERSIONS,
  BAMBU_TEST_GLASS,
  BAMBU_TEST_TEAL,
  BAMBU_TEST_TWIN,
  rec,
  TESTBRAND_LIME,
} from "./catalog-fixtures";

let t: TestDb;
const NOW = new Date("2026-12-12T15:00:00Z");
const opts = { appOrigin: "" };
const GLASS = BAMBU_TEST_GLASS.sizes[0].gtin!;
const TEAL_SPOOL = BAMBU_TEST_TEAL.sizes[0].gtin!;
const TWIN = BAMBU_TEST_TWIN.sizes[0].gtin!;

beforeEach(() => {
  t = openTestDb();
});
afterEach(() => t.close());

function itemId(sourceRef: string): number {
  return (t.sqlite.prepare("select id from catalog_items where source_ref = ?").get(sourceRef) as { id: number }).id;
}

function load(records: CatalogRecord[] = ALL_TEST_RECORDS) {
  replaceCatalog(t.db, records, { versions: ALL_VERSIONS });
}

describe("merge: SpoolmanDB material codes", () => {
  const ofdPla = rec({ source: "ofd", sourceRef: "u-pla", brandName: "Testbrand", line: "PLA Basic", colorName: "Test Yellow" });
  const ofdHs = rec({ source: "ofd", sourceRef: "u-hs", brandName: "Testbrand", line: "High-Speed PLA", colorName: "Test Yellow" });

  it("keeps a PLA+ color that only plain PLA colors share a name with", () => {
    const plus = rec({ source: "spoolmandb", sourceRef: "testbrand|pla-plus|test-yellow", brandName: "Testbrand", line: "PLA+", colorName: "Test Yellow", density: 1.3 });
    const { records } = mergeCatalog({ ofd: [ofdPla, ofdHs], spoolmandb: [plus] });
    expect(records.map((r) => r.sourceRef)).toContain("testbrand|pla-plus|test-yellow");
    expect(records.filter((r) => r.source === "ofd").every((r) => r.density === null)).toBe(true);
  });

  it("still dedupes a PLA+ color when a primary color carries the code, and fills gaps only from one match", () => {
    const ofdPlus = rec({ source: "ofd", sourceRef: "u-plus", brandName: "Testbrand", line: "PLA+", colorName: "Test Yellow" });
    const plus = rec({ source: "spoolmandb", sourceRef: "testbrand|pla-plus|test-yellow", brandName: "Testbrand", line: "PLA+", colorName: "Test Yellow", density: 1.3 });
    const plain = rec({ source: "spoolmandb", sourceRef: "testbrand|pla|test-yellow", brandName: "Testbrand", colorName: "Test Yellow", density: 1.2 });
    const { records } = mergeCatalog({ ofd: [ofdPla, ofdHs, ofdPlus], spoolmandb: [plus, plain] });
    expect(records.filter((r) => r.source === "spoolmandb")).toHaveLength(0);
    expect(records.find((r) => r.sourceRef === "u-plus")!.density).toBe(1.3);
    // The plain SpoolmanDB row matches two OFD colors: no gap is filled from it.
    expect(records.find((r) => r.sourceRef === "u-pla")!.density).toBeNull();
  });
});

describe("store: OFD renames (formerRefs)", () => {
  it("re-keys the row (same id, GTINs kept) and the products made from it", () => {
    load();
    const oldRef = TESTBRAND_LIME.sourceRef;
    const id = itemId(oldRef);
    const p = materializeCatalogItem(t.db, { catalogItemId: id, format: "spool", netWeightG: 750 });
    expect(p.sourceRef).toBe(`${oldRef}|spool|750`);

    const newRef = "0b7e3c1a-0000-4000-8000-0000000000ff";
    const moved = { ...TESTBRAND_LIME, sourceRef: newRef, formerRefs: [oldRef] };
    load(ALL_TEST_RECORDS.map((r) => (r === TESTBRAND_LIME ? moved : r)));

    expect(itemId(newRef)).toBe(id);
    expect(t.sqlite.prepare("select count(*) as n from catalog_items where source_ref = ?").get(oldRef)).toEqual({ n: 0 });
    const after = t.db.select().from(products).all().find((x) => x.id === p.id)!;
    expect(after.sourceRef).toBe(`${newRef}|spool|750`);
    // Still the owner's color: picking it again returns the same product, and it is flagged as their.
    expect(materializeCatalogItem(t.db, { catalogItemId: id, format: "spool", netWeightG: 750 }).id).toBe(p.id);
    expect(listCatalogColors(t.db, "Testbrand", "Testline PLA", "PLA").map((c) => c.kind)).toEqual(["product"]);
  });
});

describe("loose brand matching", () => {
  const esun = rec({ source: "ofd", sourceRef: "esun-1", brandName: "eSUN 3D", line: "PLA+", colorName: "Test Fern", hexes: ["#2E7D32"] });

  it("lists catalog colors under Robin's own spelling and materializes into their brand", () => {
    load([...ALL_TEST_RECORDS, esun]);
    const mine = createBrand(t.db, { name: "eSUN" });
    const brandsList = listCatalogBrands(t.db);
    expect(brandsList.find((b) => b.name === "eSUN")).toMatchObject({ brandId: mine.id, catalogCount: 1 });
    expect(brandsList.some((b) => b.name === "eSUN 3D")).toBe(false);
    expect(listCatalogLines(t.db, "eSUN").map((l) => l.line)).toEqual(["PLA+"]);
    expect(listCatalogColors(t.db, "eSUN", "PLA+", "PLA").map((c) => c.colorName)).toEqual(["Test Fern"]);
    expect(searchCatalog(t.db, "fern", { brandName: "eSUN" })).toHaveLength(1);
    const p = materializeCatalogItem(t.db, { catalogItemId: itemId("esun-1"), format: "spool" });
    expect(p.brandId).toBe(mine.id);
  });

  it("suggests links across spellings", () => {
    load([...ALL_TEST_RECORDS, esun]);
    const mine = createBrand(t.db, { name: "eSUN" });
    const p = createProduct(t.db, { brandId: mine.id, line: "PLA+", material: "PLA", colorName: "Test Fern", netWeightG: 1000 });
    expect(suggestProductLinks(t.db)).toEqual([expect.objectContaining({ productId: p.id, catalogItemId: itemId("esun-1") })]);
  });
});

describe("hand-made twins", () => {
  it("adopts a third-party product entered by hand (same line and color name) instead of duplicating it", () => {
    load();
    const brand = createBrand(t.db, { name: "Testbrand" });
    const mine = createProduct(t.db, { brandId: brand.id, line: "Testline PLA", material: "PLA", colorName: "Lime testcolor", netWeightG: 750 });
    expect(findCatalogProduct(t.db, itemId(TESTBRAND_LIME.sourceRef), "spool", 750)?.id).toBe(mine.id);
    const p = materializeCatalogItem(t.db, { catalogItemId: itemId(TESTBRAND_LIME.sourceRef), format: "spool", netWeightG: 750 });
    expect(p.id).toBe(mine.id);
    expect(p.dataSource).toBe("open_filament_db");
    expect(t.db.select().from(products).all()).toHaveLength(1);
  });

  it("adopts a Bambu product saved without its color code by line and color name", () => {
    load();
    const brand = createBrand(t.db, { name: "Bambu Lab" });
    const mine = createProduct(t.db, { brandId: brand.id, line: "PLA Basic", material: "PLA", colorName: "Test Teal", netWeightG: 1000 });
    expect(materializeCatalogItem(t.db, { catalogItemId: itemId("99101"), format: "spool" }).id).toBe(mine.id);
  });

  it("never adopts a product whose Bambu code differs", () => {
    load();
    const brand = createBrand(t.db, { name: "Bambu Lab" });
    createProduct(t.db, { brandId: brand.id, line: "PLA Basic", material: "PLA", colorName: "Test Teal", bambuColorCode: "99999", netWeightG: 1000 });
    expect(findCatalogProduct(t.db, itemId("99101"), "spool", null)).toBeNull();
  });
});

describe("picker data", () => {
  it("carries diameter and multi-color hexes, hides clear hexes, and sorts 2.85 mm last", () => {
    load([
      ...ALL_TEST_RECORDS,
      rec({ source: "ofd", sourceRef: "d1|d2.85", brandName: "Testbrand", line: "Testline PLA", colorName: "Aaa Testcolor", diameterMm: 2.85 }),
      rec({ source: "ofd", sourceRef: "d1", brandName: "Testbrand", line: "Testline PLA", colorName: "Aaa Testcolor", diameterMm: 1.75 }),
      rec({ source: "ofd", sourceRef: "clear", brandName: "Testbrand", line: "Testline PLA", colorName: "Clear Testcolor", hexes: ["#00000000"] }),
      rec({ source: "ofd", sourceRef: "dual", brandName: "Testbrand", line: "Testline PLA", colorName: "Dual Testcolor", hexes: ["#112233", "#445566"] }),
    ]);
    const colors = listCatalogColors(t.db, "Testbrand", "Testline PLA", "PLA");
    const refs = colors.map((c) => (c.kind === "catalog" ? `${c.colorName}|${c.diameterMm}` : c.colorName));
    expect(refs.indexOf("Aaa Testcolor|2.85")).toBeGreaterThan(refs.indexOf("Aaa Testcolor|1.75"));
    expect(colors.find((c) => c.colorName === "Clear Testcolor")).toMatchObject({ hex: null });
    expect(colors.find((c) => c.colorName === "Dual Testcolor")).toMatchObject({ hex: "#112233", hexes: ["#112233", "#445566"] });
  });

  it("excludeProductId shows the catalog color a product stands for (Link to catalog)", () => {
    load();
    const brand = createBrand(t.db, { name: "Bambu Lab" });
    const mine = createProduct(t.db, { brandId: brand.id, line: "PLA Basic", material: "PLA", colorName: "My Teal", bambuColorCode: "99101", netWeightG: 1000 });
    expect(searchCatalog(t.db, "99101").map((p) => p.kind)).toEqual(["product"]);
    const excluded = searchCatalog(t.db, "99101", { excludeProductId: mine.id });
    expect(excluded).toEqual([expect.objectContaining({ kind: "catalog", catalogItemId: itemId("99101") })]);
    expect(listCatalogColors(t.db, "Bambu Lab", "PLA Basic", "PLA", { excludeProductId: mine.id })[0]).toMatchObject({ kind: "catalog" });
  });
});

describe("null-format GTINs and ordered spools on scan", () => {
  it("learns a GTIN whose packaging is only unknown with the packaging Robin chose; the next scan is known", () => {
    load();
    const first = resolveScan(t.db, GLASS, "ean_13", opts);
    if (first.kind !== "catalog") throw new Error(first.kind);
    expect(first.candidates[0]).toMatchObject({ format: null, formatConflict: false });

    const added = addCatalogScannedSpools(t.db, { raw: GLASS, catalogItemId: itemId("99102"), packFormat: "refill" }, NOW);
    expect(added.product.format).toBe("refill");
    expect(added.barcode).toMatchObject({ productId: added.product.id, source: "seeded", verifiedAt: NOW });

    // Scan once, instant after: a plain known box of the refill product, no question asked.
    const again = resolveScan(t.db, GLASS, "ean_13", opts);
    if (again.kind !== "known") throw new Error(again.kind);
    expect(again.product.id).toBe(added.product.id);
    expect(again.needsConfirmation).toBe(false);
  });

  it("never pins a GTIN listed as both spool and refill; each packaging shows its own product", () => {
    load([...ALL_TEST_RECORDS, BAMBU_TEST_TWIN]);
    const scan = resolveScan(t.db, TWIN, "ean_13", opts);
    if (scan.kind !== "catalog") throw new Error(scan.kind);
    expect(scan.candidates[0]).toMatchObject({ format: null, formatConflict: true });
    expect(catalogCandidateViews(t.db, scan.candidates)[0].formatConflict).toBe(true);

    const first = addCatalogScannedSpools(t.db, { raw: TWIN, catalogItemId: itemId("99103"), packFormat: "refill" }, NOW);
    expect(first.barcode).toBeNull();
    expect(first.product.format).toBe("refill");
    expect(t.db.select().from(barcodes).all()).toHaveLength(0);

    // The next scan asks again, with the refill marked as the owner's and the spool not.
    const again = resolveScan(t.db, TWIN, "ean_13", opts);
    if (again.kind !== "catalog") throw new Error(again.kind);
    const [view] = catalogCandidateViews(t.db, again.candidates);
    expect(view.owned?.refill).toMatchObject({ productId: first.product.id, archived: false });
    expect(view.owned?.spool).toBeNull();

    const spool = addCatalogScannedSpools(t.db, { raw: TWIN, catalogItemId: itemId("99103"), packFormat: "spool" }, NOW);
    expect(spool.product.id).not.toBe(first.product.id);
    expect(spool.barcode).toBeNull();
    expect(t.db.select().from(barcodes).all()).toHaveLength(0);
  });

  it("marks ordered spools of the product received instead of adding new ones", () => {
    load();
    const product = materializeCatalogItem(t.db, { catalogItemId: itemId("99101"), format: "spool" });
    const ordered = createSpools(t.db, { productId: product.id, quantity: 2, status: "ordered" }, NOW);
    const r = resolveScan(t.db, TEAL_SPOOL, "ean_13", opts);
    if (r.kind !== "catalog") throw new Error(r.kind);
    const [view] = catalogCandidateViews(t.db, r.candidates);
    expect(view.owned?.spool?.orderedSpools.map((s) => s.id)).toEqual(ordered.map((s) => s.id));

    const res = addCatalogScannedSpools(
      t.db,
      { raw: TEAL_SPOOL, catalogItemId: itemId("99101"), receiveSpoolIds: String(ordered[0].id) },
      NOW,
    );
    expect(res.received).toBe(true);
    expect(res.spools.map((s) => [s.id, s.status])).toEqual([[ordered[0].id, "sealed"]]);
    expect(t.db.select().from(spools).all()).toHaveLength(2);
  });
});

describe("receiving: catalog lines are re-checked at save", () => {
  it("refuses a color the catalog no longer lists for the barcode", () => {
    load();
    expect(() =>
      saveReceivingSession(
        t.db,
        {
          vendor: "Test store",
          items: [{ catalog: { catalogItemId: itemId(TESTBRAND_LIME.sourceRef), format: "spool" }, barcode: { raw: TEAL_SPOOL, format: "ean_13" } }],
        },
        NOW,
      ),
    ).toThrow(InventoryError);
    expect(t.db.select().from(products).all()).toHaveLength(0);
  });

  it("the GTIN's own packaging and weight win over what the draft sent", () => {
    load();
    const refillGtin = BAMBU_TEST_TEAL.sizes[1].gtin!;
    const r = saveReceivingSession(
      t.db,
      {
        vendor: "Test store",
        items: [{ catalog: { catalogItemId: itemId("99101"), format: "spool", netWeightG: 500 }, barcode: { raw: refillGtin, format: "ean_13" } }],
      },
      NOW,
    );
    const p = t.db.select().from(products).all().find((x) => x.id === r.items[0].productId)!;
    expect(p).toMatchObject({ format: "refill", netWeightG: 1000 });
  });
});

describe("refresh bookkeeping", () => {
  it("counts barcodes under the color's source", () => {
    load();
    const byS = Object.fromEntries(getCatalogStatus(t.db).map((s) => [s.source, s.gtinCount]));
    expect(byS.bambustudio).toBe(3);
  });

  it("backs off for a day after an automatic refresh that never finished", () => {
    load();
    expect(needsAutoRefresh(t.db, NOW)).toBe(false);
    expect(autoRefreshBackingOff(t.db, NOW)).toBe(false);
    markSourceError(t.db, "ofd", AUTO_REFRESH_MARKER, NOW);
    expect(autoRefreshBackingOff(t.db, new Date(NOW.getTime() + 60_000))).toBe(true);
    expect(autoRefreshBackingOff(t.db, new Date(NOW.getTime() + 25 * 60 * 60 * 1000))).toBe(false);
  });
});

describe("gzip cap", () => {
  it("inflates small bodies and refuses one past MAX_INFLATED_BYTES", async () => {
    const small = gzipSync(Buffer.from('{"ok":true}'));
    expect((await maybeGunzip(small, "test")).toString()).toBe('{"ok":true}');
    const bomb = gzipSync(Buffer.alloc(MAX_INFLATED_BYTES + 1024, 0x20));
    await expect(maybeGunzip(bomb, "test")).rejects.toThrow(/corrupt or too large/);
  });
});

