import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appSettings, products } from "@/db/schema/inventory";
import { itemPictures } from "@/db/schema/pictures";
import { createBrand } from "@/lib/inventory/brands";
import { createProduct, deleteProductIfUnused, updateProduct } from "@/lib/inventory/products";
import { backfillOfficial } from "@/lib/pictures/service";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { linkProductToCatalog, materializeCatalogItem } from "../materialize";
import { replaceCatalog } from "../store";
import { fillBambuStoreLinks, filledStoreLink, STORE_LINKS_FILLED_KEY } from "../store-links";
import { ALL_VERSIONS, rec } from "./catalog-fixtures";

const MATTE = "https://us.store.bambulab.com/products/pla-matte";
const MATTE_SPOOL = `${MATTE}?id=41078280159368`; // Ivory White (11100), with spool, 1 kg
const MATTE_REFILL = `${MATTE}?id=40489681780872`; // Ivory White (11100), refill, 1 kg

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
});
afterEach(() => t.close());

/** A product row written directly (as an existing install has them), skipping the create hook. */
function rawProduct(brandId: number, over: Partial<typeof products.$inferInsert> = {}): number {
  return t.db
    .insert(products)
    .values({ brandId, line: "PLA Matte", material: "PLA", colorName: "Ivory White", bambuColorCode: "11100", netWeightG: 1000, format: "spool", ...over })
    .returning({ id: products.id })
    .get().id;
}

function storeUrl(id: number): string | null {
  return t.db.select({ u: products.storeUrl }).from(products).where(eq(products.id, id)).get()!.u;
}

describe("fillBambuStoreLinks (start)", () => {
  it("fills blank links of Bambu products, by brand spelling, with the exact variant per packaging", () => {
    const bambu = createBrand(t.db, { name: "Bambu" }).id;
    const spool = rawProduct(bambu);
    const refill = rawProduct(bambu, { format: "refill" });
    const lab = rawProduct(createBrand(t.db, { name: "BAMBU LAB" }).id, { format: "refill" });
    expect(fillBambuStoreLinks(t.db).changed.sort()).toEqual([spool, refill, lab].sort());
    expect(storeUrl(spool)).toBe(MATTE_SPOOL);
    expect(storeUrl(refill)).toBe(MATTE_REFILL);
    expect(storeUrl(lab)).toBe(MATTE_REFILL);
    // The origin is recorded per product.
    expect(filledStoreLink(t.db, spool)).toBe(MATTE_SPOOL);
  });

  it("is idempotent", () => {
    const id = rawProduct(createBrand(t.db, { name: "Bambu" }).id);
    expect(fillBambuStoreLinks(t.db).changed).toEqual([id]);
    expect(fillBambuStoreLinks(t.db).changed).toEqual([]);
    expect(storeUrl(id)).toBe(MATTE_SPOOL);
    expect(t.db.select().from(appSettings).where(eq(appSettings.key, STORE_LINKS_FILLED_KEY)).all()).toHaveLength(1);
  });

  it("never overwrites a link someone set, and never re-fills one someone cleared", () => {
    const bambu = createBrand(t.db, { name: "Bambu Lab" }).id;
    const pasted = rawProduct(bambu, { storeUrl: "https://www.amazon.com/dp/EXAMPLE" });
    const cleared = rawProduct(bambu, { bambuColorCode: "11101", colorName: "Charcoal" });
    fillBambuStoreLinks(t.db);
    expect(storeUrl(pasted)).toBe("https://www.amazon.com/dp/EXAMPLE");
    expect(storeUrl(cleared)).toMatch(/^https:\/\/us\.store\.bambulab\.com\/products\/pla-matte\?id=\d+$/);

    updateProduct(t.db, cleared, { storeUrl: null });
    expect(fillBambuStoreLinks(t.db).changed).toEqual([]);
    expect(storeUrl(cleared)).toBeNull();

    // A link pasted over a filled one is someone's from then on.
    const replaced = rawProduct(bambu, { bambuColorCode: "11400", colorName: "Lemon Yellow" });
    fillBambuStoreLinks(t.db);
    updateProduct(t.db, replaced, { storeUrl: "https://example.com/my-lemon" });
    updateProduct(t.db, replaced, { bambuColorCode: "11100" });
    fillBambuStoreLinks(t.db);
    expect(storeUrl(replaced)).toBe("https://example.com/my-lemon");
  });

  it("keeps a filled link in step when the product's color or packaging is corrected", () => {
    const id = rawProduct(createBrand(t.db, { name: "Bambu" }).id);
    fillBambuStoreLinks(t.db);
    t.db.update(products).set({ format: "refill" }).where(eq(products.id, id)).run();
    expect(fillBambuStoreLinks(t.db).changed).toEqual([id]);
    expect(storeUrl(id)).toBe(MATTE_REFILL);
  });

  it("leaves third-party brands, unmapped lines and colors the store doesn't sell blank", () => {
    const inland = rawProduct(createBrand(t.db, { name: "Inland" }).id);
    const bambu = createBrand(t.db, { name: "Bambu" }).id;
    const tough = rawProduct(bambu, { line: "PLA Tough", bambuColorCode: "12300", colorName: "Orange" });
    const notSold = rawProduct(bambu, { line: "PETG Matte", material: "PETG", bambuColorCode: "35400", colorName: "Yellow" });
    expect(fillBambuStoreLinks(t.db).changed).toEqual([]);
    for (const id of [inland, tough, notSold]) expect(storeUrl(id)).toBeNull();
  });

  it("uses the line page when the packaging or size isn't sold as a variant", () => {
    const id = rawProduct(createBrand(t.db, { name: "Bambu" }).id, { netWeightG: 500 });
    fillBambuStoreLinks(t.db);
    expect(storeUrl(id)).toBe(MATTE);
  });

  it("leaves queuing the picture to the worker's backfill at start", () => {
    const id = rawProduct(createBrand(t.db, { name: "Bambu" }).id);
    fillBambuStoreLinks(t.db);
    expect(t.db.select().from(itemPictures).all()).toHaveLength(0);
    expect(backfillOfficial(t.db, Date.now()).queued).toBe(1);
    expect(t.db.select().from(itemPictures).where(eq(itemPictures.productId, id)).get()).toMatchObject({ pageUrl: MATTE_SPOOL, status: "pending" });
  });
});

