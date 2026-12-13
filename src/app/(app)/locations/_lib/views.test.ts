import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openTestDb, type TestDb } from "../../../../../test/db/test-db";
import { createBrand } from "@/lib/inventory/brands";
import { addAmsUnit, createLocation, createPrinter, getPrinter, listLocationTree } from "@/lib/inventory/locations";
import { createProduct } from "@/lib/inventory/products";
import { createSpools, listSpools, moveSpool } from "@/lib/inventory/spools";
import { parentOptions } from "./parents";
import { itemPictures } from "@/db/schema/pictures";
import { slotPictures, swatchHexOf, toSlotCandidates, toUnitItems } from "./views";

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
});
afterEach(() => t.close());

/** A third-party product: brand, material, color name, net weight only. */
function teal() {
  const brand = createBrand(t.db, { name: "Polymaker" });
  return createProduct(t.db, { brandId: brand.id, material: "PLA", colorName: "Teal", storeHex: "#00807F", netWeightG: 1000 });
}

describe("swatchHexOf", () => {
  it("uses the store hex for solid colors and every hex for multi-color filament", () => {
    expect(swatchHexOf({ storeHex: "#FFFFFF", colorHexes: [] })).toBe("#FFFFFF");
    expect(swatchHexOf({ storeHex: null, colorHexes: ["#112233"] })).toBe("#112233");
    expect(swatchHexOf({ storeHex: "#FF0000", colorHexes: ["#FF0000", "#0000FF"] })).toEqual(["#FF0000", "#0000FF"]);
    expect(swatchHexOf({ storeHex: null, colorHexes: [] })).toBeNull();
  });
});

describe("toUnitItems", () => {
  it("lists each tray with its spool, and short slot names", () => {
    const printer = createPrinter(t.db, { name: "P1S", model: "P1S" });
    const { slots } = addAmsUnit(t.db, { printerId: printer.id, kind: "ams" });
    addAmsUnit(t.db, { printerId: printer.id, kind: "external" });
    const [spool] = createSpools(t.db, { productId: teal().id, quantity: 1, status: "open" });
    moveSpool(t.db, spool.id, slots[1].id);

    const units = toUnitItems(getPrinter(t.db, printer.id)!);
    expect(units).toHaveLength(2);
    const [ams, ext] = units;
    expect(ams.kindLabel).toBe("AMS");
    expect(ams.slots.map((s) => s.shortName)).toEqual(["Slot 1", "Slot 2", "Slot 3", "Slot 4"]);
    expect(ams.slots[1].name).toBe("P1S · AMS 1 · Slot 2");
    expect(ams.slots[1].spool).toMatchObject({ code: spool.code, colorName: "Teal", swatchHex: "#00807F", status: "loaded" });
    expect(ams.slots[0].spool).toBeNull();
    expect(ext.slots).toHaveLength(1);
    expect(ext.slots[0].shortName).toBe("External");
  });

  it("gives a filled slot its product picture (one query for all printers) or the drawn spool, an empty slot none", () => {
    const printer = createPrinter(t.db, { name: "P1S", model: "P1S" });
    const { slots } = addAmsUnit(t.db, { printerId: printer.id, kind: "ams" });
    const product = teal();
    const [a, b] = createSpools(t.db, { productId: product.id, quantity: 2, status: "open" });
    moveSpool(t.db, a.id, slots[0].id);
    moveSpool(t.db, b.id, slots[2].id);

    // No picture yet: the drawn spool in the product's hex (third-party product).
    let [ams] = toUnitItems(getPrinter(t.db, printer.id)!, slotPictures(t.db, [getPrinter(t.db, printer.id)!]));
    expect(ams.slots[0]).toMatchObject({ picture: null, drawing: { kind: "filament", hexes: ["#00807F"], format: "spool" } });
    expect(ams.slots[1]).toMatchObject({ picture: null, drawing: null });

    t.db.insert(itemPictures).values({ productId: product.id, source: "own", ownKind: "upload", status: "ready", fileKey: "a".repeat(32), width: 256, height: 256 }).run();
    const p = getPrinter(t.db, printer.id)!;
    [ams] = toUnitItems(p, slotPictures(t.db, [p]));
    expect(ams.slots[0].picture).toMatchObject({ key: "a".repeat(32), source: "own" });
    expect(ams.slots[2].picture).toMatchObject({ key: "a".repeat(32) });
    expect(ams.slots[1].picture).toBeNull();
  });
});

describe("toSlotCandidates", () => {
  it("offers open, then sealed, then loaded spools, and never ordered, empty or archived ones", () => {
    const product = teal();
    const printer = createPrinter(t.db, { name: "A1 mini", model: "A1 mini" });
    const { slots } = addAmsUnit(t.db, { printerId: printer.id, kind: "ams_lite" });
    const [sealed] = createSpools(t.db, { productId: product.id, status: "sealed" });
    const [open] = createSpools(t.db, { productId: product.id, status: "open" });
    const [loaded] = createSpools(t.db, { productId: product.id, status: "open" });
    moveSpool(t.db, loaded.id, slots[0].id);
    createSpools(t.db, { productId: product.id, status: "ordered" });

    const candidates = toSlotCandidates(listSpools(t.db, { status: ["ordered", "sealed", "open", "loaded", "empty"] }));
    expect(candidates.map((c) => c.id)).toEqual([open.id, sealed.id, loaded.id]);
    const inSlot = candidates.find((c) => c.id === loaded.id)!;
    expect(inSlot.inSlot).toBe(true);
    expect(inSlot.locationLabel).toBe("A1 mini · AMS lite · Slot 1");
    expect(candidates[0].searchText).toContain("polymaker");
    expect(candidates[0].searchText).toContain(open.code.replace("-", "").toLowerCase());
  });
});

describe("parentOptions", () => {
  it("lists hand-made locations by path and leaves out a location's own subtree", () => {
    const garage = createLocation(t.db, { name: "Garage", type: "other" });
    const shelf = createLocation(t.db, { name: "Shelf A", type: "shelf", parentId: garage.id });
    const box = createLocation(t.db, { name: "Dry box 2", type: "dry_box", parentId: shelf.id });
    createLocation(t.db, { name: "Office", type: "shelf" });

    const tree = listLocationTree(t.db);
    expect(parentOptions(tree).map((o) => o.label)).toEqual([
      "Garage",
      "Garage › Shelf A",
      "Garage › Shelf A › Dry box 2",
      "Office",
    ]);
    expect(parentOptions(tree, shelf.id).map((o) => o.id)).not.toContain(box.id);
    expect(parentOptions(tree, shelf.id).map((o) => o.label)).toEqual(["Garage", "Office"]);
  });
});
