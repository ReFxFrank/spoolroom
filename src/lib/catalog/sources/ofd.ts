import "server-only";
import { z } from "zod";
import type { CatalogFormat, CatalogRecord, CatalogSizeRecord } from "@/lib/catalog/types";
import {
  BAMBU_BRAND_KEY,
  brandMatchKey,
  canonicalGtin,
  dedupeSizes,
  normalizeHex,
  pickDefaultNetWeight,
  pickEmptySpoolWeight,
  positive,
  temperature,
  text,
  WarningLog,
} from "./normalize";

// Parser for the Open Filament Database bulk export (json/all.json, MIT).
// Shape: flat arrays brands, materials, filaments, variants, sizes linked by `id` foreign keys
// (brand_id, material_id, filament_id, variant_id). `id` is derived from the slug path and changes
// on renames, so records are keyed on the variant `uuid` (with `moved_from` = former uuids).
// One record per variant (color). Sizes of another diameter than 1.75 mm become their own record
// ("<uuid>|d2.85") so a record's diameter is always one value.

export const OFD_ALL_URL = "https://api.openfilamentdatabase.org/json/all.json.gz";
export const OFD_INDEX_URL = "https://api.openfilamentdatabase.org/api/v1/index.json";
const OFD_API_BASE = "https://api.openfilamentdatabase.org/api/v1";

const idRow = { id: z.string(), uuid: z.string().optional() };

const brandSchema = z.object({ ...idRow, name: z.unknown(), slug: z.unknown().optional() }).loose();
const materialSchema = z.object({ ...idRow, material: z.unknown(), slug: z.unknown().optional() }).loose();
const filamentSchema = z
  .object({
    ...idRow,
    brand_id: z.string(),
    material_id: z.string().optional(),
    material: z.unknown().optional(),
    name: z.unknown(),
    slug: z.unknown().optional(),
    density: z.unknown().optional(),
    min_print_temperature: z.unknown().optional(),
    max_print_temperature: z.unknown().optional(),
    min_bed_temperature: z.unknown().optional(),
    max_bed_temperature: z.unknown().optional(),
    slicer_settings: z.unknown().optional(),
  })
  .loose();
const variantSchema = z
  .object({
    id: z.string(),
    uuid: z.string(),
    filament_id: z.string(),
    name: z.unknown(),
    slug: z.unknown().optional(),
    color_hex: z.unknown().optional(),
    color_hexes: z.array(z.unknown()).optional(),
    traits: z.record(z.string(), z.unknown()).optional(),
    moved_from: z.array(z.unknown()).optional(),
  })
  .loose();
const sizeSchema = z
  .object({
    variant_id: z.string(),
    filament_weight: z.unknown().optional(),
    diameter: z.unknown().optional(),
    gtin: z.unknown().optional(),
    ean: z.unknown().optional(),
    article_number: z.unknown().optional(),
    empty_spool_weight: z.unknown().optional(),
    container_material: z.unknown().optional(),
    spool_refill: z.unknown().optional(),
  })
  .loose();

const payloadSchema = z
  .object({
    brands: z.array(z.unknown()),
    materials: z.array(z.unknown()),
    filaments: z.array(z.unknown()),
    variants: z.array(z.unknown()),
    sizes: z.array(z.unknown()),
  })
  .loose();

type Brand = z.infer<typeof brandSchema>;
type Material = z.infer<typeof materialSchema>;
type Filament = z.infer<typeof filamentSchema>;
type Size = z.infer<typeof sizeSchema>;

function parseRows<T>(rows: unknown[], schema: z.ZodType<T>, log: WarningLog, what: string): T[] {
  const out: T[] = [];
  for (const raw of rows) {
    const r = schema.safeParse(raw);
    if (r.success) out.push(r.data);
    else log.add(`skipped ${what} that don't match the expected shape`);
  }
  return out;
}

