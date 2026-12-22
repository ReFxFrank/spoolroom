// Shopping list (Phase 6): automatic items from staples and accessory rules (through the one
// evaluator), manual items, ticking, removing, clearing on receive, and "Copy as text".
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { alerts } from "@/db/schema/alerts";
import { saleWatches } from "@/db/schema/sale-watch";
import { shoppingItems } from "@/db/schema/shopping";
import { evaluateAlerts } from "@/lib/alerts/evaluate";
import { setStockRule } from "@/lib/accessories/service";
import { createProduct, setStaple } from "@/lib/inventory/products";
import { changeSpoolStatus, createSpools } from "@/lib/inventory/spools";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { autoQuantity, itemLines, shoppingListText, toBuy } from "../logic";
import { loadShoppingScreen } from "../screen";
import {
  addManualItem,
  clearCheckedItems,
  clearReceivedItems,
  countToBuy,
  listShopping,
  removeShoppingItem,
  setShoppingItemChecked,
  updateShoppingItem,
} from "../service";

let t: TestDb;
const T0 = Date.UTC(2026, 11, 12, 12);
const ENV = { SPOOLROOM_PRINTER_SYNC: "0" };
const evaluate = (now: number) => evaluateAlerts(t.db, now, { env: ENV });

beforeEach(() => {
  t = openTestDb();
});
afterEach(() => t.close());

function staple(minSealed = 1, sealed = 1, storeUrl: string | null = "https://us.store.bambulab.com/products/pla-basic?id=10100") {
  const product = createProduct(t.db, {
    brandName: "Bambu Lab",
    line: "PLA Basic",
    material: "PLA",
    colorName: "Jade White",
    storeHex: "#FFFFFF",
    netWeightG: 1000,
    storeUrl,
  });
  setStaple(t.db, product.id, true, { minSealed });
  const spools = sealed > 0 ? createSpools(t.db, { productId: product.id, quantity: sealed }) : [];
  return { product, spools };
}

const openAutoItems = () => t.db.select().from(shoppingItems).all().filter((r) => r.source !== "manual" && r.doneAt === null);
const openAlerts = () => t.db.select().from(alerts).all().filter((a) => a.clearedAt === null);

