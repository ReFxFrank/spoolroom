/**
 * Matches a read label to the owner's products and the catalog. Server-only, synchronous, db first.
 *
 * Evidence, strongest first:
 *   1. the maker color code exactly (Bambu 5-digit code, or any maker code a catalog row carries),
 *   2. the barcode digits: a barcode the owner saved, or a catalog GTIN (findCatalogByGtin),
 *   3. brand + line + color name tokens (searchCatalog, which merges in the owner's products).
 * Every candidate is then scored against all fields (brand, line, material, color, diameter,
 * packaging), so a contradicting brand or material pushes a hit down. The owner's own products win
 * ties. Nothing is created or saved here: catalog colors stay catalog picks until the owner confirms.
 */
import "server-only";
import { isNull } from "drizzle-orm";
import { brands } from "@/db/schema/inventory";
import type { Product } from "@/db/schema/inventory";
import type { DbLike } from "@/lib/inventory/db";
import { findCatalogByGtin, searchCatalog } from "@/lib/catalog/query";
import { looseKey, swatchableHex } from "@/lib/catalog/normalize";
import { brandMatchKey, materialFamily } from "@/lib/catalog/sources/normalize";
import type { CatalogItem, CatalogPick } from "@/lib/catalog/types";
import { normalizeRetailCode } from "@/lib/scan/gtin";
import { findBarcodeRows, productWithBrand } from "@/lib/scan/lookup";
import { LABEL_PHOTO_MAX_CANDIDATES, type LabelCandidate, type LabelFields } from "./types";

type Evidence = "code" | "barcode" | "learned_barcode" | "text";

interface Pool {
  pick: CatalogPick;
  evidence: Set<Evidence>;
}

function pickKey(p: CatalogPick): string {
  return p.kind === "product" ? `p:${p.productId}` : `c:${p.catalogItemId}`;
}

function productPick(p: Product, brandName: string): Extract<CatalogPick, { kind: "product" }> {
  return {
    kind: "product",
    productId: p.id,
    brandName,
    line: p.line,
    material: p.material,
    colorName: p.colorName,
    hex: p.storeHex ?? p.colorHexes?.[0] ?? null,
    hexes: (p.colorHexes ?? []).length > 1 ? [...p.colorHexes] : [],
    makerCode: p.bambuColorCode,
    format: p.format,
    netWeightG: p.netWeightG,
  };
}

function catalogItemPick(item: CatalogItem): Extract<CatalogPick, { kind: "catalog" }> {
  const hexes = item.hexes.map((h) => swatchableHex(h)).filter((h): h is string => h !== null);
  return {
    kind: "catalog",
    catalogItemId: item.id,
    source: item.source,
    brandName: item.brandName,
    line: item.line,
    material: item.material,
    colorName: item.colorName,
    hex: swatchableHex(item.hex),
    hexes: hexes.length > 1 ? hexes : [],
    makerCode: item.makerCode,
    defaultNetWeightG: item.defaultNetWeightG,
    diameterMm: item.diameterMm,
  };
}

/** The owner's non-archived product as a pick, or null. */
function activeProductPick(db: DbLike, productId: number): CatalogPick | null {
  const row = productWithBrand(db, productId);
  if (!row || row.product.archivedAt !== null) return null;
  return productPick(row.product, row.brand.name);
}

function words(s: string | null | undefined): string[] {
  return looseKey(s).split(" ").filter(Boolean);
}

function containsAll(hay: string | null | undefined, needles: string[]): boolean {
  if (!needles.length) return false;
  const h = ` ${looseKey(hay)} `;
  return needles.every((w) => h.includes(` ${w} `));
}

/** A brand name the owner or the catalog knows that matches the label's brand (for the search filter). */
function knownBrandName(db: DbLike, brand: string | null): string | null {
  if (!brand) return null;
  const mk = brandMatchKey(brand);
  if (!mk) return null;
  const own = db.select({ name: brands.name }).from(brands).where(isNull(brands.archivedAt)).all();
  return own.find((b) => brandMatchKey(b.name) === mk)?.name ?? brand;
}

