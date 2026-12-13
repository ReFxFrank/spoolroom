/**
 * "Group by product" for the inventory list ("PLA Basic Jade White × 3"). Pure (unit tested).
 */
import type { SpoolStatus } from "@/db/schema/inventory";
import { filamentType, filamentTypeKey } from "@/lib/inventory/filament-type";
import type { SpoolListItem } from "@/lib/inventory/queries";

export type GroupableSpool = Pick<
  SpoolListItem,
  | "id"
  | "productId"
  | "productLabel"
  | "brandName"
  | "line"
  | "material"
  | "colorName"
  | "storeHex"
  | "colorHexes"
  | "status"
  | "remainingG"
  | "initialNetG"
>;

export interface SpoolGroup<T extends GroupableSpool = SpoolListItem> {
  productId: number;
  /** The first spool of the group (product fields are the same on every spool). */
  sample: T;
  spools: T[];
  /** Remaining grams across the group's spools. */
  remainingG: number;
  /** Count per status, only statuses present. */
  statusCounts: Partial<Record<SpoolStatus, number>>;
}

/**
 * Groups spools by product. Groups are ordered brand → filament type → line → color (the owner,
 * 2026-12-13: every Bambu PLA Matte together, no other filament in between), so the list reads
 * like a shelf. Spools inside a group keep the list's sort order.
 */
export function groupByProduct<T extends GroupableSpool>(items: readonly T[]): SpoolGroup<T>[] {
  const groups = new Map<number, SpoolGroup<T>>();
  for (const s of items) {
    let g = groups.get(s.productId);
    if (!g) {
      g = { productId: s.productId, sample: s, spools: [], remainingG: 0, statusCounts: {} };
      groups.set(s.productId, g);
    }
    g.spools.push(s);
    g.remainingG += s.remainingG;
    g.statusCounts[s.status] = (g.statusCounts[s.status] ?? 0) + 1;
  }
  for (const g of groups.values()) g.remainingG = Math.round(g.remainingG * 10) / 10;
  return [...groups.values()].sort(compareGroups);
}

const collator = new Intl.Collator("en", { sensitivity: "base", numeric: true });

function compareGroups(a: SpoolGroup<GroupableSpool>, b: SpoolGroup<GroupableSpool>): number {
  const x = a.sample;
  const y = b.sample;
  return (
    collator.compare(x.brandName, y.brandName) ||
    collator.compare(filamentTypeKey(filamentType(x.material, x.line)), filamentTypeKey(filamentType(y.material, y.line))) ||
    collator.compare(x.line ?? "", y.line ?? "") ||
    collator.compare(x.colorName ?? "", y.colorName ?? "") ||
    a.productId - b.productId
  );
}

/** "Brand Line" or "Brand Material" for a product title next to its swatch. */
export function productTitle(p: { brandName: string; line: string | null; material: string }): string {
  const middle = p.line && p.line.trim() ? p.line.trim() : p.material;
  return `${p.brandName} ${middle}`.replace(/\s+/g, " ").trim();
}

/** Material shown after the title only when the line doesn't already say it ("PLA Basic" does). */
export function materialSuffix(p: { line: string | null; material: string }): string | null {
  if (!p.line || !p.line.trim()) return null;
  return p.line.toLowerCase().includes(p.material.toLowerCase()) ? null : p.material;
}

/** Hexes to paint: every color for multi-color filaments, else the store hex. */
export function swatchHex(p: { storeHex: string | null; colorHexes: readonly string[] | null }): string | readonly string[] | null {
  const hexes = p.colorHexes ?? [];
  if (hexes.length > 1) return hexes;
  return p.storeHex ?? hexes[0] ?? null;
}
