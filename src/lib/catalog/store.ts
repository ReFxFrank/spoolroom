/**
 * Catalog store: writes normalized source records into the catalog cache tables.
 *
 * replaceCatalog is the only writer. One IMMEDIATE transaction per run:
 * - upsert every record on (source, source_ref), so re-running an import never duplicates a row
 *   and ids stay stable (materialized products point at source_ref, not at ids);
 * - replace each seen item's GTIN rows;
 * - rows of the imported sources that the run did not see get stale_at (kept, hidden from
 *   pickers and lookups); a row that comes back is un-staled;
 * - catalog_sources bookkeeping (version, validators, timestamps, counts, last_error cleared).
 *
 * Records are re-validated here (the parsers are the first line, this is the backstop): blank
 * required text drops the record, unparseable hexes / numbers / GTINs become null or are dropped.
 *
 * Renames: a record with formerRefs (OFD moved_from uuids) whose new ref isn't stored yet re-keys
 * the row of a former ref (id and GTINs kept) instead of staling it and inserting a new row, and
 * products materialized from the former ref get their source_ref prefix rewritten to the new ref
 * (identity only: no product fact is ever changed). Otherwise products, brands and barcodes are
 * never touched.
 */
import "server-only";
import type Database from "better-sqlite3";
import type { Db } from "@/db/client";
import { isHttpUrl } from "@/lib/safe-url";
import { normalizeRetailCode } from "@/lib/scan/gtin";
import { MAX_WEIGHT_G } from "@/lib/inventory/weights";
import { brandKey, buildCatalogSearchText, normalizeHex, swatchableHex } from "./normalize";
import {
  CATALOG_SOURCE_TO_DATA_SOURCE,
  CATALOG_SOURCES,
  type CatalogFormat,
  type CatalogRecord,
  type CatalogSource,
} from "./types";

export interface CatalogSourceVersion {
  version: string | null;
  etag: string | null;
  lastModified: string | null;
}

export interface CatalogImportMeta {
  /** One entry per source this run imported. Rows of these sources not in `records` go stale. */
  versions: Partial<Record<CatalogSource, CatalogSourceVersion>>;
}

export interface ReplaceCatalogResult {
  /** Catalog rows written (inserted or updated) by this run. */
  items: number;
  /** GTIN rows written by this run. */
  gtins: number;
  /** Rows of the imported sources that are stale after this run. */
  stale: number;
  /** Records dropped because a required field was blank or the source unknown. */
  skipped: number;
}

/** The better-sqlite3 handle behind a Drizzle db. */
export function rawSqlite(db: Db): Database.Database {
  const client = (db as Db & { $client?: Database.Database }).$client;
  if (!client || typeof client.prepare !== "function") throw new Error("The catalog needs a better-sqlite3 Drizzle database");
  return client;
}

// ---------------------------------------------------------------------------
// Sanitizing
// ---------------------------------------------------------------------------

interface CleanGtin {
  gtin: string;
  format: CatalogFormat | null;
  /** Listed on both a spool and a refill of this color (format is then null). */
  formatConflict: boolean;
  netWeightG: number | null;
  emptySpoolWeightG: number | null;
  source: CatalogSource;
}

interface CleanRecord {
  source: CatalogSource;
  sourceRef: string;
  brandName: string;
  brandKey: string;
  line: string | null;
  material: string;
  colorName: string;
  hexes: string[];
  hex: string | null;
  makerCode: string | null;
  bambuFilamentId: string | null;
  tagColorCode: string | null;
  colorType: string | null;
  diameterMm: number | null;
  density: number | null;
  nozzleTempMinC: number | null;
  nozzleTempMaxC: number | null;
  bedTempMinC: number | null;
  bedTempMaxC: number | null;
  emptySpoolWeightG: number | null;
  defaultNetWeightG: number | null;
  sourceUrl: string | null;
  searchText: string;
  gtins: CleanGtin[];
  formerRefs: string[];
}

const SOURCE_SET = new Set<string>(CATALOG_SOURCES);

