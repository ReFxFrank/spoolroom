// Phase 3 scan flow against a real migrated SQLite database, session and Next cache mocked: a GTIN
// the catalog knows -> catalog confirm sheet -> Add (product + verified barcode + spools in one
// transaction) -> the next scan is a known barcode. Plus picking a catalog color on the learn sheet
// and brand prefix learning. Catalog data is fictional (catalog-fixtures.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/client";
import { barcodes, brands, products, spools } from "@/db/schema/inventory";
import type { CatalogScanView, KnownScanView, ScanResolveState, UnknownScanView } from "@/components/scan-flow/flow-types";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";

const state = vi.hoisted(() => ({ db: undefined as unknown as Db, sessionChecks: 0 }));

vi.mock("@/db/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/db/client")>()),
  getDb: () => state.db,
}));
vi.mock("@/lib/auth/session", () => ({
  requireSession: async () => {
    state.sessionChecks++;
    return { id: "test-session" };
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, refresh: () => {} }));

const { addCatalogScanAction, learnScanAction, resolveScanAction } = await import("./actions");
const { createLocation, createPrinter, addAmsUnit } = await import("@/lib/inventory/locations");
const { createBrand, findBrandByName } = await import("@/lib/inventory/brands");
const { replaceCatalog } = await import("@/lib/catalog/store");
const fx = await import("@/lib/catalog/__tests__/catalog-fixtures");

const INITIAL = { ok: false };
const TEAL_SPOOL = fx.BAMBU_TEST_TEAL.sizes[0].gtin!;
const GLASS_NULL_FORMAT = fx.BAMBU_TEST_GLASS.sizes[0].gtin!;
const LIME_SHARED = fx.TESTBRAND_LIME.sizes[0].gtin!;

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

async function resolve(raw: string, format = "ean_13", source = "camera"): Promise<ScanResolveState> {
  return resolveScanAction(INITIAL, form({ raw, format, source }));
}

function view<K extends "catalog" | "known" | "unknown">(r: ScanResolveState, kind: K) {
  expect(r.ok, r.message).toBe(true);
  expect(r.view?.kind).toBe(kind);
  return r.view as K extends "catalog" ? CatalogScanView : K extends "known" ? KnownScanView : UnknownScanView;
}

function counts() {
  return {
    products: t.db.select().from(products).all().length,
    barcodes: t.db.select().from(barcodes).all().length,
    spools: t.db.select().from(spools).all().length,
    brands: t.db.select().from(brands).all().length,
  };
}

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
  state.db = t.db;
  state.sessionChecks = 0;
  replaceCatalog(t.db, fx.ALL_TEST_RECORDS, { versions: fx.ALL_VERSIONS });
});
afterEach(() => t.close());