describe("automatic items from staples", () => {
  it("dropping below the rule creates the list item and the alert in the same call", () => {
    const { product, spools } = staple(1, 1);
    expect(evaluate(T0).opened).toEqual([]); // baseline: nothing low yet
    expect(listShopping(t.db)).toEqual([]);

    changeSpoolStatus(t.db, spools[0].id, "open");
    const result = evaluate(T0 + 1000);

    expect(result.shopping.added).toEqual([`product:${product.id}`]);
    expect(result.opened).toHaveLength(1);
    expect(result.opened[0]).toMatchObject({ kind: "low_stock", subjectKey: `product:${product.id}`, pushStatus: "pending", discordStatus: "pending" });
    const [item] = listShopping(t.db);
    expect(item).toMatchObject({
      source: "staple",
      title: "Bambu Lab PLA Basic Jade White",
      quantity: 1,
      productId: product.id,
      storeUrl: "https://us.store.bambulab.com/products/pla-basic?id=10100",
      checked: false,
    });
    expect(item.swatch).toEqual({ colorName: "Jade White", hex: "#FFFFFF" });
    expect(countToBuy(t.db)).toBe(1);
  });

  it("is idempotent: one open item and one open alert per subject", () => {
    const { spools } = staple(1, 1);
    evaluate(T0);
    changeSpoolStatus(t.db, spools[0].id, "open");
    evaluate(T0 + 1);
    evaluate(T0 + 2);
    expect(evaluate(T0 + 3)).toMatchObject({ opened: [], cleared: 0, shopping: { added: [], restocked: [] } });
    expect(openAutoItems()).toHaveLength(1);
    expect(openAlerts()).toHaveLength(1);
  });

  it("restocking closes the item and clears the alert; the next drop fires again", () => {
    const { product, spools } = staple(1, 1);
    evaluate(T0);
    changeSpoolStatus(t.db, spools[0].id, "open");
    evaluate(T0 + 1);
    const [fresh] = createSpools(t.db, { productId: product.id });
    const restocked = evaluate(T0 + 2);
    expect(restocked.shopping.restocked).toEqual([`product:${product.id}`]);
    expect(restocked.cleared).toBe(1);
    expect(listShopping(t.db)).toEqual([]);
    expect(t.db.select().from(shoppingItems).all()[0]).toMatchObject({ doneReason: "restocked", doneAt: T0 + 2 });

    changeSpoolStatus(t.db, fresh.id, "open");
    const again = evaluate(T0 + 3);
    expect(again.opened).toHaveLength(1);
    expect(t.db.select().from(alerts).all()).toHaveLength(2);
    expect(listShopping(t.db)).toHaveLength(1);
  });

  it("suggests what it takes to get back to the minimum, until someone changes the quantity", () => {
    const { spools } = staple(3, 2);
    evaluate(T0);
    const [item] = listShopping(t.db);
    expect(item.quantity).toBe(1); // 2 sealed, keep 3
    changeSpoolStatus(t.db, spools[0].id, "open");
    evaluate(T0 + 1);
    expect(listShopping(t.db)[0].quantity).toBe(2);
    updateShoppingItem(t.db, item.id, { quantity: 5 });
    changeSpoolStatus(t.db, spools[1].id, "open");
    evaluate(T0 + 2);
    expect(listShopping(t.db)[0].quantity).toBe(5);
    expect(() => updateShoppingItem(t.db, item.id, { storeUrl: "https://example.com" })).toThrow(/catalog/);
  });

  it("removing an automatic item hides it until restocked (it doesn't come straight back)", () => {
    const { product, spools } = staple(1, 1);
    evaluate(T0);
    changeSpoolStatus(t.db, spools[0].id, "open");
    evaluate(T0 + 1);
    removeShoppingItem(t.db, listShopping(t.db)[0].id, T0 + 2);
    evaluate(T0 + 3);
    expect(listShopping(t.db)).toEqual([]);
    expect(openAutoItems()).toHaveLength(1); // still open, hidden
    const [fresh] = createSpools(t.db, { productId: product.id });
    evaluate(T0 + 4);
    expect(openAutoItems()).toHaveLength(0);
    changeSpoolStatus(t.db, fresh.id, "open");
    evaluate(T0 + 5);
    expect(listShopping(t.db)).toHaveLength(1);
  });

  it("third-party staples work the same, without a store link", () => {
    const product = createProduct(t.db, { brandName: "eSUN", material: "PETG", colorName: "Grey", netWeightG: 1000 });
    setStaple(t.db, product.id, true, { minSealed: 1 });
    evaluate(T0);
    expect(listShopping(t.db)).toEqual([expect.objectContaining({ title: "eSUN PETG Grey", storeUrl: null, swatch: { colorName: "Grey", hex: null } })]);
  });

  it("hotend and plate specs below their stock rule are on the list too", () => {
    evaluate(T0);
    setStockRule(t.db, { kind: "hotend", nozzleDiameterMm: 0.4, nozzleMaterial: "hardened_steel", minInStock: 2 });
    const r = evaluate(T0 + 1);
    expect(r.opened).toEqual([expect.objectContaining({ kind: "accessory_low", subjectKey: "accessory:hotend:0.4:hardened_steel" })]);
    expect(listShopping(t.db)).toEqual([expect.objectContaining({ source: "accessory", title: "0.4 mm hardened steel hotend", quantity: 2, storeUrl: null })]);
  });
});

