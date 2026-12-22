/** Product staples and any-brand staples as one list for Home (pure). */
import type { LowStaple } from "./needs";
import type { StapleGroupItem } from "@/lib/inventory/staple-groups";
import type { HomeSummary, StapleItem } from "@/lib/inventory/summary";

/** `productId`: what to buy, and whose store price counts. */
export type StapleEntry = { key: string; productId: number | null } & ({ kind: "product"; item: StapleItem } | { kind: "group"; item: StapleGroupItem });

/** Low first (fewest sealed first), then by label. */
export function stapleEntries(summary: Pick<HomeSummary, "staples" | "stapleGroups">): StapleEntry[] {
  const entries: StapleEntry[] = [
    ...summary.staples.map((item): StapleEntry => ({ kind: "product", key: `p${item.productId}`, productId: item.productId, item })),
    ...summary.stapleGroups.map((item): StapleEntry => ({ kind: "group", key: `g${item.groupId}`, productId: item.suggested?.productId ?? null, item })),
  ];
  return entries.sort(
    (a, b) =>
      Number(b.item.low) - Number(a.item.low) || (a.item.low ? a.item.sealed - b.item.sealed : 0) || a.item.label.localeCompare(b.item.label),
  );
}

export function lowStaples(entries: readonly StapleEntry[], onSale: ReadonlySet<number>): LowStaple[] {
  return entries
    .filter((e) => e.item.low)
    .map(({ kind, item, productId }) => ({
      label: kind === "product" ? `${item.line?.trim() || item.material} ${item.colorName}` : `${item.typeLabel} ${item.colorLabel}`,
      productId,
      sealed: item.sealed,
      remainingG: item.remainingG,
      ordered: item.ordered,
      daysLeft: item.forecast.daysLeft,
      onSale: productId !== null && onSale.has(productId),
    }));
}