describe("catalog GTIN: scan, Add", () => {
  it("one match: Add materializes, saves the barcode verified and adds the spools; the next scan is known", async () => {
    const shelf = createLocation(t.db, { name: "Rack", type: "shelf" });
    const v = view(await resolve(TEAL_SPOOL), "catalog");
    expect(v.candidates).toEqual([
      expect.objectContaining({
        source: "bambustudio",
        gtinSource: "ofd",
        brandName: "Bambu Lab",
        line: "PLA Basic",
        colorName: "Test Teal",
        hex: "#12A4B6",
        makerCode: "99101",
        format: "spool",
        netWeightG: 1000,
        inCatalog: false,
      }),
    ]);
    expect(v.locations.map((l) => l.id)).toContain(shelf.id);
    expect(counts()).toMatchObject({ products: 0, barcodes: 0, spools: 0 });

    const saved = await addCatalogScanAction(
      INITIAL,
      form({
        raw: v.payload.raw,
        format: v.payload.format ?? "",
        source: v.payload.source,
        catalogItemId: String(v.candidates[0].catalogItemId),
        packFormat: "spool",
        quantity: "2",
        pricePaidCents: "21.99",
        locationId: String(shelf.id),
      }),
    );
    expect(saved.ok, saved.message).toBe(true);
    expect(saved.codes).toEqual(["S-0001", "S-0002"]);
    const [product] = t.db.select().from(products).all();
    expect(product).toMatchObject({ colorName: "Test Teal", sourceRef: "99101|spool|1000", amsHex: null });
    expect(t.db.select().from(barcodes).all()).toEqual([
      expect.objectContaining({ code: TEAL_SPOOL, productId: product.id, source: "seeded" }),
    ]);
    expect(t.db.select().from(barcodes).all()[0].verifiedAt).not.toBeNull();
    expect(t.db.select().from(spools).all()).toEqual([
      expect.objectContaining({ productId: product.id, status: "sealed", pricePaidCents: 2199, locationId: shelf.id }),
      expect.objectContaining({ productId: product.id, status: "sealed", pricePaidCents: 2199, locationId: shelf.id }),
    ]);

    // Same box again: a plain known barcode, straight to the confirm sheet, nothing to confirm.
    const again = view(await resolve(TEAL_SPOOL, "", "wedge"), "known");
    expect(again).toMatchObject({ needsConfirmation: false, product: { id: product.id }, defaults: { priceText: "21.99" } });
    expect(state.sessionChecks).toBe(3);
  });

  it("several matches: the chosen one is materialized under its own brand", async () => {
    const v = view(await resolve(LIME_SHARED), "catalog");
    expect(v.candidates).toHaveLength(2);
    const rebadge = v.candidates.find((c) => c.brandName === "E2E Filaments")!;
    const r = await addCatalogScanAction(
      INITIAL,
      form({ raw: LIME_SHARED, format: "ean_13", source: "camera", catalogItemId: String(rebadge.catalogItemId) }),
    );
    expect(r.ok, r.message).toBe(true);
    const [product] = t.db.select().from(products).all();
    expect(product).toMatchObject({ netWeightG: 750, format: "spool", line: "Rebadge PLA" });
    expect(findBrandByName(t.db, "E2E Filaments")!.id).toBe(product.brandId);
    expect(findBrandByName(t.db, "Testbrand")).toBeNull();
  });

  it("unknown packaging: the Spool / Refill choice is used", async () => {
    const v = view(await resolve(GLASS_NULL_FORMAT), "catalog");
    expect(v.candidates[0].format).toBeNull();
    const r = await addCatalogScanAction(
      INITIAL,
      form({ raw: GLASS_NULL_FORMAT, format: "ean_13", source: "camera", catalogItemId: String(v.candidates[0].catalogItemId), packFormat: "refill" }),
    );
    expect(r.ok, r.message).toBe(true);
    const product = t.db.select().from(products).all()[0];
    expect(product).toMatchObject({ format: "refill", colorName: "Test Glass" });
    // The choice is saved with the barcode: the next scan is a known refill box.
    expect(t.db.select().from(barcodes).all()).toEqual([expect.objectContaining({ productId: product.id, source: "seeded" })]);
    expect(view(await resolve(GLASS_NULL_FORMAT), "known").product.id).toBe(product.id);
  });

  it("all or nothing: a bad field or a printer slot leaves no product, barcode, brand or spool", async () => {
    const v = view(await resolve(TEAL_SPOOL), "catalog");
    const id = String(v.candidates[0].catalogItemId);
    const before = counts();

    const tooMany = await addCatalogScanAction(INITIAL, form({ raw: TEAL_SPOOL, format: "ean_13", source: "camera", catalogItemId: id, quantity: "500" }));
    expect(tooMany.ok).toBe(false);
    expect(tooMany.fieldErrors?.quantity).toBeTruthy();
    expect(counts()).toEqual(before);

    const printer = createPrinter(t.db, { name: "P1S", model: "P1S" });
    const { slots } = addAmsUnit(t.db, { printerId: printer.id, kind: "ams" });
    const slot = slots[0];
    const toSlot = await addCatalogScanAction(
      INITIAL,
      form({ raw: TEAL_SPOOL, format: "ean_13", source: "camera", catalogItemId: id, locationId: String(slot.id) }),
    );
    expect(toSlot.ok).toBe(false);
    expect(toSlot.fieldErrors?.locationId).toMatch(/printer slot/);
    expect(counts()).toMatchObject({ products: 0, barcodes: 0, spools: 0, brands: before.brands });

    // A color that isn't a match for this code (stale sheet).
    const wrong = await addCatalogScanAction(INITIAL, form({ raw: GLASS_NULL_FORMAT, format: "ean_13", source: "camera", catalogItemId: id }));
    expect(wrong.ok).toBe(false);
    expect(wrong.fieldErrors?.catalogItemId).toBeTruthy();
    expect(counts()).toMatchObject({ products: 0, barcodes: 0, spools: 0 });
  });
});

