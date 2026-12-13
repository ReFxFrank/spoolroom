/**
 * The sample household ("Try it with sample data"): pure definitions, no database.
 *
 * Nothing here is catalog data and no real filament maker is named: every brand, line and color is
 * plainly fictional ("Sample Prints Co.", "Sample Red"), so no real product ever sits next to a
 * hand-written hex. Swatch colors are rough, written by hand, and each sample product says so in
 * its notes. No barcodes, maker codes or store links exist.
 *
 * Days are "days before now"; the service turns them into timestamps so the history always ends today.
 */

export const SAMPLE_PRODUCT_NOTE = "Sample data. The swatch color is an approximation, not the maker's value.";

export interface SampleBrand {
  key: string;
  name: string;
  emptySpoolG: number;
}

export const SAMPLE_BRANDS: readonly SampleBrand[] = [
  { key: "prints", name: "Sample Prints Co.", emptySpoolG: 250 },
  { key: "sample", name: "Sample Filaments", emptySpoolG: 200 },
  { key: "demo", name: "Demo Plastics", emptySpoolG: 180 },
  { key: "example", name: "Example Filament Co", emptySpoolG: 220 },
];

export interface SampleProduct {
  key: string;
  brand: string;
  line: string;
  material: string;
  modifiers: string[];
  colorName: string;
  hex: string;
  priceCents: number;
  netG?: number;
  /** Staple rule: keep at least this many sealed spools. */
  staple?: number;
}

const p = (
  key: string,
  brand: string,
  line: string,
  material: string,
  colorName: string,
  hex: string,
  priceCents: number,
  extra: { modifiers?: string[]; staple?: number } = {},
): SampleProduct => ({ key, brand, line, material, modifiers: extra.modifiers ?? [], colorName, hex, priceCents, ...(extra.staple ? { staple: extra.staple } : {}) });

export const SAMPLE_PRODUCTS: readonly SampleProduct[] = [
  // A fourth fictional brand with its own lines.
  p("pb_black", "prints", "Everyday PLA", "PLA", "Midnight", "#111111", 1999, { staple: 2 }),
  p("pb_white", "prints", "Everyday PLA", "PLA", "Pearl White", "#F4F4F0", 1999),
  p("pb_red", "prints", "Everyday PLA", "PLA", "Ruby Red", "#C0392B", 1999),
  p("pb_blue", "prints", "Everyday PLA", "PLA", "Ocean Blue", "#2F5FA8", 1999),
  p("pb_orange", "prints", "Everyday PLA", "PLA", "Tangerine", "#F28C28", 1999),
  p("pm_charcoal", "prints", "Matte PLA", "PLA", "Sample Charcoal", "#3B3E42", 2199, { modifiers: ["matte"], staple: 1 }),
  p("pm_ivory", "prints", "Matte PLA", "PLA", "Sample Ivory", "#EDE8DC", 2199, { modifiers: ["matte"] }),
  p("ps_gold", "prints", "Silk PLA", "PLA", "Sample Gold", "#C9A227", 2399, { modifiers: ["silk"] }),
  p("ph_black", "prints", "Fast PETG", "PETG", "Sample Onyx", "#151515", 1999),
  p("ph_blue", "prints", "Fast PETG", "PETG", "Sample Cobalt", "#1F6FB5", 1999, { staple: 2 }),
  p("tpu_gray", "prints", "Flex TPU 95A", "TPU", "Sample Grey", "#8A8D91", 2999),
  // Generic third-party brands.
  p("sf_black", "sample", "PLA+", "PLA", "Sample Black", "#1A1A1A", 1699),
  p("sf_white", "sample", "PLA+", "PLA", "Sample White", "#F2F2F2", 1699, { staple: 2 }),
  p("sf_red", "sample", "PLA+", "PLA", "Sample Red", "#D23B3B", 1699),
  p("sf_forest", "sample", "PLA+", "PLA", "Sample Forest", "#2E6B4F", 1699),
  p("sf_sky", "sample", "PETG", "PETG", "Sample Sky", "#5BA8D9", 1899),
  p("sf_orange", "sample", "PETG", "PETG", "Sample Orange", "#EE7B30", 1899),
  p("dp_copper", "demo", "Silk PLA", "PLA", "Demo Copper", "#B87333", 2099, { modifiers: ["silk"] }),
  p("dp_teal", "demo", "Silk PLA", "PLA", "Demo Teal", "#1F8A8A", 2099, { modifiers: ["silk"] }),
  p("dp_violet", "demo", "Silk PLA", "PLA", "Demo Violet", "#7B4FA6", 2099, { modifiers: ["silk"] }),
  p("dp_grey", "demo", "PETG", "PETG", "Demo Grey", "#7D8085", 1799),
  p("ex_black", "example", "ASA", "ASA", "Example Black", "#1D1D1F", 2499),
  p("ex_grey", "example", "ASA", "ASA", "Example Light Grey", "#BDC0C4", 2499),
  p("ex_carbon", "example", "PLA-CF", "PLA", "Example Carbon", "#2A2C30", 3299, { modifiers: ["cf"] }),
  p("ex_yellow", "example", "TPU 95A", "TPU", "Example Yellow", "#E8C21A", 2699),
];

export interface SamplePurchase {
  /** Days ago the order was placed. */
  daysAgo: number;
  vendor: string;
  shippingCents: number;
  /** Tax as a percentage of the spools' subtotal. */
  taxPct: number;
  /** Not received yet: its spools are "ordered". */
  pending?: boolean;
}