/**
 * Version of what the parsers write into catalog_items. A source imported by an older version is
 * downloaded in full once (no validators), so new columns get filled without waiting for an upstream
 * change. 2 = Phase 5 (catalog_items.tag_color_code).
 */
export const CATALOG_PARSER_VERSION = 2;

/** Bambu tag color code ("W1", "Y0"; "W01" -> "W1"), or null. Same rule as ams-model splitTrayIdName. */
export function normalizeTagColorCode(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const m = /^([A-Z]{1,4})0*(\d{1,3})$/.exec(v.trim().toUpperCase());
  return m ? `${m[1]}${m[2]}` : null;
}

function str(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const t = v.replace(/\s+/g, " ").trim();
  return t ? t.slice(0, max) : null;
}

function num(v: unknown, min: number, max: number, opts: { exclusiveMin?: boolean } = {}): number | null {
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  if (opts.exclusiveMin ? v <= min : v < min) return null;
  return v > max ? null : v;
}

function int(v: unknown, min: number, max: number): number | null {
  const n = num(v, min, max);
  return n === null ? null : Math.round(n);
}

function grams(v: unknown): number | null {
  return num(v, 0, MAX_WEIGHT_G, { exclusiveMin: true });
}

/** A min/max pair that satisfies products' CHECK (min <= max); an inverted pair is dropped. */
function range(min: number | null, max: number | null): [number | null, number | null] {
  if (min !== null && max !== null && min > max) return [null, null];
  return [min, max];
}

function cleanGtin(v: unknown): string | null {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const digits = String(v).replace(/[\s-]/g, "");
  if (!/^\d{8,14}$/.test(digits)) return null;
  try {
    const n = normalizeRetailCode(digits);
    return n.kind === "gtin" ? n.code : null;
  } catch {
    return null;
  }
}