describe("known sheet packaging switch (a code learned for one packaging turns up on the other box)", () => {
  async function addGlass(fields: Record<string, string>) {
    const v = view(await resolve(GLASS_NULL_FORMAT), "catalog");
    const id = String(v.candidates[0].catalogItemId);
    const r = await addCatalogScanAction(INITIAL, form({ raw: GLASS_NULL_FORMAT, format: "ean_13", source: "camera", catalogItemId: id, ...fields }));
    expect(r.ok, r.message).toBe(true);
    return id;
  }
  const productOf = (barcodeCount = 1) => {
    const rows = t.db.select().from(barcodes).all();
    expect(rows).toHaveLength(barcodeCount);
    return rows[0] ? t.db.select().from(products).all().find((p) => p.id === rows[0].productId)! : null;
  };

  it("offers the other packaging, re-points the code to it, and can release it to ask every time", async () => {
    const id = await addGlass({ packFormat: "spool" });
    expect(productOf()!.format).toBe("spool");

    // Known now, with the switch to Refill on the same catalog color.
    const known = view(await resolve(GLASS_NULL_FORMAT), "known");
    expect(known.packagingSwitch).toMatchObject({
      kind: "catalog",
      code: known.code,
      repoint: { barcodeId: known.barcodeId, fromFormat: "spool", packFormat: "refill", fromProductLabel: known.product.label },
    });
    expect(known.packagingSwitch!.candidates.map((c) => c.catalogItemId)).toEqual([Number(id)]);
    expect(known.packagingSwitch!.defaults.priceText).toBe("");

    // "It's a refill" with "on both boxes" unticked: the code moves to the refill product.
    const moved = await addCatalogScanAction(
      INITIAL,
      form({ raw: GLASS_NULL_FORMAT, format: "ean_13", source: "camera", catalogItemId: id, packFormat: "refill", repointBarcodeId: String(known.barcodeId), bothPackagings: "0" }),
    );
    expect(moved.ok, moved.message).toBe(true);
    const refill = productOf()!;
    expect(refill.format).toBe("refill");
    expect(t.db.select().from(spools).all().filter((s) => s.productId === refill.id)).toHaveLength(1);
    const again = view(await resolve(GLASS_NULL_FORMAT), "known");
    expect(again.product.id).toBe(refill.id);
    expect(again.packagingSwitch?.repoint).toMatchObject({ fromFormat: "refill", packFormat: "spool" });

    // Back to Spool, ticked "on both boxes": the code is released and every scan asks.
    const released = await addCatalogScanAction(
      INITIAL,
      form({ raw: GLASS_NULL_FORMAT, format: "ean_13", source: "camera", catalogItemId: id, packFormat: "spool", repointBarcodeId: String(again.barcodeId), bothPackagings: "1" }),
    );
    expect(released.ok, released.message).toBe(true);
    expect(productOf(0)).toBeNull();
    const asks = view(await resolve(GLASS_NULL_FORMAT), "catalog");
    expect(asks.candidates[0]).toMatchObject({ format: null, formatConflict: true, markedBoth: true });
    // Adding again still doesn't pin it.
    await addGlass({ packFormat: "refill" });
    expect(productOf(0)).toBeNull();
    expect(t.db.select().from(spools).all()).toHaveLength(4);
  });

  it("refuses a stale or foreign barcode id and changes nothing", async () => {
    const id = await addGlass({ packFormat: "spool" });
    const known = view(await resolve(GLASS_NULL_FORMAT), "known");
    const before = counts();
    const stale = await addCatalogScanAction(
      INITIAL,
      form({ raw: GLASS_NULL_FORMAT, format: "ean_13", source: "camera", catalogItemId: id, packFormat: "refill", repointBarcodeId: String(known.barcodeId + 99), bothPackagings: "1" }),
    );
    expect(stale.ok).toBe(false);
    expect(stale.message).toMatch(/Scan the box again/);
    expect(counts()).toEqual(before);

    // A barcode of an unrelated product (Teal) can't be deleted through Glass's sheet.
    const teal = view(await resolve(TEAL_SPOOL), "catalog");
    const added = await addCatalogScanAction(INITIAL, form({ raw: TEAL_SPOOL, format: "ean_13", source: "camera", catalogItemId: String(teal.candidates[0].catalogItemId) }));
    expect(added.ok).toBe(true);
    const tealBarcode = t.db.select().from(barcodes).all().find((b) => b.id !== known.barcodeId)!;
    const mid = counts();
    const foreign = await addCatalogScanAction(
      INITIAL,
      form({ raw: GLASS_NULL_FORMAT, format: "ean_13", source: "camera", catalogItemId: id, packFormat: "refill", repointBarcodeId: String(tealBarcode.id), bothPackagings: "1" }),
    );
    expect(foreign.ok).toBe(false);
    expect(counts()).toEqual(mid);
  });

  it("no switch for a code whose packaging the catalog names", async () => {
    const teal = view(await resolve(TEAL_SPOOL), "catalog");
    await addCatalogScanAction(INITIAL, form({ raw: TEAL_SPOOL, format: "ean_13", source: "camera", catalogItemId: String(teal.candidates[0].catalogItemId) }));
    expect(view(await resolve(TEAL_SPOOL), "known").packagingSwitch).toBeUndefined();
  });
});