/**
 * Spool or refill, when the size says so clearly: container_material "refill" or spool_refill true
 * -> refill; a plastic/cardboard/metal container or spool_refill false -> spool. Conflicting or
 * missing -> null (unknown).
 */
export function ofdSizeFormat(containerMaterial: unknown, spoolRefill: unknown): CatalogFormat | null {
  const cm = typeof containerMaterial === "string" ? containerMaterial.trim().toLowerCase() : "";
  const fromContainer: CatalogFormat | null = cm === "refill" ? "refill" : cm ? "spool" : null;
  const fromFlag: CatalogFormat | null = spoolRefill === true ? "refill" : spoolRefill === false ? "spool" : null;
  if (fromContainer && fromFlag && fromContainer !== fromFlag) return null;
  return fromContainer ?? fromFlag;
}

/** "PLA PLA Matte" -> "PLA Matte". Only a duplicated leading material word is removed. */
function cleanLine(name: string, material: string): string {
  const esc = material.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return name.replace(new RegExp(`^(${esc})\\s+${esc}\\b\\s*`, "i"), "$1 ").trim();
}

function diameterKey(d: number | null): string {
  return d === null || d === 1.75 ? "" : `|d${d}`;
}

function bambuIdOf(f: Filament): string | null {
  const s = f.slicer_settings;
  if (!s || typeof s !== "object") return null;
  const bs = (s as Record<string, unknown>).bambustudio;
  if (!bs || typeof bs !== "object") return null;
  const id = (bs as Record<string, unknown>).id;
  return typeof id === "string" && /^GF[A-Z0-9]{2,6}$/.test(id) ? id : null;
}

