// Reorder links: what each kind of store link turns into, quantities, grouping and the fallbacks.
import { describe, expect, it } from "vitest";
import { groupText, parseStoreUrl, planReorder, shopifyCartUrl, type ReorderLineInput } from "../links";

const BAMBU_A = "https://us.store.bambulab.com/products/pla-basic-filament?id=41195746295944";
const BAMBU_B = "https://us.store.bambulab.com/products/pla-matte?id=40475105460360";
const BAMBU_PAGE = "https://us.store.bambulab.com/products/pla-silk-multi-color";
const SHOP_A = "https://biqu.equipment/products/panda-build-plate?variant=44444444444";
const SHOP_B = "https://biqu.equipment/products/other-thing?variant=55555555555";

const l = (key: string, quantity: number, storeUrl: string | null, label = key): ReorderLineInput => ({ key, label, quantity, storeUrl });

describe("parseStoreUrl", () => {
  it("classifies the Bambu US store, Shopify product links and plain pages", () => {
    expect(parseStoreUrl(BAMBU_A)).toMatchObject({ kind: "bambu-us", variantId: "41195746295944", host: "us.store.bambulab.com" });
    expect(parseStoreUrl(BAMBU_PAGE)).toMatchObject({ kind: "bambu-us", variantId: null });
    expect(parseStoreUrl(SHOP_A)).toMatchObject({ kind: "shopify", variantId: "44444444444", origin: "https://biqu.equipment" });
    expect(parseStoreUrl("https://shop.example.com/products/x-y/?variant=123456789&utm=1")).toMatchObject({ kind: "shopify" });
    expect(parseStoreUrl("https://shop.example.com/en-us/products/x?variant=123456789")).toMatchObject({ kind: "shopify" });
  });

  it("treats everything that isn't a Shopify product + numeric variant as a plain page", () => {
    expect(parseStoreUrl("https://shop.example.com/products/x")).toMatchObject({ kind: "page" });
    expect(parseStoreUrl("https://shop.example.com/products/x?variant=abc")).toMatchObject({ kind: "page" });
    expect(parseStoreUrl("https://shop.example.com/p/x?variant=123456789")).toMatchObject({ kind: "page" });
    expect(parseStoreUrl("http://shop.example.com/products/x?variant=123456789")).toMatchObject({ kind: "page" }); // no cart over http
    expect(parseStoreUrl("https://www.amazon.com/dp/B000")).toMatchObject({ kind: "page", host: "www.amazon.com" });
  });

  it("refuses anything that isn't a usable http(s) address", () => {
    for (const bad of [null, "", "  ", "javascript:alert(1)", "ftp://x.test/a", "not a url", "https://u:p@shop.example.com/products/x?variant=123456789"]) {
      expect(parseStoreUrl(bad)).toBeNull();
    }
  });
});

describe("shopifyCartUrl", () => {
  it("joins variant:quantity pairs, summing a variant that appears twice, clamped to 999", () => {
    expect(shopifyCartUrl("https://s.test", [{ variantId: "111111", quantity: 2 }, { variantId: "222222", quantity: 1 }, { variantId: "111111", quantity: 3 }])).toBe(
      "https://s.test/cart/111111:5,222222:1",
    );
    expect(shopifyCartUrl("https://s.test", [{ variantId: "111111", quantity: 900 }, { variantId: "111111", quantity: 900 }])).toBe("https://s.test/cart/111111:999");
  });
  it("is null with nothing to buy", () => {
    expect(shopifyCartUrl("https://s.test", [])).toBeNull();
    expect(shopifyCartUrl("https://s.test", [{ variantId: "111111", quantity: 0 }])).toBeNull();
  });
});

describe("planReorder", () => {
  it("Bambu: one group, no cart link, every line keeps its own exact page with the quantity", () => {
    const plan = planReorder([l("a", 2, BAMBU_A), l("b", 1, BAMBU_B), l("c", 3, BAMBU_PAGE)]);
    expect(plan.groups).toHaveLength(1);
    const g = plan.groups[0];
    expect(g).toMatchObject({ id: "us.store.bambulab.com", label: "Bambu Lab US store", kind: "bambu-us", cartUrl: null });
    expect(g.lines.map((x) => [x.key, x.quantity, x.pageUrl, x.inCart])).toEqual([
      ["a", 2, BAMBU_A, false],
      ["b", 1, BAMBU_B, false],
      ["c", 3, BAMBU_PAGE, false],
    ]);
    expect(g.howItWorks).toMatch(/no multi-item cart link/);
  });

  it("Shopify: one cart permalink with every variant and quantity; a line without a variant keeps its page", () => {
    const plan = planReorder([l("a", 2, SHOP_A), l("b", 1, SHOP_B), l("c", 4, "https://biqu.equipment/products/no-variant")]);
    expect(plan.groups).toHaveLength(1);
    const g = plan.groups[0];
    expect(g.kind).toBe("shopify");
    expect(g.cartUrl).toBe("https://biqu.equipment/cart/44444444444:2,55555555555:1");
    expect(g.lines.map((x) => [x.key, x.inCart])).toEqual([["a", true], ["b", true], ["c", false]]);
  });

  it("a Shopify line seen after a plain page on the same host still makes the group a cart", () => {
    const plan = planReorder([l("x", 1, "https://biqu.equipment/collections/all"), l("a", 1, SHOP_A)]);
    expect(plan.groups[0].cartUrl).toBe("https://biqu.equipment/cart/44444444444:1");
  });

  it("splits stores and lists lines with no link last, never inventing a URL", () => {
    const plan = planReorder([l("a", 1, BAMBU_A), l("s", 2, SHOP_A), l("n", 5, null), l("j", 1, "javascript:alert(1)"), l("p", 1, "https://www.example.org/filament")]);
    expect(plan.groups.map((g) => g.id)).toEqual(["us.store.bambulab.com", "biqu.equipment", "www.example.org"]);
    expect(plan.groups[2]).toMatchObject({ kind: "page", label: "example.org", cartUrl: null });
    expect(plan.noLink).toEqual([
      { key: "n", label: "n", quantity: 5 },
      { key: "j", label: "j", quantity: 1 },
    ]);
  });

  it("quantity 0 (or less) removes a line; fractions and huge values are normalized", () => {
    const plan = planReorder([l("a", 0, BAMBU_A), l("b", -3, BAMBU_B), l("c", 2.9, SHOP_A), l("d", 5000, SHOP_B), l("e", Number.NaN, null)]);
    expect(plan.groups).toHaveLength(1);
    expect(plan.groups[0].cartUrl).toBe("https://biqu.equipment/cart/44444444444:2,55555555555:999");
    expect(plan.noLink).toEqual([]);
  });
});

describe("groupText", () => {
  it("lists the cart link and one line per item", () => {
    const g = planReorder([l("a", 2, SHOP_A, "BIQU Panda plate"), l("b", 1, SHOP_B, "Other")]).groups[0];
    expect(groupText(g).split("\n")).toEqual([
      "biqu.equipment",
      "Cart: https://biqu.equipment/cart/44444444444:2,55555555555:1",
      `- 2 × BIQU Panda plate: ${SHOP_A}`,
      `- 1 × Other: ${SHOP_B}`,
    ]);
  });
});
