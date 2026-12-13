/**
 * The seeded build plate and hotend catalog (pure, client-safe data). Written by hand from each
 * maker's own product page, read on 2026-12-12 (CATALOG_CHECKED_ON). Every row names the page it
 * was confirmed from (`sourceUrl`, the exact variant where the page has variants: Bambu Lab's US
 * store takes `?id=<variant>`, Shopify stores `?variant=<id>`). Nothing here is invented: a variant
 * or fact a page didn't show is left out (docs/how-it-works.md, "Pictures and the build plate catalog").
 *
 * Printer names: the stores list "P1 Series" and "X1 Series"; SPOOLROOM spells those out as the
 * models in each series (P1 Series = P1P, P1S; X1 Series = X1, X1C, X1E) so "fits" matches the
 * printer model the way the rest of SPOOLROOM compares it. "P2" on BIQU's page is the P2S.
 *
 * Applied idempotently at server start (catalog.ts `seedAccessoryCatalog`, upsert on `ref`).
 * Pictures come from the same pages through the picture pipeline (src/lib/pictures/**).
 */
import type { AccessoryKind, NozzleMaterial, PlateType } from "@/db/schema/accessories";
import type { PlateSurface } from "@/db/schema/pictures";

export const CATALOG_CHECKED_ON = "2026-12-12";

export interface AccessoryCatalogSeed {
  ref: string;
  kind: AccessoryKind;
  brand: string;
  line: string;
  variant: string | null;
  plateSurface: PlateSurface | null;
  plateType: PlateType | null;
  nozzleDiameterMm: number | null;
  nozzleMaterial: NozzleMaterial | null;
  highFlow: boolean;
  fitsModels: string[];
  sizeLabel: string | null;
  sourceUrl: string;
  variantRef: string | null;
}

const P1 = ["P1P", "P1S"];
const X1 = ["X1", "X1C", "X1E"];

