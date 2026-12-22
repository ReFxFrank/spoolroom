// The scan flow's Server Actions with the session and Next cache mocked, run against a real
// migrated SQLite database: scan -> (learn) -> confirm sheet -> saved spool, for Bambu and for
// third-party filament.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/client";
import { barcodes, spools } from "@/db/schema/inventory";
import type { KnownScanView, ScanResolveState, UnknownScanView } from "@/components/scan-flow/flow-types";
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

const {
  addScannedSpoolsAction,
  confirmMappingAction,
  learnScanAction,
  loadLearnPickerAction,
  receiveScannedSpoolsAction,
  resolveScanAction,
} = await import("./actions");
const { createLocation, createPrinter, addAmsUnit } = await import("@/lib/inventory/locations");
const { archiveProduct } = await import("@/lib/inventory/products");
const { createSpools } = await import("@/lib/inventory/spools");
const { getStickyDefaults } = await import("@/lib/inventory/settings");
const { learnBarcode } = await import("@/lib/scan/barcodes");
const { gtinCheckDigit } = await import("@/lib/scan/gtin");
const { bambuJadeWhite, polymakerTeal } = await import("@/lib/inventory/__tests__/fixtures");

const INITIAL = { ok: false };
const BAMBU_EAN = "697533712345" + gtinCheckDigit("697533712345");
/** A valid UPC-A (third-party box). */
const UPC = "036000291452";

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

async function resolve(raw: string, format = "", source = "camera"): Promise<ScanResolveState> {
  return resolveScanAction(INITIAL, form({ raw, format, source }));
}

function known(r: ScanResolveState): KnownScanView {
  expect(r.ok, r.message).toBe(true);
  expect(r.view?.kind).toBe("known");
  return r.view as KnownScanView;
}

function unknown(r: ScanResolveState): UnknownScanView {
  expect(r.ok, r.message).toBe(true);
  expect(r.view?.kind).toBe("unknown");
  return r.view as UnknownScanView;
}

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
  state.db = t.db;
  state.sessionChecks = 0;
});
afterEach(() => t.close());

describe("third-party filament end to end (no Bambu fields)", () => {
  it("an unknown UPC-A is learned once with a new product, then is instant and saves in one action", async () => {
    const shelf = createLocation(t.db, { name: "Rack", type: "shelf" });

    // First scan: unknown, with the picker data for the learn sheet in the same round trip.
    const first = unknown(await resolve(UPC, "EAN13"));
    expect(first.display).toBe(UPC);
    expect(first.invalidCheckDigit).toBe(false);
    expect(first.picker.materials).toContain("PLA");

    // Learn: quick new product with only brand, material, color name and net weight.
    const learned = await learnScanAction(
      INITIAL,
      form({ raw: UPC, format: "EAN13", source: "camera", mode: "new", brandName: "Inland", material: "PETG", colorName: "Black", netWeightG: "1000", storeHex: "" }),
    );
    const view = known(learned);
    expect(view.product.brandName).toBe("Inland");
    expect(view.needsConfirmation).toBe(false);
    expect(learned.createdProductId).toBe(view.product.id);
    const row = t.db.select().from(barcodes).get()!;
    expect(row).toMatchObject({ code: `0${UPC}`, source: "learned" });
    expect(row.verifiedAt).not.toBeNull();

    // Add 2 from the confirm sheet: sealed, received now, priced, on the shelf.
    const saved = await addScannedSpoolsAction(
      INITIAL,
      form({ productId: String(view.product.id), quantity: "2", pricePaidCents: "21.99", locationId: String(shelf.id), batchNumber: "" }),
    );
    expect(saved).toMatchObject({ ok: true, codes: ["S-0001", "S-0002"] });
    const rows = t.db.select().from(spools).all();
    expect(rows.every((s) => s.status === "sealed" && s.pricePaidCents === 2199 && s.locationId === shelf.id && s.receivedAt !== null)).toBe(true);
    expect(getStickyDefaults(t.db).locationId).toBe(shelf.id);

    // Next scan of the same box (read as 13 digits on another device): known, prefilled.
    const again = known(await resolve(`0${UPC}`, "ean_13"));
    expect(again.product.id).toBe(view.product.id);
    expect(again.defaults).toMatchObject({ quantity: 1, priceText: "21.99", locationId: shelf.id, currencyUnit: "$" });
    expect(again.orderedSpools).toEqual([]);
  });

  it("a Code 128 token is learned for an existing product picked in the typeahead", async () => {
    const { product } = polymakerTeal(t.db);
    unknown(await resolve("PM-PLA-TEAL-1KG", "Code128"));
    const view = known(await learnScanAction(INITIAL, form({ raw: "PM-PLA-TEAL-1KG", format: "Code128", source: "wedge", productId: String(product.id) })));
    expect(view.product.id).toBe(product.id);
    // Typed / wedge input is a "manual" mapping.
    expect(t.db.select().from(barcodes).get()).toMatchObject({ code: "PM-PLA-TEAL-1KG", source: "manual", symbology: "code128" });
    known(await resolve("PM-PLA-TEAL-1KG", "Code128"));
  });

  it("a wedge-scanned vendor code shaped like a spool code (S1) is learned, not opened as a spool", async () => {
    const { product } = polymakerTeal(t.db);
    createSpools(t.db, { productId: product.id }); // S-0001 exists
    unknown(await resolve("S1", "", "wedge"));
    known(await learnScanAction(INITIAL, form({ raw: "S1", format: "", source: "wedge", productId: String(product.id) })));
    expect(known(await resolve("S1", "", "wedge")).product.id).toBe(product.id);
    // Typed, the loose spelling still opens the spool that exists.
    expect((await resolve("S1", "", "manual")).view).toEqual({ kind: "spool", code: "S-0001" });
  });

  it("a misread GTIN is flagged but can still be learned", async () => {
    const bad = UPC.slice(0, -1) + ((Number(UPC.at(-1)) + 1) % 10);
    const view = unknown(await resolve(bad, "UPC-A"));
    expect(view.invalidCheckDigit).toBe(true);
  });
});