describe("manual items", () => {
  it("adds free text with a quantity, link and note; a product without a name uses its label and store link", () => {
    const { product } = staple(0, 0);
    const glue = addManualItem(t.db, { title: " Glue sticks ", quantity: "3", storeUrl: "https://example.com/glue", note: "purple" }, 7, T0);
    expect(glue).toMatchObject({ title: "Glue sticks", quantity: 3, createdByMemberId: 7, source: "manual", subjectKey: null });
    addManualItem(t.db, { productId: String(product.id) }, null, T0 + 1);
    const list = listShopping(t.db);
    expect(list.map((i) => [i.title, i.quantity, i.storeUrl])).toEqual([
      ["Glue sticks", 3, "https://example.com/glue"],
      ["Bambu Lab PLA Basic Jade White", 1, "https://us.store.bambulab.com/products/pla-basic?id=10100"],
    ]);
  });

  it("refuses an empty item, a non-web link and a silly quantity", () => {
    expect(() => addManualItem(t.db, { title: "  " }, null)).toThrow(/Type what to buy/);
    expect(() => addManualItem(t.db, { title: "x", storeUrl: "javascript:alert(1)" }, null)).toThrow(/https/);
    expect(() => addManualItem(t.db, { title: "x", quantity: "0" }, null)).toThrow();
    expect(() => addManualItem(t.db, { title: "x", quantity: "1000" }, null)).toThrow();
    expect(() => addManualItem(t.db, { productId: 999 }, null)).toThrow(/doesn't exist/);
  });

  it("ticks off, clears ticked items and closes manual items when their product is received", () => {
    const { product } = staple(0, 0);
    const a = addManualItem(t.db, { title: "Nozzle wipes" }, null, T0);
    const b = addManualItem(t.db, { productId: product.id }, null, T0 + 1);
    setShoppingItemChecked(t.db, a.id, true, 3, T0 + 2);
    expect(listShopping(t.db).map((i) => [i.title, i.checked])).toEqual([
      ["Bambu Lab PLA Basic Jade White", false],
      ["Nozzle wipes", true],
    ]);
    expect(countToBuy(t.db)).toBe(1);
    expect(clearCheckedItems(t.db, T0 + 3)).toBe(1);
    expect(clearReceivedItems(t.db, [product.id], T0 + 4)).toBe(1);
    expect(listShopping(t.db)).toEqual([]);
    expect(t.db.select().from(shoppingItems).all().map((r) => [r.id, r.doneReason])).toEqual([
      [a.id, "cleared"],
      [b.id, "received"],
    ]);
    expect(() => setShoppingItemChecked(t.db, b.id, true, null)).toThrow(/isn't on the list/);
  });
});

describe("copy as text", () => {
  it("lists what is still to buy with quantities, notes and links", () => {
    const text = shoppingListText([
      { title: "Bambu Lab PLA Basic Jade White", quantity: 2, storeUrl: "https://us.store.bambulab.com/x", checked: false, note: null },
      { title: "Glue", quantity: 1, storeUrl: null, checked: false, note: "purple" },
      { title: "Already in the cart", quantity: 1, storeUrl: null, checked: true, note: null },
    ]);
    expect(text).toBe(
      ["SPOOLROOM shopping list", "- 2 × Bambu Lab PLA Basic Jade White: https://us.store.bambulab.com/x", "- 1 × Glue (purple)"].join("\n"),
    );
    expect(shoppingListText([])).toBe("SPOOLROOM shopping list: nothing to buy.");
  });

  it("autoQuantity is at least 1", () => {
    expect(autoQuantity(1, 0)).toBe(1);
    expect(autoQuantity(3, 1)).toBe(2);
    expect(autoQuantity(1, 5)).toBe(1);
  });
});

describe("what a row shows", () => {
  it("fills the spool with what is on hand, and names the product under its color", () => {
    const { product, spools } = staple(3, 2);
    for (const s of spools) changeSpoolStatus(t.db, s.id, "open");
    changeSpoolStatus(t.db, spools[0].id, "empty");
    const [item] = loadShoppingScreen(t.db, null, T0).items;
    expect(item.thumb).toMatchObject({ remainingG: 1000, initialNetG: 1000, format: "spool", storeHex: "#FFFFFF" });
    expect(item.product).toEqual({ label: "Bambu Lab PLA Basic Jade White", line: "Bambu Lab PLA Basic" });
    expect(itemLines(item)).toEqual({ name: "Jade White", sub: "Bambu Lab PLA Basic" });
    changeSpoolStatus(t.db, spools[1].id, "empty");
    expect(loadShoppingScreen(t.db, null, T0 + 1).items.find((i) => i.productId === product.id)?.thumb?.remainingG).toBe(0);
  });

  it("shows the store price only for the product's own page", () => {
    const { product } = staple(1, 0);
    const read = { host: "us.store.bambulab.com", status: "ok" as const, currency: "USD", available: true, readAt: T0, nextCheckAt: T0, createdAt: T0, updatedAt: T0 };
    t.db.insert(saleWatches).values({ ...read, productId: product.id, pageUrl: product.storeUrl!, priceCents: 1899, saleFromCents: 2499 }).run();
    const own = addManualItem(t.db, { productId: product.id, storeUrl: "https://shop.example.com/white" }, null, T0);
    const { items } = loadShoppingScreen(t.db, null, T0);
    expect(items.find((i) => i.source === "staple")?.price).toEqual({ cents: 1899, currency: "USD", wasCents: 2499 });
    expect(items.find((i) => i.id === own.id)?.price).toBeNull();
  });

  it("draws a hotend from its spec when there is none left to photograph", () => {
    setStockRule(t.db, { kind: "hotend", nozzleDiameterMm: 0.4, nozzleMaterial: "hardened_steel", minInStock: 1 }, T0);
    const [item] = loadShoppingScreen(t.db, null, T0).items;
    expect(item.part).toEqual({ picture: null, drawing: { kind: "hotend", diameterMm: 0.4, material: "hardened_steel", highFlow: false } });
    expect(item.thumb).toBeNull();
  });

  it("keeps a title of its own and counts what is still to buy", () => {
    const product = { label: "Bambu Lab PLA Basic Jade White", line: "Bambu Lab PLA Basic" };
    const swatch = { colorName: "Jade White", hex: "#FFFFFF" };
    expect(itemLines({ title: "White for the lamp", product, swatch, suggestion: null })).toEqual({ name: "White for the lamp", sub: product.label });
    expect(itemLines({ title: "PLA Basic Jade White · any brand", product, swatch, suggestion: { groupId: 1, buyLabel: product.label, others: [] } })).toEqual({
      name: "PLA Basic Jade White · any brand",
      sub: null,
    });
    expect(itemLines({ title: "Glue sticks", product: null, swatch: null, suggestion: null })).toEqual({ name: "Glue sticks", sub: null });
    expect(toBuy([{ quantity: 2, checked: false }, { quantity: 1, checked: false }, { quantity: 9, checked: true }])).toEqual({ pieces: 3, items: 2 });
  });
});