function joinParts(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? "";
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

function capitalize(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

interface Scored {
  pick: CatalogPick;
  score: number;
  reason: string;
}

function score(entry: Pool, f: LabelFields): Scored {
  const p = entry.pick;
  let s = 0;
  const lead: string[] = [];
  const agree: string[] = [];

  const code = f.makerCode.value;
  if (code && p.makerCode && looseKey(p.makerCode) === looseKey(code)) {
    s += 100;
    lead.push(`Color code ${p.makerCode} matches`);
  }
  if (entry.evidence.has("learned_barcode")) {
    s += 95;
    lead.push("Barcode is one you saved");
  } else if (entry.evidence.has("barcode")) {
    s += 90;
    lead.push("Barcode matches the catalog");
  }

  if (f.brand.value) {
    if (brandMatchKey(p.brandName) === brandMatchKey(f.brand.value)) {
      s += 20;
      agree.push("brand");
    } else s -= 40;
  }

  let lineMatched = false;
  if (f.line.value) {
    if (looseKey(p.line) === looseKey(f.line.value)) {
      s += 20;
      lineMatched = true;
    } else if (containsAll(p.line ?? p.material, words(f.line.value))) {
      s += 10;
      lineMatched = true;
    }
    if (lineMatched) agree.push("line");
  }

  if (f.material.value) {
    if (materialFamily(p.material) === materialFamily(f.material.value)) {
      s += 8;
      if (!lineMatched) agree.push("material");
    } else s -= 25;
  }

  if (f.colorName.value) {
    const want = words(f.colorName.value);
    if (looseKey(p.colorName) === looseKey(f.colorName.value)) {
      s += 40;
      agree.push("color");
    } else if (containsAll(p.colorName, want)) {
      s += 20;
      agree.push("color");
    } else if (!want.some((w) => words(p.colorName).includes(w))) s -= 30;
  }

  if (f.diameterMm.value !== null && p.kind === "catalog" && typeof p.diameterMm === "number") {
    if (Math.abs(p.diameterMm - f.diameterMm.value) > 0.2) s -= 15;
  }
  if (p.kind === "product") {
    s += 6;
    if (f.format.value && p.format === f.format.value) s += 3;
    if (f.netWeightG.value !== null && Math.abs(p.netWeightG - f.netWeightG.value) < 1) s += 2;
  }

  let reason: string;
  if (lead.length) reason = lead.join("; ");
  else if (agree.length) reason = `${capitalize(joinParts(agree))} ${agree.length > 1 ? "match" : "matches"}`;
  else reason = "Similar name";
  if (p.kind === "product") reason = `Your product. ${reason}`;
  return { pick: p, score: s, reason };
}

/** Ranked candidates for a read label (best first, at most LABEL_PHOTO_MAX_CANDIDATES). */
export function matchLabelCandidates(db: DbLike, f: LabelFields, limit = LABEL_PHOTO_MAX_CANDIDATES): LabelCandidate[] {
  return rankLabelCandidates(db, f, limit).map((s) => s.candidate);
}

/** A ranked candidate with its score (order imports turn the score into a match level). */
export interface RankedCandidate {
  candidate: LabelCandidate;
  score: number;
}

/** matchLabelCandidates with the scores (best first). */
export function rankLabelCandidates(db: DbLike, f: LabelFields, limit = LABEL_PHOTO_MAX_CANDIDATES): RankedCandidate[] {
  const pool = new Map<string, Pool>();
  const add = (pick: CatalogPick | null, ev: Evidence) => {
    if (!pick) return;
    const key = pickKey(pick);
    const existing = pool.get(key);
    if (existing) existing.evidence.add(ev);
    else pool.set(key, { pick, evidence: new Set([ev]) });
  };

  // 1. Maker code, exact.
  const code = f.makerCode.value;
  if (code && /^[A-Za-z0-9-]{3,20}$/.test(code)) {
    for (const pick of searchCatalog(db, code, { limit: 50 })) {
      if (pick.makerCode && looseKey(pick.makerCode) === looseKey(code)) add(pick, "code");
    }
  }

  // 2. Barcode digits: the owner's saved barcodes, then catalog GTINs.
  const digits = f.barcode.value;
  if (digits) {
    try {
      const n = normalizeRetailCode(digits);
      for (const row of findBarcodeRows(db, n)) add(activeProductPick(db, row.productId), "learned_barcode");
    } catch {
      // not a retail code: nothing to look up
    }
    for (const m of findCatalogByGtin(db, digits)) {
      const products = m.item.productIds.map((id) => activeProductPick(db, id)).filter((p): p is CatalogPick => p !== null);
      if (products.length) for (const p of products) add(p, "barcode");
      else add(catalogItemPick(m.item), "barcode");
    }
  }

  // 3. Brand + line + color tokens.
  const brand = knownBrandName(db, f.brand.value);
  const color = looseKey(f.colorName.value);
  const lineOrMaterial = looseKey(f.line.value) || looseKey(f.material.value);
  const queries: { q: string; brandName?: string }[] = [];
  if (color) {
    if (brand) {
      if (lineOrMaterial) queries.push({ q: `${lineOrMaterial} ${color}`, brandName: brand });
      queries.push({ q: color, brandName: brand });
      queries.push({ q: `${looseKey(brand)} ${color}` });
    } else {
      if (lineOrMaterial) queries.push({ q: `${lineOrMaterial} ${color}` });
      queries.push({ q: color });
    }
  } else if (brand && lineOrMaterial) {
    queries.push({ q: lineOrMaterial, brandName: brand });
  }
  for (const { q, brandName } of queries) {
    if (pool.size >= 60) break;
    for (const pick of searchCatalog(db, q, { brandName, limit: 30 })) add(pick, "text");
  }

  return [...pool.values()]
    .map((entry) => score(entry, f))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || Number(b.pick.kind === "product") - Number(a.pick.kind === "product"))
    .slice(0, Math.max(0, limit))
    .map((s) => ({ candidate: { ...s.pick, matchReason: s.reason }, score: s.score }));
}