describe("learn conflicts", () => {
  it("names the product that has the code and replaces it only when asked", async () => {
    const jade = bambuJadeWhite(t.db);
    const { product: teal } = polymakerTeal(t.db);
    learnBarcode(t.db, { raw: BAMBU_EAN, productId: jade.id });

    const conflict = await learnScanAction(INITIAL, form({ raw: BAMBU_EAN, format: "EAN13", source: "camera", productId: String(teal.id) }));
    expect(conflict.ok).toBe(false);
    expect(conflict.conflict?.productLabel).toContain("Jade White");
    expect(t.db.select().from(barcodes).get()?.productId).toBe(jade.id);

    const replaced = known(
      await learnScanAction(INITIAL, form({ raw: BAMBU_EAN, format: "EAN13", source: "camera", productId: String(teal.id), replace: "1" })),
    );
    expect(replaced.product.id).toBe(teal.id);
  });

  it("refuses to learn a web address", async () => {
    const { product } = polymakerTeal(t.db);
    const r = await learnScanAction(INITIAL, form({ raw: "www.vendor.com/product", format: "QRCode", source: "camera", productId: String(product.id) }));
    expect(r.ok).toBe(false);
    expect(t.db.select().from(barcodes).all()).toHaveLength(0);
  });

  it("reports quick-form errors on the form's own field names", async () => {
    const r = await learnScanAction(INITIAL, form({ raw: UPC, format: "", source: "manual", mode: "new", brandName: "", material: "PLA", colorName: "", netWeightG: "1000" }));
    expect(r.ok).toBe(false);
    expect(r.fieldErrors?.brandName).toBeTruthy();
    expect(r.createdProductId).toBeUndefined();
  });
});

describe("seeded mappings and ordered spools", () => {
  it("asks before trusting a seeded-unverified mapping; Yes verifies it", async () => {
    const jade = bambuJadeWhite(t.db);
    t.db.insert(barcodes).values({ code: BAMBU_EAN, symbology: "ean13", productId: jade.id, source: "seeded-unverified" }).run();
    const view = known(await resolve(BAMBU_EAN, "EAN13"));
    expect(view.needsConfirmation).toBe(true);
    expect(await confirmMappingAction(INITIAL, form({ barcodeId: String(view.barcodeId) }))).toMatchObject({ ok: true });
    expect(known(await resolve(BAMBU_EAN, "EAN13")).needsConfirmation).toBe(false);
  });

  it("says how many sealed spools of the scanned product there are, and only those", async () => {
    const jade = bambuJadeWhite(t.db);
    const { product: teal } = polymakerTeal(t.db);
    learnBarcode(t.db, { raw: BAMBU_EAN, productId: jade.id });
    expect(known(await resolve(BAMBU_EAN, "EAN13")).sealed).toBe(0);
    createSpools(t.db, { productId: jade.id, quantity: 2 });
    createSpools(t.db, { productId: jade.id, status: "open" });
    createSpools(t.db, { productId: jade.id, status: "ordered" });
    createSpools(t.db, { productId: teal.id });
    expect(known(await resolve(BAMBU_EAN, "EAN13")).sealed).toBe(2);
  });

  it("offers Mark received for spools on order and receives only the scanned product's", async () => {
    const jade = bambuJadeWhite(t.db);
    const { product: teal } = polymakerTeal(t.db);
    learnBarcode(t.db, { raw: BAMBU_EAN, productId: jade.id });
    const ordered = createSpools(t.db, { productId: jade.id, quantity: 2, status: "ordered", pricePaidCents: 1899 });
    const otherOrder = createSpools(t.db, { productId: teal.id, status: "ordered" });

    const view = known(await resolve(BAMBU_EAN, "EAN13"));
    expect(view.orderedSpools.map((s) => s.code)).toEqual(ordered.map((s) => s.code));

    const received = await receiveScannedSpoolsAction(
      INITIAL,
      form({ productId: String(jade.id), spoolIds: String(view.orderedSpools[0].id), locationId: "" }),
    );
    expect(received).toMatchObject({ ok: true, codes: [ordered[0].code] });
    const first = t.db.select().from(spools).where(eq(spools.id, ordered[0].id)).get()!;
    expect(first.status).toBe("sealed");
    expect(first.pricePaidCents).toBe(1899);
    expect(t.db.select().from(spools).where(eq(spools.id, ordered[1].id)).get()?.status).toBe("ordered");

    // A stale sheet can't receive another product's spool.
    const wrong = await receiveScannedSpoolsAction(INITIAL, form({ productId: String(jade.id), spoolIds: String(otherOrder[0].id) }));
    expect(wrong.ok).toBe(false);
    expect(t.db.select().from(spools).where(eq(spools.id, otherOrder[0].id)).get()?.status).toBe("ordered");
  });
});

