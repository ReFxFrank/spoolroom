/**
 * Catalog reads for the cascade picker, the typeahead and the scan resolver. Server-only,
 * synchronous, db first. The owner's own products are merged in everywhere: a color the owner already has is
 * returned as kind "product" and the catalog row it came from is hidden. Stale rows are hidden.
 */
import "server-only";
import { and, asc, count, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { brands, products } from "@/db/schema/inventory";
import { catalogGtins, catalogItems, type CatalogItemRow } from "@/db/schema/catalog";
import type { DbLike } from "@/lib/inventory/db";
import { bothPackagingGtins } from "@/lib/inventory/settings";
import { buildProductSearchText, foldText, matchProducts } from "@/lib/inventory/product-search";
import { normalizeRetailCode } from "@/lib/scan/gtin";
import { brandMatchKey } from "./sources/normalize";
import {
  BAMBU_BRAND_KEY,
  BAMBU_BRAND_NAME,
  brandKey,
  catalogRefOfProductSourceRef,
  catalogSourceOfDataSource,
  isBambuColorCode,
  looseKey,
  searchTokens,
  sourceRank,
  swatchableHex,
} from "./normalize";
import {
  BAMBU_GTIN_PREFIXES,
  type CatalogBrandOption,
  type CatalogFormat,
  type CatalogGtinMatch,
  type CatalogItem,
  type CatalogLineOption,
  type CatalogPick,
  type CatalogSource,
} from "./types";

// ---------------------------------------------------------------------------
// The owner's products <-> catalog rows
// ---------------------------------------------------------------------------

interface LinkedProduct {
  id: number;
  archived: boolean;
}

/**
 * Which of the owner's products stand for which catalog color: products materialized or linked from a
 * catalog row (data_source + source_ref "<catalog ref>|<format>|<grams>"), and products of the same
 * brand with the same 5-digit maker code (Bambu color code) entered by hand.
 */
export interface ProductLinkIndex {
  linked(item: Pick<CatalogItemRow, "source" | "sourceRef" | "brandKey" | "makerCode">): LinkedProduct[];
}

export function buildProductLinkIndex(db: DbLike): ProductLinkIndex {
  const rows = db
    .select({
      id: products.id,
      dataSource: products.dataSource,
      sourceRef: products.sourceRef,
      bambuColorCode: products.bambuColorCode,
      archivedAt: products.archivedAt,
      brandName: brands.name,
    })
    .from(products)
    .innerJoin(brands, eq(products.brandId, brands.id))
    .all();
  const byRef = new Map<string, LinkedProduct[]>();
  const byCode = new Map<string, LinkedProduct[]>();
  const push = (map: Map<string, LinkedProduct[]>, key: string, p: LinkedProduct) => {
    const list = map.get(key);
    if (list) list.push(p);
    else map.set(key, [p]);
  };
  for (const r of rows) {
    const p = { id: r.id, archived: r.archivedAt !== null };
    const source = catalogSourceOfDataSource(r.dataSource);
    const ref = source && r.sourceRef ? catalogRefOfProductSourceRef(r.sourceRef) : null;
    if (source && ref) push(byRef, `${source}\u0000${ref}`, p);
    if (isBambuColorCode(r.bambuColorCode)) push(byCode, `${brandMatchKey(r.brandName)}\u0000${r.bambuColorCode}`, p);
  }
  const matchKeyOf = new Map<string, string>();
  return {
    linked(item) {
      const out = [...(byRef.get(`${item.source}\u0000${item.sourceRef}`) ?? [])];
      if (isBambuColorCode(item.makerCode)) {
        let mk = matchKeyOf.get(item.brandKey);
        if (mk === undefined) {
          mk = brandMatchKey(item.brandKey);
          matchKeyOf.set(item.brandKey, mk);
        }
        for (const p of byCode.get(`${mk}\u0000${item.makerCode}`) ?? []) {
          if (!out.some((o) => o.id === p.id)) out.push(p);
        }
      }
      return out.sort((a, b) => a.id - b.id);
    },
  };
}

export function toCatalogItem(row: CatalogItemRow, index: ProductLinkIndex): CatalogItem {
  return {
    id: row.id,
    source: row.source,
    sourceRef: row.sourceRef,
    brandName: row.brandName,
    line: row.line,
    material: row.material,
    colorName: row.colorName,
    hex: row.hex,
    hexes: row.hexes ?? [],
    makerCode: row.makerCode,
    bambuFilamentId: row.bambuFilamentId,
    defaultNetWeightG: row.defaultNetWeightG,
    diameterMm: row.diameterMm,
    emptySpoolWeightG: row.emptySpoolWeightG,
    productIds: index.linked(row).map((p) => p.id),
  };
}

function catalogPick(row: CatalogItemRow): Extract<CatalogPick, { kind: "catalog" }> {
  const hexes = (row.hexes ?? []).map((h) => swatchableHex(h)).filter((h): h is string => h !== null);
  return {
    kind: "catalog",
    catalogItemId: row.id,
    source: row.source,
    brandName: row.brandName,
    line: row.line,
    material: row.material,
    colorName: row.colorName,
    hex: swatchableHex(row.hex),
    hexes: hexes.length > 1 ? hexes : [],
    makerCode: row.makerCode,
    defaultNetWeightG: row.defaultNetWeightG,
    diameterMm: row.diameterMm,
  };
}

/** 1.75 mm (or unknown) colors before other diameters, so a same-named 2.85 mm record sorts last. */
function diameterRank(row: Pick<CatalogItemRow, "diameterMm">): number {
  return row.diameterMm === null || row.diameterMm === 1.75 ? 0 : 1;
}

/**
 * Catalog brand_key values that stand for `name`: its own key plus every catalog brand whose loose
 * key matches (alphanumerics plus the importers' aliases: the owner's "eSUN" finds "eSUN 3D").
 */
function catalogBrandKeys(db: DbLike, name: string): string[] {
  const own = brandKey(name);
  const mk = brandMatchKey(name);
  const keys = new Set<string>(own ? [own] : []);
  if (!mk) return [...keys];
  for (const r of db.selectDistinct({ key: catalogItems.brandKey, name: catalogItems.brandName }).from(catalogItems).all()) {
    if (brandMatchKey(r.name) === mk) keys.add(r.key);
  }
  return [...keys];
}

// ---------------------------------------------------------------------------
// The owner's products as picks
// ---------------------------------------------------------------------------

interface ProductPickRow {
  pick: Extract<CatalogPick, { kind: "product" }>;
  label: string;
  searchText: string;
  bambuColorCode: string | null;
}

/** Ids of the owner's brands whose name matches `name` case-insensitively or by loose key ("eSUN" == "eSUN 3D"). */
function brandIdsByName(db: DbLike, name: string): number[] {
  const key = brandKey(name);
  const mk = brandMatchKey(name);
  return db
    .select({ id: brands.id, name: brands.name })
    .from(brands)
    .all()
    .filter((b) => brandKey(b.name) === key || (mk !== "" && brandMatchKey(b.name) === mk))
    .map((b) => b.id);
}

function productPickRows(db: DbLike, where: SQL | undefined): ProductPickRow[] {
  const rows = db
    .select({ product: products, brandName: brands.name })
    .from(products)
    .innerJoin(brands, eq(products.brandId, brands.id))
    .where(and(isNull(products.archivedAt), where))
    .all();
  return rows.map(({ product: p, brandName }) => {
    const hex = p.storeHex ?? p.colorHexes?.[0] ?? null;
    const middle = p.line && p.line.trim() ? p.line.trim() : p.material;
    return {
      pick: {
        kind: "product",
        productId: p.id,
        brandName,
        line: p.line,
        material: p.material,
        colorName: p.colorName,
        hex,
        hexes: (p.colorHexes ?? []).length > 1 ? [...p.colorHexes] : [],
        makerCode: p.bambuColorCode,
        format: p.format,
        netWeightG: p.netWeightG,
      },
      label: `${brandName} ${middle} ${p.colorName}`.replace(/\s+/g, " ").trim(),
      searchText: buildProductSearchText({ ...p, brandName, storeHex: hex }),
      bambuColorCode: p.bambuColorCode,
    };
  });
}

function byColorName(a: { colorName: string }, b: { colorName: string }): number {
  return a.colorName.localeCompare(b.colorName, undefined, { sensitivity: "base", numeric: true });
}

/** True when one of the row's linked, non-archived products is among `shownProductIds`. */
function shownAsProduct(row: CatalogItemRow, index: ProductLinkIndex, shownProductIds: Set<number>): boolean {
  return index.linked(row).some((p) => !p.archived && shownProductIds.has(p.id));
}

// ---------------------------------------------------------------------------
// Cascade: brands -> lines -> colors
// ---------------------------------------------------------------------------

/** Brand step. The owner's brands first (most products first), then catalog-only brands A-Z. */
export function listCatalogBrands(db: DbLike, opts: { q?: string; limit?: number } = {}): CatalogBrandOption[] {
  const limit = opts.limit ?? 1000;
  const robin = db.select({ id: brands.id, name: brands.name }).from(brands).where(isNull(brands.archivedAt)).all();
  const productCounts = new Map(
    db
      .select({ brandId: products.brandId, n: count() })
      .from(products)
      .where(isNull(products.archivedAt))
      .groupBy(products.brandId)
      .all()
      .map((r) => [r.brandId, r.n]),
  );
  const catalogRows = db
    .select({ key: catalogItems.brandKey, name: catalogItems.brandName, source: catalogItems.source, n: count() })
    .from(catalogItems)
    .where(isNull(catalogItems.staleAt))
    .groupBy(catalogItems.brandKey, catalogItems.brandName, catalogItems.source)
    .all();

  // Grouped by loose brand key, so "eSUN 3D" lands on the owner's "eSUN" and spellings merge.
  const catalog = new Map<string, { name: string; rank: number; best: number; total: number }>();
  for (const r of catalogRows) {
    const rank = sourceRank(r.source);
    const mk = brandMatchKey(r.name) || r.key;
    const cur = catalog.get(mk);
    if (!cur) catalog.set(mk, { name: r.name, rank, best: r.n, total: r.n });
    else {
      cur.total += r.n;
      if (rank < cur.rank || (rank === cur.rank && r.n > cur.best)) Object.assign(cur, { name: r.name, rank, best: r.n });
    }
  }

  const out: CatalogBrandOption[] = [];
  const seen = new Set<string>();
  const mine = robin
    .map((b) => ({ ...b, key: brandMatchKey(b.name) || brandKey(b.name), productCount: productCounts.get(b.id) ?? 0 }))
    .sort((a, b) => b.productCount - a.productCount || a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  for (const b of mine) {
    if (seen.has(b.key)) continue;
    seen.add(b.key);
    out.push({ name: b.name, brandId: b.id, catalogCount: catalog.get(b.key)?.total ?? 0, productCount: b.productCount });
  }
  const others = [...catalog.entries()]
    .filter(([key]) => !seen.has(key))
    .sort((a, b) => a[1].name.localeCompare(b[1].name, undefined, { sensitivity: "base" }));
  for (const [, c] of others) out.push({ name: c.name, brandId: null, catalogCount: c.total, productCount: 0 });

  const q = opts.q ? foldText(opts.q).replace(/\s+/g, "") : "";
  const filtered = q ? out.filter((b) => foldText(b.name).replace(/\s+/g, "").includes(q)) : out;
  return filtered.slice(0, limit);
}

/** Line/material step for one brand. Lines the owner already has come first, then A-Z. */
export function listCatalogLines(db: DbLike, brandName: string): CatalogLineOption[] {
  const key = brandKey(brandName);
  if (!key) return [];
  const keys = catalogBrandKeys(db, brandName);
  const catalogRows = db
    .select({ line: catalogItems.line, material: catalogItems.material, n: count() })
    .from(catalogItems)
    .where(and(inArray(catalogItems.brandKey, keys), isNull(catalogItems.staleAt)))
    .groupBy(catalogItems.line, catalogItems.material)
    .all();
  const ids = brandIdsByName(db, brandName);
  const productRows = ids.length
    ? db
        .select({ line: products.line, material: products.material, n: count() })
        .from(products)
        .where(and(inArray(products.brandId, ids), isNull(products.archivedAt)))
        .groupBy(products.line, products.material)
        .all()
    : [];

  const merged = new Map<string, CatalogLineOption>();
  const keyOf = (line: string | null, material: string) => `${looseKey(line)}\u0000${looseKey(material)}`;
  for (const r of catalogRows) {
    const k = keyOf(r.line, r.material);
    const cur = merged.get(k);
    if (cur) cur.catalogCount += r.n;
    else merged.set(k, { line: r.line, material: r.material, catalogCount: r.n, productCount: 0 });
  }
  for (const r of productRows) {
    const line = r.line && r.line.trim() ? r.line.trim() : null;
    const k = keyOf(line, r.material);
    const cur = merged.get(k);
    if (cur) cur.productCount += r.n;
    else merged.set(k, { line, material: r.material, catalogCount: 0, productCount: r.n });
  }
  return [...merged.values()].sort(
    (a, b) =>
      Number(b.productCount > 0) - Number(a.productCount > 0) ||
      (a.line ?? a.material).localeCompare(b.line ?? b.material, undefined, { sensitivity: "base", numeric: true }) ||
      a.material.localeCompare(b.material, undefined, { sensitivity: "base" }),
  );
}

/**
 * Color step: the owner's products of this brand + line + material first, then the catalog colors
 * (A-Z). A catalog color already shown as one of their products is left out.
 */
export function listCatalogColors(
  db: DbLike,
  brandName: string,
  line: string | null,
  material: string,
  opts: { excludeProductId?: number | null } = {},
): CatalogPick[] {
  const key = brandKey(brandName);
  const mat = material.trim();
  if (!key || !mat) return [];
  const lineText = line && line.trim() ? line.trim() : null;
  const exclude = opts.excludeProductId ?? null;

  const ids = brandIdsByName(db, brandName);
  const productRows = ids.length
    ? productPickRows(
        db,
        and(
          inArray(products.brandId, ids),
          sql`${products.material} = ${mat} collate nocase`,
          lineText === null
            ? sql`(${products.line} is null or trim(${products.line}) = '')`
            : sql`trim(${products.line}) = ${lineText} collate nocase`,
        ),
      )
    : [];
  const productPicks = productRows
    .map((r) => r.pick)
    .filter((p) => p.productId !== exclude)
    .sort(byColorName);
  const shown = new Set(productPicks.map((p) => p.productId));

  const rows = db
    .select()
    .from(catalogItems)
    .where(
      and(
        inArray(catalogItems.brandKey, catalogBrandKeys(db, brandName)),
        isNull(catalogItems.staleAt),
        sql`${catalogItems.material} = ${mat} collate nocase`,
        lineText === null ? isNull(catalogItems.line) : sql`${catalogItems.line} = ${lineText} collate nocase`,
      ),
    )
    .all();
  const index = buildProductLinkIndex(db);
  const catalogPicks = rows
    .filter((r) => !shownAsProduct(r, index, shown))
    .sort(
      (a, b) =>
        diameterRank(a) - diameterRank(b) || byColorName(a, b) || sourceRank(a.source) - sourceRank(b.source) || a.id - b.id,
    )
    .map(catalogPick);
  return [...productPicks, ...catalogPicks];
}

// ---------------------------------------------------------------------------
// Typeahead
// ---------------------------------------------------------------------------

/** Rows fetched from SQL before ranking in JS (the best matches are ordered first in SQL). */
const SEARCH_CANDIDATES = 400;

function wordStartScore(hay: string, token: string): number {
  const at = hay.indexOf(token);
  if (at === -1) return -1;
  if (at === 0 || hay[at - 1] === " " || hay.includes(` ${token}`)) return 10;
  return 1;
}

/**
 * Typeahead across the owner's products and the catalog: "pla basic jade", "10100", "polyterra",
 * "#1F79E5". Every token must appear (accent-folded, case-insensitive). The owner's products come
 * first; then catalog colors, an exact 5-digit maker code or exact hex first. Catalog rows already
 * shown as one of their products are left out. Stale rows are hidden.
 */
export function searchCatalog(
  db: DbLike,
  q: string,
  opts: { brandName?: string; limit?: number; excludeProductId?: number | null } = {},
): CatalogPick[] {
  const limit = Math.max(1, Math.min(opts.limit ?? 30, 200));
  const tokens = searchTokens(q).slice(0, 8);
  if (!tokens.length) return [];
  const brandFilter = opts.brandName && opts.brandName.trim() ? opts.brandName : null;

  // The owner's products (a few hundred at most): ranked by the product typeahead's own rules.
  const brandIds = brandFilter ? brandIdsByName(db, brandFilter) : null;
  const productRows =
    brandIds && !brandIds.length ? [] : productPickRows(db, brandIds ? inArray(products.brandId, brandIds) : undefined);
  const exclude = opts.excludeProductId ?? null;
  const productMatches = matchProducts(
    exclude === null ? productRows : productRows.filter((r) => r.pick.productId !== exclude),
    tokens.join(" "),
    limit,
  ).map((r) => r.pick);
  const shown = new Set(productMatches.map((p) => p.productId));

  // Catalog: every token is a substring of search_text.
  const codeTokens = tokens.filter((t) => /^\d{5}$/.test(t));
  const hexTokens = tokens.filter((t) => /^[0-9a-f]{6}$/.test(t)).map((t) => `#${t.toUpperCase()}`);
  const exact: SQL[] = [];
  if (codeTokens.length) exact.push(inArray(catalogItems.makerCode, codeTokens));
  if (hexTokens.length) exact.push(inArray(sql`substr(${catalogItems.hex}, 1, 7)`, hexTokens));
  const exactFirst = exact.length
    ? sql`case when ${sql.join(exact, sql` or `)} then 0 else 1 end`
    : sql`1`;
  const rows = db
    .select()
    .from(catalogItems)
    .where(
      and(
        isNull(catalogItems.staleAt),
        brandFilter ? inArray(catalogItems.brandKey, catalogBrandKeys(db, brandFilter)) : undefined,
        ...tokens.map((t) => sql`instr(${catalogItems.searchText}, ${t}) > 0`),
      ),
    )
    .orderBy(exactFirst, sql`length(${catalogItems.searchText})`, asc(catalogItems.id))
    .limit(SEARCH_CANDIDATES)
    .all();

  const index = rows.length ? buildProductLinkIndex(db) : null;
  const scored = rows
    .filter((r) => !index || !shownAsProduct(r, index, shown))
    .map((r) => {
      let score = 0;
      for (const t of tokens) score += Math.max(0, wordStartScore(r.searchText, t));
      if (r.makerCode && codeTokens.includes(r.makerCode)) score += 1000;
      if (r.hex && hexTokens.includes(r.hex.slice(0, 7))) score += 1000;
      // Brand left out of the length tiebreak: a short brand name ("NOVTAU PLA Basic Jade White")
      // must not outrank the same line and color from a more trusted source (Bambu Lab's own).
      const label = `${r.line ?? r.material} ${r.colorName}`;
      return { r, score, len: label.length };
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        diameterRank(a.r) - diameterRank(b.r) ||
        a.len - b.len ||
        sourceRank(a.r.source) - sourceRank(b.r.source) ||
        a.r.id - b.r.id,
    );

  const out: CatalogPick[] = [...productMatches];
  for (const s of scored) {
    if (out.length >= limit) break;
    out.push(catalogPick(s.r));
  }
  return out.slice(0, limit);
}

// ---------------------------------------------------------------------------
// Single rows and barcodes
// ---------------------------------------------------------------------------

/** A catalog row by id (stale rows included), or null. */
export function getCatalogItem(db: DbLike, id: number): CatalogItem | null {
  if (!Number.isSafeInteger(id) || id < 1) return null;
  const row = db.select().from(catalogItems).where(eq(catalogItems.id, id)).get();
  return row ? toCatalogItem(row, buildProductLinkIndex(db)) : null;
}

/** The canonical stored form of a retail code, or null when it isn't a valid GTIN. */
function canonicalCode(code: string): string | null {
  const digits = code.replace(/[\s-]/g, "");
  if (!/^\d{8,14}$/.test(digits)) return null;
  try {
    const n = normalizeRetailCode(digits);
    return n.kind === "gtin" ? n.code : null;
  } catch {
    return null;
  }
}

/**
 * Catalog colors for a scanned retail code (canonical stored code, as normalizeRetailCode().code
 * gives it). Several matches are normal (rebadged products share a GTIN): the UI lets the owner pick.
 * Ordered by source trust, then id. Stale rows are left out.
 */
export function findCatalogByGtin(db: DbLike, code: string): CatalogGtinMatch[] {
  const gtin = canonicalCode(code);
  if (!gtin) return [];
  const rows = db
    .select({ item: catalogItems, g: catalogGtins })
    .from(catalogGtins)
    .innerJoin(catalogItems, eq(catalogGtins.catalogItemId, catalogItems.id))
    .where(and(eq(catalogGtins.gtin, gtin), isNull(catalogItems.staleAt)))
    .all();
  if (!rows.length) return [];
  const index = buildProductLinkIndex(db);
  // The owner found this code on both a spool box and a refill box: it asks every time, like a conflict.
  const both = bothPackagingGtins(db).has(gtin);
  return rows
    .sort((a, b) => sourceRank(a.item.source) - sourceRank(b.item.source) || a.item.id - b.item.id)
    .map(({ item, g }) => ({
      item: toCatalogItem(item, index),
      gtin: g.gtin,
      format: (g.format ?? null) as CatalogFormat | null,
      formatConflict: g.format === null && (g.formatConflict === true || both),
      ...(both && g.format === null && g.formatConflict !== true ? { markedBoth: true } : {}),
      netWeightG: g.netWeightG,
      gtinSource: g.source as CatalogSource,
    }));
}

/** Digit strings a brand prefix may be written against: the GTIN-13 and, for UPC-A, its 12 digits. */
function prefixTargets(code: string): string[] {
  const digits = code.replace(/[\s-]/g, "");
  if (!/^\d{8,14}$/.test(digits)) return [];
  let n;
  try {
    n = normalizeRetailCode(digits);
  } catch {
    return [];
  }
  if (n.kind !== "gtin") return [];
  if (n.gtin13) return n.gtin13[0] === "0" ? [n.gtin13, n.gtin13.slice(1)] : [n.gtin13];
  return [n.code];
}

/**
 * Brand name for a code nobody knows yet: the owner's own brand prefixes first (longest prefix wins,
 * same rule as the scan resolver), then Bambu Lab's GTIN blocks (BAMBU_GTIN_PREFIXES, returned as
 * The owner's own spelling of the Bambu Lab brand when the owner has one). Null when nothing matches.
 */
export function guessBrandFromPrefix(db: DbLike, code: string): string | null {
  const targets = prefixTargets(code);
  if (!targets.length) return null;
  const rows = db
    .select({ name: brands.name, prefixes: brands.barcodePrefixes })
    .from(brands)
    .where(isNull(brands.archivedAt))
    .all();
  let best: { name: string; len: number } | null = null;
  for (const b of rows) {
    for (const prefix of b.prefixes ?? []) {
      if (typeof prefix !== "string" || !/^\d+$/.test(prefix)) continue;
      if (!targets.some((t) => t.startsWith(prefix))) continue;
      if (!best || prefix.length > best.len || (prefix.length === best.len && b.name.localeCompare(best.name) < 0)) {
        best = { name: b.name, len: prefix.length };
      }
    }
  }
  if (best) return best.name;
  if (targets.some((t) => BAMBU_GTIN_PREFIXES.some((p) => t.startsWith(p)))) {
    return rows.find((b) => brandKey(b.name) === BAMBU_BRAND_KEY)?.name ?? BAMBU_BRAND_NAME;
  }
  return null;
}
