/** Symbol for a price field's unit ("$" for USD, "€" for EUR; the code itself when Intl has none). */
export function currencyUnit(currency: string): string {
  try {
    const part = new Intl.NumberFormat("en-US", { style: "currency", currency })
      .formatToParts(0)
      .find((p) => p.type === "currency");
    return part?.value ?? currency;
  } catch {
    return currency;
  }
}

/** Integer cents -> "24.99" for a money input; null -> "". */
export function centsToInput(cents: number | null | undefined): string {
  return cents === null || cents === undefined || !Number.isFinite(cents) ? "" : (cents / 100).toFixed(2);
}
