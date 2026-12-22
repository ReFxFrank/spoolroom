/** Reorder screen helpers (pure). */

/** "Bambu Lab PLA Matte": the product's label without its color, which stands above it. */
export function brandLine(l: { label: string; colorName: string; brandName: string }): string {
  return l.label.endsWith(l.colorName) ? l.label.slice(0, -l.colorName.length).trim() : l.brandName;
}

/** What the priced spools come to, and how many of them have a price. */
export function pricesTotal(lines: readonly { quantity: number; cents: number | null }[]): { cents: number; priced: number } {
  let cents = 0;
  let priced = 0;
  for (const l of lines) {
    if (l.cents === null) continue;
    cents += l.cents * l.quantity;
    priced += l.quantity;
  }
  return { cents, priced };
}