function sanitize(r: CatalogRecord): CleanRecord | null {
  if (!r || typeof r !== "object" || !SOURCE_SET.has(r.source)) return null;
  const sourceRef = str(r.sourceRef, 300);
  const brandName = str(r.brandName, 120);
  const material = str(r.material, 60);
  const colorName = str(r.colorName, 120);
  if (!sourceRef || !brandName || !material || !colorName) return null;

  const hexes = (Array.isArray(r.hexes) ? r.hexes : []).map(normalizeHex).filter((h): h is string => h !== null).slice(0, 16);
  const line = str(r.line, 120);
  const makerCode = str(r.makerCode, 40);
  const bambuFilamentId = str(r.bambuFilamentId, 20);
  const tagColorCode = normalizeTagColorCode(r.tagColorCode);
  const [nozzleTempMinC, nozzleTempMaxC] = range(int(r.nozzleTempMinC, 0, 600), int(r.nozzleTempMaxC, 0, 600));
  const [bedTempMinC, bedTempMaxC] = range(int(r.bedTempMinC, 0, 200), int(r.bedTempMaxC, 0, 200));

  // GTINs, deduplicated per item. One GTIN listed for two packagings (OFD lists some Bambu GTINs
  // on both the spool and the refill size) gets format null and formatConflict: the box decides,
  // not the data, on every scan. Any other disagreement (a marked size vs an unmarked one) is only
  // unknown (null, no conflict): the owner's choice on the first scan is saved with the barcode.
  const byGtin = new Map<string, CleanGtin>();
  const named = new Map<string, Set<string>>();
  const sizes = Array.isArray(r.sizes) ? r.sizes : [];
  for (const s of sizes) {
    if (!s || typeof s !== "object") continue;
    const gtin = cleanGtin(s.gtin);
    if (!gtin) continue;
    const format = s.format === "spool" || s.format === "refill" ? s.format : null;
    const formats = named.get(gtin) ?? new Set<string>();
    if (format) formats.add(format);
    if (s.formatConflict === true) formats.add("conflict");
    named.set(gtin, formats);
    const entry: CleanGtin = {
      gtin,
      format,
      formatConflict: false,
      netWeightG: grams(s.netWeightG),
      emptySpoolWeightG: grams(s.emptySpoolWeightG),
      source: s.source && SOURCE_SET.has(s.source) ? s.source : r.source,
    };
    const prev = byGtin.get(gtin);
    if (!prev) {
      byGtin.set(gtin, entry);
      continue;
    }
    if (prev.format !== entry.format) prev.format = null;
    if (prev.netWeightG === null) prev.netWeightG = entry.netWeightG;
    if (prev.emptySpoolWeightG === null) prev.emptySpoolWeightG = entry.emptySpoolWeightG;
  }
  for (const g of byGtin.values()) {
    const formats = named.get(g.gtin)!;
    if (formats.has("conflict") || (formats.has("spool") && formats.has("refill"))) {
      g.format = null;
      g.formatConflict = true;
    }
  }

  const sizeWeights = sizes.filter((s) => s && typeof s === "object");
  const defaultNetWeightG =
    grams(r.defaultNetWeightG) ??
    grams(sizeWeights.find((s) => s.format === "spool" && grams(s.netWeightG))?.netWeightG) ??
    grams(sizeWeights.find((s) => grams(s.netWeightG))?.netWeightG);
  const emptySpoolWeightG =
    grams(r.emptySpoolWeightG) ??
    grams(sizeWeights.find((s) => s.format !== "refill" && grams(s.emptySpoolWeightG))?.emptySpoolWeightG);

  const sourceUrl = typeof r.sourceUrl === "string" && isHttpUrl(r.sourceUrl.trim()) ? r.sourceUrl.trim().slice(0, 2000) : null;

  return {
    source: r.source,
    sourceRef,
    brandName,
    brandKey: brandKey(brandName),
    line,
    material,
    colorName,
    hexes,
    // A fully transparent first hex ("#00000000", clear filament) is no swatch: hex stays null
    // ("No hex"); hexes keeps the raw value as provenance.
    hex: swatchableHex(hexes[0] ?? null),
    makerCode,
    bambuFilamentId,
    tagColorCode,
    colorType: str(r.colorType, 40),
    diameterMm: num(r.diameterMm, 0, 5, { exclusiveMin: true }),
    density: num(r.density, 0.1, 10),
    nozzleTempMinC,
    nozzleTempMaxC,
    bedTempMinC,
    bedTempMaxC,
    emptySpoolWeightG,
    defaultNetWeightG,
    sourceUrl,
    searchText: buildCatalogSearchText({ brandName, line, material, colorName, makerCode, bambuFilamentId, hexes }),
    gtins: [...byGtin.values()],
    formerRefs: (Array.isArray(r.formerRefs) ? r.formerRefs : [])
      .map((f) => str(f, 300))
      .filter((f): f is string => f !== null && f !== sourceRef)
      .slice(0, 20),
  };
}

/** Sanitizes and de-duplicates records on (source, source_ref): the first wins, GTINs are merged. */
function cleanRecords(records: readonly CatalogRecord[]): { clean: CleanRecord[]; skipped: number } {
  const byKey = new Map<string, CleanRecord>();
  let skipped = 0;
  for (const r of records) {
    const c = sanitize(r);
    if (!c) {
      skipped++;
      continue;
    }
    const key = `${c.source}\u0000${c.sourceRef}`;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, c);
      continue;
    }
    for (const g of c.gtins) if (!prev.gtins.some((p) => p.gtin === g.gtin)) prev.gtins.push(g);
  }
  return { clean: [...byKey.values()], skipped };
}

// ---------------------------------------------------------------------------
// replaceCatalog
// ---------------------------------------------------------------------------

const ITEM_COLUMNS = [
  "source",
  "source_ref",
  "brand_name",
  "brand_key",
  "line",
  "material",
  "color_name",
  "hexes",
  "hex",
  "maker_code",
  "bambu_filament_id",
  "tag_color_code",
  "color_type",
  "diameter_mm",
  "density",
  "nozzle_temp_min_c",
  "nozzle_temp_max_c",
  "bed_temp_min_c",
  "bed_temp_max_c",
  "empty_spool_weight_g",
  "default_net_weight_g",
  "source_url",
  "search_text",
] as const;

