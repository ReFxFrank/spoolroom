// Reorder screen shapes (pure types, shared by the server loader and the client screen).

export interface ReorderLineView {
  key: string;
  productId: number;
  /** The open shopping item this line came from, if any. */
  shoppingItemId: number | null;
  label: string;
  brandName: string;
  colorName: string;
  swatchHex: string | readonly string[] | null;
  /** The starting amount (what was ordered / the item's quantity / the staple shortfall). */
  quantity: number;
  /** The product's saved store link (http/https), or null. */
  storeUrl: string | null;
  unitPriceCents: number | null;
  sealed: number;
  inUse: number;
  onOrder: number;
  /** The staple's "keep at least" count, or null when it isn't a staple. */
  stapleMin: number | null;
  /** Archived products can be opened in the store but not recorded as an order. */
  archived: boolean;
}

export interface ReorderScreen {
  title: string;
  intro: string;
  /** The vendor to prefill (the past purchase's); empty = the first store's name. */
  vendor: string;
  currency: string;
  /** The purchase note ("Reordered from ... order ...") */
  sourceNote: string;
  lines: ReorderLineView[];
}