describe("on create, materialize and link", () => {
  it("fills a new hand-made Bambu product and queues its picture", () => {
    const p = createProduct(t.db, { brandName: "Bambu", line: "PLA Matte", material: "PLA", colorName: "Ivory White", bambuColorCode: "11100", netWeightG: 1000, format: "refill" });
    expect(p.storeUrl).toBe(MATTE_REFILL);
    expect(t.db.select().from(itemPictures).where(eq(itemPictures.productId, p.id)).get()).toMatchObject({ pageUrl: MATTE_REFILL, status: "pending" });
  });

  it("keeps a link given at create, and leaves third-party products alone", () => {
    const own = createProduct(t.db, { brandName: "Bambu", line: "PLA Matte", material: "PLA", colorName: "Ivory White", netWeightG: 1000, storeUrl: "https://example.com/x" });
    expect(own.storeUrl).toBe("https://example.com/x");
    const third = createProduct(t.db, { brandName: "Dancyn 3D Prints", line: "PLA Matte", material: "PLA", colorName: "Ivory White", netWeightG: 1000 });
    expect(third.storeUrl).toBeNull();
  });

  it("treats a reused product id as new (the record of a deleted product doesn't block it)", () => {
    const first = createProduct(t.db, { brandName: "Bambu", line: "PLA Matte", material: "PLA", colorName: "Ivory White", bambuColorCode: "11100", netWeightG: 1000 });
    updateProduct(t.db, first.id, { storeUrl: null });
    deleteProductIfUnused(t.db, first.id);
    const second = createProduct(t.db, { brandName: "Bambu", line: "PLA Matte", material: "PLA", colorName: "Ivory White", bambuColorCode: "11100", netWeightG: 1000 });
    expect(second.id).toBe(first.id);
    expect(second.storeUrl).toBe(MATTE_SPOOL);
  });

  it("fills a product materialized from the catalog, per packaging", () => {
    replaceCatalog(
      t.db,
      [rec({ source: "bambustudio", sourceRef: "11100", brandName: "Bambu Lab", line: "PLA Matte", colorName: "Ivory White", makerCode: "11100", hexes: ["#FFFFFF"] })],
      { versions: ALL_VERSIONS },
    );
    const itemId = (t.sqlite.prepare("select id from catalog_items where source_ref = '11100'").get() as { id: number }).id;
    expect(materializeCatalogItem(t.db, { catalogItemId: itemId, format: "spool" }).storeUrl).toBe(MATTE_SPOOL);
    expect(materializeCatalogItem(t.db, { catalogItemId: itemId, format: "refill" }).storeUrl).toBe(MATTE_REFILL);
  });

  it("fills a hand-made product when it is linked to its catalog color", () => {
    replaceCatalog(
      t.db,
      [rec({ source: "bambustudio", sourceRef: "11100", brandName: "Bambu Lab", line: "PLA Matte", colorName: "Ivory White", makerCode: "11100" })],
      { versions: ALL_VERSIONS },
    );
    // Created without a line or code, so nothing is known yet at create.
    const p = createProduct(t.db, { brandName: "Bambu", material: "PLA", colorName: "Mystery", netWeightG: 1000 });
    expect(p.storeUrl).toBeNull();
    const itemId = (t.sqlite.prepare("select id from catalog_items where source_ref = '11100'").get() as { id: number }).id;
    expect(linkProductToCatalog(t.db, p.id, itemId).storeUrl).toBe(MATTE_SPOOL);
  });
});