describe("learn sheet: catalog picks and prefix learning", () => {
  const UNKNOWN = fx.gtin13("401234500001");

  it("a catalog color picked for an unknown code is materialized and the code learned", async () => {
    const u = view(await resolve(UNKNOWN), "unknown");
    expect(u).toMatchObject({ brandGuess: null, prefixCandidate: "4012345" });
    const limeId = (t.sqlite.prepare("select id from catalog_items where source_ref = ?").get(fx.TESTBRAND_LIME.sourceRef) as { id: number }).id;
    const r = await learnScanAction(
      INITIAL,
      form({ raw: UNKNOWN, format: "ean_13", source: "camera", mode: "catalog", catalogItemId: String(limeId), packFormat: "spool", netWeightG: "750", learnPrefix: "1" }),
    );
    const k = view(r, "known");
    expect(k.product).toMatchObject({ brandName: "Testbrand", colorName: "Lime Testcolor", netWeightG: 750, format: "spool" });
    expect(t.db.select().from(barcodes).all()).toEqual([expect.objectContaining({ code: UNKNOWN, source: "learned" })]);
    expect(findBrandByName(t.db, "Testbrand")!.barcodePrefixes).toEqual(["4012345"]);

    // The next unknown code of the same block preselects the brand.
    const next = view(await resolve(fx.gtin13("401234577777")), "unknown");
    expect(next.brandGuess).toMatchObject({ name: "Testbrand" });
    expect(next.suggestions.map((s) => s.id)).toEqual([k.product.id]);
  });

  it("no prefix without learnPrefix, never for Bambu Lab, and the manual form takes a line", async () => {
    const r = await learnScanAction(
      INITIAL,
      form({ raw: UNKNOWN, format: "ean_13", source: "manual", mode: "new", brandName: "Testbrand", line: "Testline PLA", material: "PLA", colorName: "Test Red", netWeightG: "1000" }),
    );
    expect(view(r, "known").product).toMatchObject({ line: "Testline PLA", colorName: "Test Red" });
    expect(findBrandByName(t.db, "Testbrand")!.barcodePrefixes).toEqual([]);

    createBrand(t.db, { name: "Bambu Lab" });
    const other = fx.gtin13("409999900002");
    const b = await learnScanAction(
      INITIAL,
      form({ raw: other, format: "ean_13", source: "camera", mode: "new", brandName: "bambu lab", material: "PLA", colorName: "Test Blue", netWeightG: "1000", learnPrefix: "1" }),
    );
    expect(b.ok, b.message).toBe(true);
    expect(findBrandByName(t.db, "Bambu Lab")!.barcodePrefixes).toEqual([]);
  });

  it("a catalog pick of an archived product is refused", async () => {
    const { materializeCatalogItem } = await import("@/lib/catalog/materialize");
    const { archiveProduct } = await import("@/lib/inventory/products");
    const limeId = (t.sqlite.prepare("select id from catalog_items where source_ref = ?").get(fx.TESTBRAND_LIME.sourceRef) as { id: number }).id;
    archiveProduct(t.db, materializeCatalogItem(t.db, { catalogItemId: limeId, format: "spool", netWeightG: 750 }).id);
    const r = await learnScanAction(
      INITIAL,
      form({ raw: UNKNOWN, format: "ean_13", source: "camera", mode: "catalog", catalogItemId: String(limeId), packFormat: "spool", netWeightG: "750" }),
    );
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/archived/);
    expect(t.db.select().from(barcodes).all()).toHaveLength(0);
  });
});