function slug(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

// ---------------------------------------------------------------------------
// Bambu Lab (US store, https://us.store.bambulab.com)
// ---------------------------------------------------------------------------

const BAMBU = "Bambu Lab";
const BAMBU_STORE = "https://us.store.bambulab.com/products";

type BambuPrinter = { label: string; fits: string[]; id: string };

function bambuPlates(
  page: string,
  line: string,
  surface: PlateSurface,
  plateType: PlateType,
  printers: BambuPrinter[],
): AccessoryCatalogSeed[] {
  return printers.map((p) => ({
    ref: `bambu-lab:${slug(line)}:${slug(p.label)}`,
    kind: "build_plate",
    brand: BAMBU,
    line,
    variant: p.label,
    plateSurface: surface,
    plateType,
    nozzleDiameterMm: null,
    nozzleMaterial: null,
    highFlow: false,
    fitsModels: p.fits,
    sizeLabel: null,
    sourceUrl: `${BAMBU_STORE}/${page}?id=${p.id}`,
    variantRef: p.id,
  }));
}

type BambuHotend = { variant: string; mm: number; material: NozzleMaterial; fits: string[]; id: string; highFlow?: boolean };

function bambuHotends(page: string, line: string, rows: BambuHotend[]): AccessoryCatalogSeed[] {
  return rows.map((h) => ({
    ref: `bambu-lab:${slug(line)}:${slug(h.variant)}`,
    kind: "hotend",
    brand: BAMBU,
    line,
    variant: h.variant,
    plateSurface: null,
    plateType: null,
    nozzleDiameterMm: h.mm,
    nozzleMaterial: h.material,
    highFlow: h.highFlow ?? false,
    fitsModels: h.fits,
    sizeLabel: null,
    sourceUrl: `${BAMBU_STORE}/${page}?id=${h.id}`,
    variantRef: h.id,
  }));
}

const BAMBU_ROWS: AccessoryCatalogSeed[] = [
  ...bambuPlates("bambu-textured-pei-plate", "Textured PEI Plate", "textured_pei", "textured_pei", [
    { label: "X1 Series", fits: X1, id: "746609042228801577" },
    { label: "P1 Series", fits: P1, id: "746609042228801573" },
    { label: "P2S", fits: ["P2S"], id: "746609042228801549" },
    { label: "A1", fits: ["A1"], id: "746609042228801565" },
    { label: "A1 mini", fits: ["A1 mini"], id: "746609042228801569" },
    { label: "H2D", fits: ["H2D"], id: "746609042228801561" },
    { label: "H2S", fits: ["H2S"], id: "746609042228801557" },
  ]),
  ...bambuPlates("bambu-dual-texture-pei-plate", "Dual-Texture PEI Plate", "dual_texture_pei", "textured_pei", [
    { label: "X1 Series", fits: X1, id: "763535124041130001" },
    { label: "P1 Series", fits: P1, id: "42231992057992" },
    { label: "P2S", fits: ["P2S"], id: "763535124041129993" },
    { label: "A1", fits: ["A1"], id: "763535124041129997" },
    { label: "A1 mini", fits: ["A1 mini"], id: "42479222063240" },
  ]),
  ...bambuPlates("bambu-smooth-pei-plate", "Smooth PEI Plate", "smooth_pei", "smooth_pei", [
    { label: "A1 mini", fits: ["A1 mini"], id: "42479379579016" },
  ]),
  ...bambuPlates("bambu-engineering-plate", "Engineering Plate", "engineering", "engineering_plate", [
    { label: "X1C", fits: ["X1C"], id: "657433241362993160" },
    { label: "P1 Series", fits: P1, id: "657433241362993164" },
    { label: "P2S", fits: ["P2S"], id: "657379511494086659" },
    { label: "A1", fits: ["A1"], id: "657433241362993156" },
    { label: "H2D", fits: ["H2D"], id: "657379511494086667" },
    { label: "H2S", fits: ["H2S"], id: "657379511494086663" },
  ]),
  ...bambuPlates("bambu-cool-plate-supertack", "Cool Plate SuperTack Pro", "supertack", "cool_plate", [
    { label: "X1 Series", fits: X1, id: "803803198832873492" },
    { label: "P1 Series", fits: P1, id: "803803198832873487" },
    { label: "P2S", fits: ["P2S"], id: "803803198832873477" },
    { label: "A1", fits: ["A1"], id: "803803198832873482" },
    { label: "H2D", fits: ["H2D"], id: "768278824864493591" },
    { label: "H2S", fits: ["H2S"], id: "768278824864493581" },
  ]),
  ...bambuHotends("bambu-hotend-p1-series", "Hotend - P1 Series", [
    { variant: "0.2mm Stainless Steel / Hotend", mm: 0.2, material: "stainless_steel", fits: P1, id: "42475178983560" },
    { variant: "0.4mm Hardened Steel / Hotend", mm: 0.4, material: "hardened_steel", fits: P1, id: "42475178885256" },
    { variant: "0.6mm Hardened Steel / Hotend", mm: 0.6, material: "hardened_steel", fits: P1, id: "42475178918024" },
    { variant: "0.8mm Hardened Steel / Hotend", mm: 0.8, material: "hardened_steel", fits: P1, id: "42475178950792" },
    { variant: "0.2mm Stainless Steel / Complete Hotend", mm: 0.2, material: "stainless_steel", fits: P1, id: "41070413774984" },
    { variant: "0.4mm Hardened Steel / Complete Hotend", mm: 0.4, material: "hardened_steel", fits: P1, id: "40923060797576" },
    { variant: "0.6mm Hardened Steel / Complete Hotend", mm: 0.6, material: "hardened_steel", fits: P1, id: "40923060830344" },
    { variant: "0.8mm Hardened Steel / Complete Hotend", mm: 0.8, material: "hardened_steel", fits: P1, id: "40923060863112" },
  ]),
  ...bambuHotends("bambu-hotend-a1-a2", "Hotend - A1/A2", [
    { variant: "A1 / 0.2mm Stainless Steel", mm: 0.2, material: "stainless_steel", fits: ["A1"], id: "737888342695104532" },
    { variant: "A1 / 0.4mm Stainless Steel", mm: 0.4, material: "stainless_steel", fits: ["A1"], id: "737888342695104537" },
    { variant: "A1 / 0.4mm Hardened Steel", mm: 0.4, material: "hardened_steel", fits: ["A1"], id: "737888342695104517" },
    { variant: "A1 / 0.6mm Hardened Steel", mm: 0.6, material: "hardened_steel", fits: ["A1"], id: "737888342695104522" },
    { variant: "A1 / 0.8mm Hardened Steel", mm: 0.8, material: "hardened_steel", fits: ["A1"], id: "737888342695104527" },
    { variant: "A1 mini / 0.2mm Stainless Steel", mm: 0.2, material: "stainless_steel", fits: ["A1 mini"], id: "737888342695104557" },
    { variant: "A1 mini / 0.4mm Stainless Steel", mm: 0.4, material: "stainless_steel", fits: ["A1 mini"], id: "737888342695104562" },
    { variant: "A1 mini / 0.4mm Hardened Steel", mm: 0.4, material: "hardened_steel", fits: ["A1 mini"], id: "737888342695104542" },
    { variant: "A1 mini / 0.6mm Hardened Steel", mm: 0.6, material: "hardened_steel", fits: ["A1 mini"], id: "737888342695104547" },
    { variant: "A1 mini / 0.8mm Hardened Steel", mm: 0.8, material: "hardened_steel", fits: ["A1 mini"], id: "737888342695104552" },
  ]),
  ...bambuHotends("bambu-hotend-h2-p2s", "Hotend - H2/P2S/X2D", [
    { variant: "Standard Flow / P2S / 0.2mm Stainless Steel", mm: 0.2, material: "stainless_steel", fits: ["P2S"], id: "775924445524066304" },
    { variant: "Standard Flow / P2S / 0.4mm Hardened Steel", mm: 0.4, material: "hardened_steel", fits: ["P2S"], id: "775924445524066310" },
    { variant: "Standard Flow / P2S / 0.6mm Hardened Steel", mm: 0.6, material: "hardened_steel", fits: ["P2S"], id: "775924445524066316" },
    { variant: "Standard Flow / P2S / 0.8mm Hardened Steel", mm: 0.8, material: "hardened_steel", fits: ["P2S"], id: "775924445524066322" },
    { variant: "High Flow / P2S / 0.4mm Hardened Steel", mm: 0.4, material: "hardened_steel", fits: ["P2S"], id: "775924445524066400", highFlow: true },
    { variant: "High Flow / P2S / 0.6mm Hardened Steel", mm: 0.6, material: "hardened_steel", fits: ["P2S"], id: "775924445524066406", highFlow: true },
    { variant: "High Flow / P2S / 0.8mm Hardened Steel", mm: 0.8, material: "hardened_steel", fits: ["P2S"], id: "775924445524066412", highFlow: true },
    { variant: "Standard Flow / H2D / 0.2mm Stainless Steel", mm: 0.2, material: "stainless_steel", fits: ["H2D"], id: "775924445524066376" },
    { variant: "Standard Flow / H2D / 0.4mm Hardened Steel", mm: 0.4, material: "hardened_steel", fits: ["H2D"], id: "775924445524066382" },
    { variant: "Standard Flow / H2D / 0.6mm Hardened Steel", mm: 0.6, material: "hardened_steel", fits: ["H2D"], id: "775924445524066388" },
    { variant: "Standard Flow / H2D / 0.8mm Hardened Steel", mm: 0.8, material: "hardened_steel", fits: ["H2D"], id: "775924445524066394" },
    { variant: "High Flow / H2D / 0.4mm Hardened Steel", mm: 0.4, material: "hardened_steel", fits: ["H2D"], id: "775969560946847781", highFlow: true },
    { variant: "High Flow / H2D / 0.6mm Hardened Steel", mm: 0.6, material: "hardened_steel", fits: ["H2D"], id: "775969560946847787", highFlow: true },
    { variant: "High Flow / H2D / 0.8mm Hardened Steel", mm: 0.8, material: "hardened_steel", fits: ["H2D"], id: "775969560946847793", highFlow: true },
  ]),
];

// ---------------------------------------------------------------------------
// Third-party plates for Bambu printers (each maker's own Shopify store)
// ---------------------------------------------------------------------------

type ShopRow = {
  line: string;
  variant: string | null;
  surface: PlateSurface;
  plateType: PlateType;
  fits: string[];
  size: string | null;
  page: string;
  /** Shopify variant id. */
  id: string;
};

function shopPlates(brand: string, base: string, rows: ShopRow[]): AccessoryCatalogSeed[] {
  return rows.map((r) => ({
    ref: `${slug(brand)}:${slug(r.line)}:${slug(r.variant ?? r.size ?? "default")}`,
    kind: "build_plate",
    brand,
    line: r.line,
    variant: r.variant,
    plateSurface: r.surface,
    plateType: r.plateType,
    nozzleDiameterMm: null,
    nozzleMaterial: null,
    highFlow: false,
    fitsModels: r.fits,
    sizeLabel: r.size,
    sourceUrl: `${base}/products/${r.page}?variant=${r.id}`,
    variantRef: r.id,
  }));
}

const BIQU_256 = ["X2D", ...P1, "P2S", ...X1, "A1"];
const BIQU_257 = ["X2D", ...P1, ...X1, "A1"];
// BIQU's page names X1C, X1E, P1S, P1P and A1; the owner confirmed 2026-12-13 that the Glacier plates fit their P2S too.
const BIQU_FOR_BAMBU = ["X1C", "X1E", ...P1, "P2S", "A1"];
const WHAM_258 = ["A1", ...P1, "P2S", ...X1, "X2D"];

const THIRD_PARTY_ROWS: AccessoryCatalogSeed[] = [
  ...shopPlates("BIQU", "https://biqu.equipment", [
    { line: "Panda Build Plate", variant: "257mm*257mm(X2D,P1,X1,A1) / Textured PEI x Smooth PEI", surface: "textured_smooth_pei", plateType: "textured_pei", fits: BIQU_257, size: "257 x 257 mm", page: "panda-build-plate", id: "41154576253026" },
    { line: "Panda Build Plate", variant: "257mm*257mm(X2D,P1,X1,A1) / Textured PEI x Textured PEI", surface: "textured_pei", plateType: "textured_pei", fits: BIQU_257, size: "257 x 257 mm", page: "panda-build-plate", id: "41154576351330" },
    { line: "Panda Build Plate", variant: "184mm*184mm(A1 mini) / Textured PEI x Smooth PEI", surface: "textured_smooth_pei", plateType: "textured_pei", fits: ["A1 mini"], size: "184 x 184 mm", page: "panda-build-plate", id: "41317022433378" },
    { line: "Panda Build Plate", variant: "184mm*184mm(A1 mini) / Textured PEI x Textured PEI", surface: "textured_pei", plateType: "textured_pei", fits: ["A1 mini"], size: "184 x 184 mm", page: "panda-build-plate", id: "41317022531682" },
    { line: "Panda BuildPlate CryoGrip Pro", variant: "Blue / Frostbite (Coarse Textures) / 256mm*256mm", surface: "cryogrip", plateType: "cool_plate", fits: BIQU_256, size: "256 x 256 mm", page: "biqu-panda-buildplate-cryogrip-pro", id: "41446028902498" },
    { line: "Panda BuildPlate CryoGrip Pro", variant: "Blue / Glacier (Fine Textures) / 256mm*256mm", surface: "cryogrip", plateType: "cool_plate", fits: BIQU_256, size: "256 x 256 mm", page: "biqu-panda-buildplate-cryogrip-pro", id: "41446028935266" },
    { line: "Panda BuildPlate CryoGrip Pro", variant: "Blue / Frostbite (Coarse Textures) / 180mm*180mm (A1 mini)", surface: "cryogrip", plateType: "cool_plate", fits: ["A1 mini"], size: "180 x 180 mm", page: "biqu-panda-buildplate-cryogrip-pro", id: "41574696157282" },
    { line: "Panda BuildPlate CryoGrip Pro", variant: "Blue / Glacier (Fine Textures) / 180mm*180mm (A1 mini)", surface: "cryogrip", plateType: "cool_plate", fits: ["A1 mini"], size: "180 x 180 mm", page: "biqu-panda-buildplate-cryogrip-pro", id: "41574696190050" },
    { line: "Panda BuildPlate CryoGrip Pro", variant: "Blue / Frostbite (Coarse Textures) / 350mm*325mm (H2D/H2S)", surface: "cryogrip", plateType: "cool_plate", fits: ["H2D", "H2S"], size: "350 x 325 mm", page: "biqu-panda-buildplate-cryogrip-pro", id: "41997159530594" },
    { line: "Panda BuildPlate CryoGrip Pro", variant: "Blue / Glacier (Fine Textures) / 350mm*325mm (H2D/H2S)", surface: "cryogrip", plateType: "cool_plate", fits: ["H2D", "H2S"], size: "350 x 325 mm", page: "biqu-panda-buildplate-cryogrip-pro", id: "41840545333346" },
    // Colors and the Omni plate, read 2026-12-12 from BIQU's own store (variant id, title and
    // picture per variant). BIQU names the colors but gives no hex, so none is stored.
    { line: "Panda BuildPlate CryoGrip Pro", variant: "Matte Orange / Frostbite (Coarse Textures) / 256mm*256mm", surface: "cryogrip", plateType: "cool_plate", fits: BIQU_256, size: "256 x 256 mm", page: "biqu-panda-buildplate-cryogrip-pro", id: "42255826124898" },
    { line: "Panda BuildPlate CryoGrip Pro", variant: "Matte Orange / Frostbite (Coarse Textures) / 180mm*180mm (A1 mini)", surface: "cryogrip", plateType: "cool_plate", fits: ["A1 mini"], size: "180 x 180 mm", page: "biqu-panda-buildplate-cryogrip-pro", id: "42255826157666" },
    // A separate BIQU page: the Glacier side in colors. Its variants name no size; the page names
    // the X1C, X1E, P1S, P1P and A1 (and the A1 mini, but no variant is a mini size); the owner's P2S fits too.
    { line: "Panda CryoGrip Pro Build Plate for Bambu Lab", variant: "Glacier-Original", surface: "cryogrip", plateType: "cool_plate", fits: BIQU_FOR_BAMBU, size: null, page: "biqu-panda-buildplate-cryogrip-pro-for-bambu", id: "42456121114722" },
    { line: "Panda CryoGrip Pro Build Plate for Bambu Lab", variant: "Glacier-Purple", surface: "cryogrip", plateType: "cool_plate", fits: BIQU_FOR_BAMBU, size: null, page: "biqu-panda-buildplate-cryogrip-pro-for-bambu", id: "42456105058402" },
    { line: "Panda CryoGrip Pro Build Plate for Bambu Lab", variant: "Glacier-Green", surface: "cryogrip", plateType: "cool_plate", fits: BIQU_FOR_BAMBU, size: null, page: "biqu-panda-buildplate-cryogrip-pro-for-bambu", id: "42456105091170" },
    { line: "Panda CryoGrip Pro Build Plate for Bambu Lab", variant: "Glacier-Pink", surface: "cryogrip", plateType: "cool_plate", fits: BIQU_FOR_BAMBU, size: null, page: "biqu-panda-buildplate-cryogrip-pro-for-bambu", id: "42456105123938" },
    { line: "Panda CryoGrip Pro Build Plate for Bambu Lab", variant: "Glacier-Yellow", surface: "cryogrip", plateType: "cool_plate", fits: BIQU_FOR_BAMBU, size: null, page: "biqu-panda-buildplate-cryogrip-pro-for-bambu", id: "42456105156706" },
    { line: "CryoGrip Omni Universal Cold Print Plate", variant: "for Bambu Lab A1/P1/X1", surface: "cryogrip", plateType: "cool_plate", fits: ["A1", ...P1, ...X1], size: null, page: "biqu-omni-cryogrip", id: "51036853502050" },
    { line: "CryoGrip Omni Universal Cold Print Plate", variant: "for Bambu Lab A1 mini", surface: "cryogrip", plateType: "cool_plate", fits: ["A1 mini"], size: null, page: "biqu-omni-cryogrip", id: "51036853436514" },
    { line: "CryoGrip Omni Universal Cold Print Plate", variant: "for Bambu Lab H2D/H2S", surface: "cryogrip", plateType: "cool_plate", fits: ["H2D", "H2S"], size: null, page: "biqu-omni-cryogrip", id: "51036853534818" },
  ]),
  ...shopPlates("Wham Bam", "https://whambamsystems.com", [
    { line: "Flexi Plate with PEX", variant: "258 x 258", surface: "pex", plateType: "other", fits: WHAM_258, size: "258 x 258 mm", page: "258-x-258-flexi-plate-with-pre-installed-pex-build-surface", id: "40028490170466" },
    { line: "Flexi Plate with Carbon Fiber", variant: "258 x 258", surface: "carbon_fiber", plateType: "other", fits: WHAM_258, size: "258 x 258 mm", page: "flexi-plate-with-carbon-fiber-bambu-lab-a1-x1-p1-258-x-258", id: "41257049456738" },
    { line: "XTR Flexi Plate with Textured ULTEM PEI", variant: "258 x 258", surface: "textured_pei", plateType: "textured_pei", fits: WHAM_258, size: "258 x 258 mm", page: "powder-painted-pei-flexi-plate-258-x-258-bambu-lab-x1-x1-carbon-or-x1c-x1e-p1p-and-p1ps", id: "40874873618530" },
    { line: "XTR Flexi Plate with PEX", variant: "355 x 325 (H2D / H2D PRO / H2S)", surface: "pex", plateType: "other", fits: ["H2D", "H2D Pro", "H2S"], size: "355 x 325 mm", page: "xtr-flexi-plate-with-pex-bambu-lab-h2d-355-x-325", id: "41873398169698" },
    { line: "Flexi Plate with Carbon Fiber", variant: "355 x 325 (H2D / H2D PRO / H2S)", surface: "carbon_fiber", plateType: "other", fits: ["H2D", "H2D Pro", "H2S"], size: "355 x 325 mm", page: "flexi-plate-with-carbon-fiber-bambu-lab-h2d-335-x-325", id: "42649997377634" },
  ]),
  ...shopPlates("FYSETC", "https://www.fysetc.com", [
    { line: "Double Sided Textured PEI Sheet", variant: "257x257mm", surface: "textured_pei", plateType: "textured_pei", fits: ["X1C", "X1", "X1E", "P1P", "P1S", "A1"], size: "257 x 257 mm", page: "257x257mm-double-sided-textured-pei-sheet-for-bambu-lab", id: "43392175997103" },
    { line: "CryoNix Build Plate", variant: "For Bambu A1 P1 X1", surface: "other", plateType: "other", fits: ["A1", ...P1, ...X1], size: null, page: "cryonix-build-plate-double-sided-steel-sheet-bambu-h2d-x1-p1", id: "45120659161263" },
    { line: "CryoNix Build Plate", variant: "For Bambu H2D", surface: "other", plateType: "other", fits: ["H2D"], size: null, page: "cryonix-build-plate-double-sided-steel-sheet-bambu-h2d-x1-p1", id: "45120659128495" },
  ]),
];

/** Every seeded row, in picker order (Bambu Lab first, then the third-party makers A-Z). */
export const ACCESSORY_CATALOG_SEED: readonly AccessoryCatalogSeed[] = [...BAMBU_ROWS, ...THIRD_PARTY_ROWS];

/** The makers' pages, for Settings and docs/how-it-works.md. */
export const ACCESSORY_CATALOG_SOURCES = [
  { brand: "Bambu Lab", url: "https://us.store.bambulab.com", note: "US store product pages (plates and hotends)" },
  { brand: "BIQU", url: "https://biqu.equipment", note: "Panda Build Plate, Panda BuildPlate CryoGrip Pro (blue and matte orange), Panda CryoGrip Pro for Bambu Lab (Glacier colors), CryoGrip Omni" },
  { brand: "Wham Bam", url: "https://whambamsystems.com", note: "Flexi Plates for Bambu Lab printers" },
  { brand: "FYSETC", url: "https://www.fysetc.com", note: "PEI and CryoNix sheets for Bambu Lab printers" },
] as const;