const UPSERT_ITEM_SQL = `insert into catalog_items (${ITEM_COLUMNS.join(", ")}, stale_at, created_at, updated_at)
  values (${ITEM_COLUMNS.map(() => "?").join(", ")}, null, ?, ?)
  on conflict (source, source_ref) do update set
  ${ITEM_COLUMNS.filter((c) => c !== "source" && c !== "source_ref")
    .map((c) => `${c} = excluded.${c}`)
    .join(", ")},
  stale_at = null, updated_at = excluded.updated_at
  returning id`;

/**
 * Writes `records` into the catalog in one IMMEDIATE transaction (see the file comment).
 * Idempotent: the same input twice leaves the same rows, ids and counts.
 */
export function replaceCatalog(
  db: Db,
  records: readonly CatalogRecord[],
  meta: CatalogImportMeta,
  now: Date = new Date(),
): ReplaceCatalogResult {
  const sqlite = rawSqlite(db);
  const { clean, skipped } = cleanRecords(records);
  const included = new Set<CatalogSource>(
    [...(Object.keys(meta.versions) as CatalogSource[]), ...clean.map((c) => c.source)].filter((s) => SOURCE_SET.has(s)),
  );
  const at = now.getTime();

  const run = sqlite.transaction((): ReplaceCatalogResult => {
    const upsert = sqlite.prepare(UPSERT_ITEM_SQL);
    const deleteGtins = sqlite.prepare("delete from catalog_gtins where catalog_item_id = ?");
    const insertGtin = sqlite.prepare(
      "insert into catalog_gtins (gtin, catalog_item_id, format, format_conflict, net_weight_g, empty_spool_weight_g, source) values (?, ?, ?, ?, ?, ?, ?)",
    );
    const seen = new Map<CatalogSource, number[]>();
    let gtins = 0;

    // Renames first: re-key a former ref's row when the new ref isn't stored and the former ref
    // isn't itself a current record of this run.
    const currentRefs = new Set(clean.map((c) => `${c.source}\u0000${c.sourceRef}`));
    const findRow = sqlite.prepare("select id from catalog_items where source = ? and source_ref = ?");
    const rekeyRow = sqlite.prepare("update catalog_items set source_ref = ? where id = ?");
    const productsOfRef = sqlite.prepare(
      "select id, source_ref from products where data_source = ? and substr(source_ref, 1, length(?) + 1) = ? || '|'",
    );
    const productRefTaken = sqlite.prepare("select 1 from products where data_source = ? and source_ref = ?");
    const rekeyProduct = sqlite.prepare("update products set source_ref = ? where id = ?");
    for (const c of clean) {
      if (!c.formerRefs.length || findRow.get(c.source, c.sourceRef)) continue;
      const former = c.formerRefs.find(
        (f) => !currentRefs.has(`${c.source}\u0000${f}`) && findRow.get(c.source, f) !== undefined,
      );
      if (!former) continue;
      const row = findRow.get(c.source, former) as { id: number };
      rekeyRow.run(c.sourceRef, row.id);
      const dataSource = CATALOG_SOURCE_TO_DATA_SOURCE[c.source];
      for (const p of productsOfRef.all(dataSource, former, former) as { id: number; source_ref: string }[]) {
        const next = c.sourceRef + p.source_ref.slice(former.length);
        if (!productRefTaken.get(dataSource, next)) rekeyProduct.run(next, p.id);
      }
    }

    for (const c of clean) {
      const { id } = upsert.get(
        c.source,
        c.sourceRef,
        c.brandName,
        c.brandKey,
        c.line,
        c.material,
        c.colorName,
        JSON.stringify(c.hexes),
        c.hex,
        c.makerCode,
        c.bambuFilamentId,
        c.tagColorCode,
        c.colorType,
        c.diameterMm,
        c.density,
        c.nozzleTempMinC,
        c.nozzleTempMaxC,
        c.bedTempMinC,
        c.bedTempMaxC,
        c.emptySpoolWeightG,
        c.defaultNetWeightG,
        c.sourceUrl,
        c.searchText,
        at,
        at,
      ) as { id: number };
      deleteGtins.run(id);
      for (const g of c.gtins) {
        insertGtin.run(g.gtin, id, g.format, g.formatConflict ? 1 : 0, g.netWeightG, g.emptySpoolWeightG, g.source);
        gtins++;
      }
      const list = seen.get(c.source) ?? [];
      list.push(id);
      seen.set(c.source, list);
    }

    const markStale = sqlite.prepare(
      "update catalog_items set stale_at = ?, updated_at = ? where source = ? and stale_at is null and id not in (select value from json_each(?))",
    );
    const countItems = sqlite.prepare("select count(*) as n from catalog_items where source = ? and stale_at is null");
    const countStale = sqlite.prepare("select count(*) as n from catalog_items where source = ? and stale_at is not null");
    const countGtins = sqlite.prepare(
      // Per color source (Bambu colors carry OFD GTINs), the same as getCatalogStatus.
      "select count(*) as n from catalog_gtins g join catalog_items i on i.id = g.catalog_item_id where i.source = ? and i.stale_at is null",
    );
    const upsertSource = sqlite.prepare(`insert into catalog_sources
      (source, version, etag, last_modified, fetched_at, imported_at, checked_at, item_count, gtin_count, last_error, updated_at, parser_version)
      values (@source, @version, @etag, @lastModified, @at, @at, @at, @items, @gtins, null, @at, ${CATALOG_PARSER_VERSION})
      on conflict (source) do update set
        version = excluded.version, etag = excluded.etag, last_modified = excluded.last_modified,
        fetched_at = excluded.fetched_at, imported_at = excluded.imported_at, checked_at = excluded.checked_at,
        item_count = excluded.item_count, gtin_count = excluded.gtin_count, last_error = null,
        updated_at = excluded.updated_at, parser_version = excluded.parser_version`);

    let stale = 0;
    for (const source of included) {
      markStale.run(at, at, source, JSON.stringify(seen.get(source) ?? []));
      stale += (countStale.get(source) as { n: number }).n;
    }
    // Counts for every source (an import of one source can move GTINs of another).
    for (const source of CATALOG_SOURCES) {
      const items = (countItems.get(source) as { n: number }).n;
      const gtinCount = (countGtins.get(source) as { n: number }).n;
      if (included.has(source)) {
        const v = meta.versions[source];
        upsertSource.run({
          source,
          version: v?.version ?? null,
          etag: v?.etag ?? null,
          lastModified: v?.lastModified ?? null,
          at,
          items,
          gtins: gtinCount,
        });
      } else {
        sqlite
          .prepare("update catalog_sources set item_count = ?, gtin_count = ?, updated_at = ? where source = ?")
          .run(items, gtinCount, at, source);
      }
    }
    return { items: clean.length, gtins, stale, skipped };
  });
  return run.immediate();
}

// ---------------------------------------------------------------------------
// Source bookkeeping used by refresh
// ---------------------------------------------------------------------------

/** Records a successful check (200 or 304) without a rebuild. */
export function markSourcesChecked(db: Db, sources: readonly CatalogSource[], now: Date = new Date()): void {
  const sqlite = rawSqlite(db);
  const at = now.getTime();
  const stmt = sqlite.prepare(`insert into catalog_sources (source, checked_at, last_error, updated_at) values (?, ?, null, ?)
    on conflict (source) do update set checked_at = excluded.checked_at, last_error = null, updated_at = excluded.updated_at`);
  sqlite.transaction(() => {
    for (const s of sources) stmt.run(s, at, at);
  })();
}

/** Stores a failure message (no secrets: callers pass a short, sanitized message). */
export function markSourceError(db: Db, source: CatalogSource, message: string, now: Date = new Date()): void {
  const at = now.getTime();
  rawSqlite(db)
    .prepare(`insert into catalog_sources (source, last_error, updated_at) values (?, ?, ?)
      on conflict (source) do update set last_error = excluded.last_error, updated_at = excluded.updated_at`)
    .run(source, message.slice(0, 500), at);
}
