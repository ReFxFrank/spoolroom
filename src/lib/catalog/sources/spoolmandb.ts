import "server-only";
import { z } from "zod";
import type { CatalogFormat, CatalogRecord, CatalogSizeRecord } from "@/lib/catalog/types";
import {
  dedupeSizes,
  foldText,
  materialFamily,
  normalizeHex,
  pickDefaultNetWeight,
  pickEmptySpoolWeight,
  positive,
  temperature,
  text,
  WarningLog,
} from "./normalize";

// Parser for SpoolmanDB's compiled filaments.json (MIT, community data).
// One row per color x weight x diameter x spool type (SKU level), no barcodes, no maker codes.
// The `id` is built from display fields and changes on renames, so records are keyed on
// manufacturer + material + name instead, collapsed to one record per color (per diameter).
// Hexes may be sampled from product photos: the record's source ("spoolmandb") marks that.

export const SPOOLMANDB_URL = "https://donkie.github.io/SpoolmanDB/filaments.json";

const rowSchema = z
  .object({
    manufacturer: z.unknown(),
    name: z.unknown(),
    material: z.unknown(),
    density: z.unknown().optional(),
    weight: z.unknown().optional(),
    spool_weight: z.unknown().optional(),
    spool_type: z.unknown().optional(),
    diameter: z.unknown().optional(),
    color_hex: z.unknown().optional(),
    color_hexes: z.array(z.unknown()).nullish(),
    extruder_temp: z.unknown().optional(),
    extruder_temp_range: z.array(z.unknown()).nullish(),
    bed_temp: z.unknown().optional(),
    bed_temp_range: z.array(z.unknown()).nullish(),
    multi_color_direction: z.unknown().optional(),
  })
  .loose();

type Row = z.infer<typeof rowSchema>;

function slugPart(s: string): string {
  return foldText(s).replace(/ /g, "-");
}

/** Stable color key: "<manufacturer>|<material>|<name>" folded, plus "|d2.85" for non-1.75 mm. */
export function spoolmanColorKey(manufacturer: string, material: string, name: string, diameter: number | null): string {
  // "PLA+" and "PLA" are different products: keep the plus.
  const base = `${slugPart(manufacturer)}|${slugPart(material.replace(/\+/g, " plus "))}|${slugPart(name)}`;
  return diameter === null || diameter === 1.75 ? base : `${base}|d${diameter}`;
}

function spoolFormat(spoolType: unknown): CatalogFormat | null {
  return spoolType === "plastic" || spoolType === "cardboard" || spoolType === "metal" ? "spool" : null;
}

function range(single: unknown, pair: unknown[] | null | undefined): [number | null, number | null] {
  if (pair && pair.length === 2) {
    const lo = temperature(pair[0]);
    const hi = temperature(pair[1]);
    if (lo !== null && hi !== null) return lo <= hi ? [lo, hi] : [hi, lo];
  }
  const t = temperature(single);
  return [t, t];
}

function hexesOf(r: Row, log: WarningLog, label: string): string[] {
  const listed = r.color_hexes && r.color_hexes.length > 0 ? r.color_hexes : r.color_hex ? [r.color_hex] : [];
  const out: string[] = [];
  for (const h of listed) {
    const hex = normalizeHex(h);
    if (hex) {
      if (!out.includes(hex)) out.push(hex);
    } else log.add("dropped unreadable hex values", `${label} ${String(h)}`);
  }
  return out;
}

export function parseSpoolmanDb(payload: unknown): { records: CatalogRecord[]; warnings: string[] } {
  if (!Array.isArray(payload)) throw new Error("SpoolmanDB filaments.json: expected an array.");
  const log = new WarningLog("spoolmandb");
  const groups = new Map<string, { rows: Row[]; manufacturer: string; material: string; name: string; diameter: number | null }>();

  for (const raw of payload) {
    const parsed = rowSchema.safeParse(raw);
    if (!parsed.success) {
      log.add("skipped rows that don't match the expected shape");
      continue;
    }
    const r = parsed.data;
    const manufacturer = text(r.manufacturer);
    const name = text(r.name);
    const material = text(r.material)?.toUpperCase() ?? null;
    if (!manufacturer || !name || !material) {
      log.add("skipped rows without a manufacturer, name or material");
      continue;
    }
    const diameter = positive(r.diameter, 10);
    const key = spoolmanColorKey(manufacturer, material, name, diameter);
    const g = groups.get(key);
    if (g) g.rows.push(r);
    else groups.set(key, { rows: [r], manufacturer, material, name, diameter });
  }

  const records: CatalogRecord[] = [];
  for (const [key, g] of groups) {
    const label = `${g.manufacturer} ${g.material} ${g.name}`;
    // Hex: the first row that has one. Rows of one color normally agree; note it when they don't.
    let hexes: string[] = [];
    let colorRow: Row | null = null;
    for (const r of g.rows) {
      const h = hexesOf(r, log, label);
      if (h.length === 0) continue;
      if (hexes.length === 0) {
        hexes = h;
        colorRow = r;
      } else if (h[0] !== hexes[0]) log.add("colors whose sizes list different hexes (kept the first)", label);
    }
    const sizes: CatalogSizeRecord[] = g.rows.map((r) => ({
      gtin: null,
      format: spoolFormat(r.spool_type),
      netWeightG: positive(r.weight, 100_000),
      emptySpoolWeightG: positive(r.spool_weight, 10_000),
    }));
    const deduped = dedupeSizes(sizes);
    const first = g.rows[0];
    const [nozzleMin, nozzleMax] = range(first.extruder_temp, first.extruder_temp_range);
    const [bedMin, bedMax] = range(first.bed_temp, first.bed_temp_range);
    const family = materialFamily(g.material);
    const direction = colorRow?.multi_color_direction;
    const colorType =
      hexes.length > 1 ? (direction === "longitudinal" ? "gradient" : "multi") : hexes.length === 1 ? "solid" : null;
    const density = g.rows.map((r) => positive(r.density, 10)).find((d) => d !== null) ?? null;

    records.push({
      source: "spoolmandb",
      sourceRef: key,
      brandName: g.manufacturer,
      // SpoolmanDB has no line field; a material code like "PLA+" or "PETG-CF" is the closest thing.
      line: family !== g.material ? g.material : null,
      material: family,
      colorName: g.name,
      hexes,
      makerCode: null,
      bambuFilamentId: null,
      colorType,
      diameterMm: g.diameter,
      density,
      nozzleTempMinC: nozzleMin,
      nozzleTempMaxC: nozzleMax,
      bedTempMinC: bedMin,
      bedTempMaxC: bedMax,
      emptySpoolWeightG: pickEmptySpoolWeight(deduped),
      sizes: deduped,
      defaultNetWeightG: pickDefaultNetWeight(deduped),
      sourceUrl: SPOOLMANDB_URL,
    });
  }
  if (payload.length > 0 && records.length === 0) {
    throw new Error("SpoolmanDB filaments.json: no usable rows (the file format may have changed).");
  }
  return { records, warnings: log.toArray() };
}
