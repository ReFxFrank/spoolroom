import { expect, it } from "vitest";
import type { StapleGroupItem } from "@/lib/inventory/staple-groups";
import type { StapleItem } from "@/lib/inventory/summary";
import { lowStaples, stapleEntries } from "./staples";

const stock = (label: string, low: boolean, sealed: number) => ({ label, low, sealed, remainingG: 500, ordered: 0, forecast: { daysLeft: null } });
const product = (productId: number, label: string, low: boolean, sealed: number) =>
  ({ ...stock(label, low, sealed), productId, line: "PLA Matte", material: "PLA", colorName: label }) as unknown as StapleItem;
const group = (groupId: number, label: string, low: boolean, sealed: number, buy: number | null) =>
  ({ ...stock(label, low, sealed), groupId, typeLabel: "PETG", colorLabel: label, suggested: buy === null ? null : { productId: buy } }) as unknown as StapleGroupItem;

it("mixes products and any-brand rules, low ones first, and says what to buy", () => {
  const entries = stapleEntries({
    staples: [product(1, "White", false, 4), product(2, "Black", true, 1), product(3, "Amber", false, 2)],
    stapleGroups: [group(1, "Grey", true, 0, 7), group(2, "Teal", true, 2, null)],
  });
  expect(entries.map((e) => [e.key, e.productId])).toEqual([["g1", 7], ["p2", 2], ["g2", null], ["p3", 3], ["p1", 1]]);
  expect(lowStaples(entries, new Set([7]))).toMatchObject([
    { label: "PETG Grey", productId: 7, onSale: true },
    { label: "PLA Matte Black", productId: 2, onSale: false },
    { label: "PETG Teal", productId: null, onSale: false },
  ]);
});