export function parseOfd(payload: unknown): { records: CatalogRecord[]; warnings: string[] } {
  const parsed = payloadSchema.safeParse(payload);
  if (!parsed.success) {
    throw new Error("Open Filament Database export: expected brands, materials, filaments, variants and sizes arrays.");
  }
  const log = new WarningLog("ofd");
  const p = parsed.data;
  const brands = new Map<string, Brand>(parseRows(p.brands, brandSchema, log, "brands").map((b) => [b.id, b]));
  const materials = new Map<string, Material>(parseRows(p.materials, materialSchema, log, "materials").map((m) => [m.id, m]));
  const filaments = new Map<string, Filament>(parseRows(p.filaments, filamentSchema, log, "filaments").map((f) => [f.id, f]));
  const sizesByVariant = new Map<string, Size[]>();
  for (const s of parseRows(p.sizes, sizeSchema, log, "sizes")) {
    const list = sizesByVariant.get(s.variant_id);
    if (list) list.push(s);
    else sizesByVariant.set(s.variant_id, [s]);
  }

  const records: CatalogRecord[] = [];
  const seenRefs = new Set<string>();

  for (const v of parseRows(p.variants, variantSchema, log, "variants")) {
    const f = filaments.get(v.filament_id);
    const brand = f ? brands.get(f.brand_id) : undefined;
    const brandName = brand ? text(brand.name) : null;
    if (!f || !brand || !brandName) {
      log.add("skipped variants whose filament or brand is missing", v.uuid);
      continue;
    }
    const materialRow = f.material_id ? materials.get(f.material_id) : undefined;
    const material = (text(materialRow?.material) ?? text(f.material))?.toUpperCase() ?? null;
    const lineName = text(f.name);
    const colorName = text(v.name);
    if (!material || !colorName) {
      log.add("skipped variants without a material or color name", v.uuid);
      continue;
    }
    const line = lineName ? cleanLine(lineName, material) : null;

    const listed = v.color_hexes && v.color_hexes.length > 0 ? v.color_hexes : [v.color_hex];
    const hexes: string[] = [];
    for (const h of listed) {
      if (h === undefined || h === null || h === "") continue;
      const hex = normalizeHex(h);
      if (hex) {
        if (!hexes.includes(hex)) hexes.push(hex);
      } else log.add("dropped unreadable hex values", `${v.uuid} ${String(h)}`);
    }
    const traits = v.traits ?? {};
    const colorType =
      hexes.length > 1 ? (traits.gradual_color_change === true ? "gradient" : "multi") : hexes.length === 1 ? "solid" : null;

    const isBambu = brandMatchKey(brandName) === BAMBU_BRAND_KEY;
    const formerUuids = (v.moved_from ?? []).filter((x): x is string => typeof x === "string" && x.length > 0);

    // Split the variant's sizes by diameter.
    const groups = new Map<string, { diameter: number | null; sizes: Size[] }>();
    const sizes = sizesByVariant.get(v.id) ?? [];
    for (const s of sizes) {
      const d = positive(s.diameter, 10);
      const key = diameterKey(d);
      const g = groups.get(key);
      if (g) {
        g.sizes.push(s);
        if (g.diameter === null) g.diameter = d;
      } else groups.set(key, { diameter: d, sizes: [s] });
    }
    if (groups.size === 0) groups.set("", { diameter: null, sizes: [] });

    for (const [suffix, group] of groups) {
      const sizeRecords: CatalogSizeRecord[] = [];
      const codes = new Set<string>();
      for (const s of group.sizes) {
        const article = text(s.article_number);
        if (article) codes.add(article);
        let gtin: string | null = null;
        const rawGtin = s.gtin ?? s.ean;
        const g = canonicalGtin(rawGtin);
        if (g && "code" in g) gtin = g.code;
        else if (g) log.add("dropped GTINs with a bad check digit or length", `${g.invalid} (${brandName} ${colorName})`);
        sizeRecords.push({
          gtin,
          format: ofdSizeFormat(s.container_material, s.spool_refill),
          netWeightG: positive(s.filament_weight, 100_000),
          emptySpoolWeightG: positive(s.empty_spool_weight, 10_000),
        });
      }
      const deduped = dedupeSizes(sizeRecords);
      const sourceRef = `${v.uuid}${suffix}`;
      if (seenRefs.has(sourceRef)) {
        log.add("skipped duplicate variant uuids", sourceRef);
        continue;
      }
      seenRefs.add(sourceRef);

      const brandSlug = text(brand.slug);
      const materialSlug = text(materialRow?.slug);
      const filamentSlug = text(f.slug);
      const variantSlug = text(v.slug);
      const sourceUrl =
        brandSlug && materialSlug && filamentSlug && variantSlug
          ? `${OFD_API_BASE}/brands/${encodeURIComponent(brandSlug)}/materials/${encodeURIComponent(materialSlug)}/filaments/${encodeURIComponent(filamentSlug)}/variants/${encodeURIComponent(variantSlug)}.json`
          : OFD_ALL_URL;

      const record: CatalogRecord = {
        source: "ofd",
        sourceRef,
        brandName,
        line,
        material,
        colorName,
        hexes,
        makerCode: codes.size === 1 ? [...codes][0] : null,
        bambuFilamentId: isBambu ? bambuIdOf(f) : null,
        colorType,
        diameterMm: group.diameter,
        density: positive(f.density, 10),
        nozzleTempMinC: temperature(f.min_print_temperature),
        nozzleTempMaxC: temperature(f.max_print_temperature),
        bedTempMinC: temperature(f.min_bed_temperature),
        bedTempMaxC: temperature(f.max_bed_temperature),
        emptySpoolWeightG: pickEmptySpoolWeight(deduped),
        sizes: deduped,
        defaultNetWeightG: pickDefaultNetWeight(deduped),
        sourceUrl,
      };
      if (formerUuids.length > 0) record.formerRefs = formerUuids.map((u) => `${u}${suffix}`);
      records.push(record);
    }
  }
  if (p.variants.length > 0 && records.length === 0) {
    throw new Error("Open Filament Database export: no usable variants (the file format may have changed).");
  }
  return { records, warnings: log.toArray() };
}