export const SAMPLE_PURCHASES: readonly SamplePurchase[] = [
  { daysAgo: 176, vendor: "Sample Prints Shop", shippingCents: 0, taxPct: 8 },
  { daysAgo: 150, vendor: "Sample Filament Shop", shippingCents: 599, taxPct: 7 },
  { daysAgo: 122, vendor: "Sample Prints Shop", shippingCents: 0, taxPct: 8 },
  { daysAgo: 96, vendor: "Demo Shop", shippingCents: 499, taxPct: 7 },
  { daysAgo: 70, vendor: "Sample Prints Shop", shippingCents: 0, taxPct: 8 },
  { daysAgo: 44, vendor: "Example Supply", shippingCents: 699, taxPct: 7 },
  { daysAgo: 19, vendor: "Sample Filament Shop", shippingCents: 599, taxPct: 7 },
  { daysAgo: 4, vendor: "Sample Prints Shop", shippingCents: 0, taxPct: 8, pending: true },
];

export type SampleLocationKey = "shelf1" | "shelf2" | "shelf3" | "dry1" | "dry2" | `p1s${0 | 1 | 2 | 3}` | `p2s${0 | 1 | 2 | 3}`;

export interface SampleSpool {
  product: string;
  /** Index into SAMPLE_PURCHASES. */
  purchase: number;
  status: "ordered" | "sealed" | "open" | "loaded" | "empty" | "archived";
  /** Fraction of the net weight left (opened spools). */
  left?: number;
  where?: SampleLocationKey;
  /** Days ago it was opened, and days ago it was last used. */
  openedAgo?: number;
  lastAgo?: number;
}

const s = (
  product: string,
  purchase: number,
  status: SampleSpool["status"],
  where?: SampleLocationKey,
  left?: number,
  openedAgo?: number,
  lastAgo?: number,
): SampleSpool => ({ product, purchase, status, ...(where ? { where } : {}), ...(left !== undefined ? { left } : {}), ...(openedAgo !== undefined ? { openedAgo, lastAgo } : {}) });

export const SAMPLE_SPOOLS: readonly SampleSpool[] = [
  // Order 0 (176 days ago)
  s("pb_black", 0, "empty", undefined, 0, 160, 90),
  s("pb_black", 0, "loaded", "p1s0", 0.55, 40, 2),
  s("pb_white", 0, "loaded", "p1s1", 0.7, 60, 1),
  s("pm_charcoal", 0, "open", "shelf1", 0.3, 100, 12),
  s("ph_black", 0, "archived", undefined, 0, 150, 120),
  // Order 1
  s("sf_black", 1, "empty", undefined, 0, 130, 70),
  s("sf_black", 1, "open", "dry1", 0.62, 50, 8),
  s("sf_white", 1, "sealed", "shelf2"),
  s("sf_red", 1, "open", "shelf1", 0.15, 90, 20),
  s("sf_forest", 1, "sealed", "dry1"),
  // Order 2
  s("pb_red", 2, "loaded", "p1s2", 0.4, 80, 3),
  s("pb_blue", 2, "sealed", "shelf1"),
  s("pm_ivory", 2, "open", "shelf1", 0.85, 30, 10),
  s("ps_gold", 2, "loaded", "p2s0", 0.9, 14, 1),
  s("ph_blue", 2, "sealed", "shelf2"),
  s("tpu_gray", 2, "open", "dry1", 0.5, 70, 25),
  // Order 3
  s("dp_copper", 3, "empty", undefined, 0, 85, 40),
  s("dp_teal", 3, "loaded", "p1s3", 0.33, 45, 2),
  s("dp_violet", 3, "sealed", "shelf2"),
  s("dp_grey", 3, "open", "shelf3", 0.72, 25, 9),
  s("dp_grey", 3, "sealed", "shelf3"),
  // Order 4
  s("pb_black", 4, "sealed", "shelf1"),
  s("pb_black", 4, "sealed", "shelf1"),
  s("pb_orange", 4, "loaded", "p2s1", 0.8, 20, 1),
  s("pm_charcoal", 4, "open", "shelf1", 0.45, 35, 5),
  s("ps_gold", 4, "sealed", "shelf2"),
  // Order 5
  s("ex_black", 5, "loaded", "p2s2", 0.6, 30, 1),
  s("ex_black", 5, "sealed", "dry2"),
  s("ex_grey", 5, "sealed", "dry2"),
  s("ex_carbon", 5, "open", "dry2", 0.9, 12, 6),
  s("ex_yellow", 5, "empty", undefined, 0, 40, 22),
  // Order 6
  s("sf_black", 6, "sealed", "shelf2"),
  s("sf_white", 6, "open", "shelf3", 0.8, 10, 4),
  s("sf_sky", 6, "sealed", "shelf3"),
  s("sf_orange", 6, "loaded", "p2s3", 0.95, 3, 1),
  // Order 7: on its way
  s("pb_black", 7, "ordered"),
  s("pb_black", 7, "ordered"),
  s("pm_charcoal", 7, "ordered"),
];

/** Shelves under one rack, plus dry boxes. Parent null = top level. */
export const SAMPLE_LOCATIONS: readonly { key: SampleLocationKey | "rack"; name: string; type: "shelf" | "dry_box"; parent?: "rack" }[] = [
  { key: "rack", name: "Filament rack", type: "shelf" },
  { key: "shelf1", name: "Shelf 1", type: "shelf", parent: "rack" },
  { key: "shelf2", name: "Shelf 2", type: "shelf", parent: "rack" },
  { key: "shelf3", name: "Shelf 3", type: "shelf", parent: "rack" },
  { key: "dry1", name: "Dry box 1", type: "dry_box" },
  { key: "dry2", name: "Dry box 2", type: "dry_box" },
];

export const SAMPLE_PRINTERS = [
  { key: "p1s", name: "Sample P1S", model: "P1S", ams: "ams" },
  { key: "p2s", name: "Sample P2S", model: "P2S", ams: "ams2_pro" },
] as const;