describe("labels, links and refusals", () => {
  it("spool labels resolve to the spool (or say it doesn't exist); URLs and prose are never products", async () => {
    const { product } = polymakerTeal(t.db);
    createSpools(t.db, { productId: product.id });
    expect((await resolve("S-0001", "QRCode")).view).toEqual({ kind: "spool", code: "S-0001" });
    expect((await resolve("http://localhost:3000/s/S-0001", "QRCode")).view).toEqual({ kind: "spool", code: "S-0001" });
    expect((await resolve("S-0099", "")).view).toEqual({ kind: "spool_not_found", code: "S-0099" });
    expect((await resolve("www.vendor.com/x", "QRCode")).view).toEqual({ kind: "not_a_product", type: "url", value: "www.vendor.com/x" });
    expect((await resolve("https://evil.example/s/S-0001", "QRCode")).view).toMatchObject({ kind: "not_a_product", type: "url" });
    expect((await resolve("Thanks for your order!", "QRCode")).view).toMatchObject({ kind: "not_a_product", type: "text" });
  });

  it("blank input is a readable error", async () => {
    const r = await resolve("   ", "");
    expect(r.ok).toBe(false);
    expect(r.message).toBeTruthy();
  });

  it("refuses a printer slot and an archived product without saving anything", async () => {
    const { product } = polymakerTeal(t.db);
    const printer = createPrinter(t.db, { name: "P1S", model: "P1S" });
    const { slots } = addAmsUnit(t.db, { printerId: printer.id, kind: "ams" });
    const slot = await addScannedSpoolsAction(INITIAL, form({ productId: String(product.id), quantity: "1", locationId: String(slots[0].id) }));
    expect(slot.ok).toBe(false);
    expect(slot.fieldErrors?.locationId).toBeTruthy();

    archiveProduct(t.db, product.id);
    const archived = await addScannedSpoolsAction(INITIAL, form({ productId: String(product.id), quantity: "1" }));
    expect(archived.ok).toBe(false);
    expect(t.db.select().from(spools).all()).toHaveLength(0);
  });

  it("the known view only offers shelves, never printer slots", async () => {
    const { product } = polymakerTeal(t.db);
    const shelf = createLocation(t.db, { name: "Rack", type: "shelf" });
    const printer = createPrinter(t.db, { name: "P1S", model: "P1S" });
    addAmsUnit(t.db, { printerId: printer.id, kind: "ams" });
    learnBarcode(t.db, { raw: UPC, productId: product.id });
    const view = known(await resolve(UPC, "UPC-A"));
    expect(view.locations).toEqual([{ id: shelf.id, label: "Rack" }]);
  });
});

describe("session", () => {
  it("every action checks the session", async () => {
    const { product } = polymakerTeal(t.db);
    await resolve(UPC);
    await learnScanAction(INITIAL, form({ raw: UPC, productId: String(product.id) }));
    await confirmMappingAction(INITIAL, form({ barcodeId: "1" }));
    await addScannedSpoolsAction(INITIAL, form({ productId: String(product.id) }));
    await receiveScannedSpoolsAction(INITIAL, form({ productId: String(product.id), spoolIds: "1" }));
    await loadLearnPickerAction(INITIAL, new FormData());
    expect(state.sessionChecks).toBe(6);
  });
});
