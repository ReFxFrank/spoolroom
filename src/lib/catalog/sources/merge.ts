import "server-only";
import type { CatalogFilledField, CatalogRecord, CatalogSource } from "@/lib/catalog/types";
import { BAMBU_BRAND_KEY, brandMatchKey, compactKey, dedupeSizes, foldText, materialFamily, WarningLog } from "./normalize";

// Merges the parsed sources into one catalog. Trust order: BambuStudio > OFD > SpoolmanDB.
//
// - Bambu Lab: BambuStudio records are the base (name, hex, code, filament id). OFD Bambu variants
//   join on the 5-digit code and add their sizes (GTINs, tagged source "ofd"), temps, density,
//   empty spool weight and diameter where Bambu's table has none. OFD Bambu variants that don't
//   join stay as OFD records.
// - Third-party: OFD records as they are. SpoolmanDB adds only colors OFD lacks (brand matched
//   loosely, OFD's brand spelling wins), and fills null density / empty spool weight on OFD and
//   Bambu records. SpoolmanDB never overrides a name or a hex, and adds no Bambu Lab colors
//   (BambuStudio's table is the list of Bambu colors).

function clone(r: CatalogRecord): CatalogRecord {
  return {
    ...r,
    hexes: [...r.hexes],
    sizes: r.sizes.map((s) => ({ ...s })),
    ...(r.formerRefs ? { formerRefs: [...r.formerRefs] } : {}),
    ...(r.fieldSources ? { fieldSources: { ...r.fieldSources } } : {}),
  };
}

function noteFilled(r: CatalogRecord, field: CatalogFilledField, from: CatalogSource): void {
  if (from === r.source) return;
  r.fieldSources = { ...r.fieldSources, [field]: from };
}

/** Copies the fields `from` knows into `into` where `into` has none. Names and hexes are never touched. */
function fillGaps(into: CatalogRecord, from: CatalogRecord, fields: { temps?: boolean; diameter?: boolean; defaultNet?: boolean }): void {
  if (into.density === null && from.density !== null) {
    into.density = from.density;
    noteFilled(into, "density", from.source);
  }
  if (into.emptySpoolWeightG === null && from.emptySpoolWeightG !== null) {
    into.emptySpoolWeightG = from.emptySpoolWeightG;
    noteFilled(into, "emptySpoolWeightG", from.source);
  }
  if (fields.temps) {
    const none = into.nozzleTempMinC === null && into.nozzleTempMaxC === null && into.bedTempMinC === null && into.bedTempMaxC === null;
    const some = from.nozzleTempMinC !== null || from.nozzleTempMaxC !== null || from.bedTempMinC !== null || from.bedTempMaxC !== null;
    if (none && some) {
      into.nozzleTempMinC = from.nozzleTempMinC;
      into.nozzleTempMaxC = from.nozzleTempMaxC;
      into.bedTempMinC = from.bedTempMinC;
      into.bedTempMaxC = from.bedTempMaxC;
      noteFilled(into, "temps", from.source);
    }
  }
  if (fields.diameter && into.diameterMm === null && from.diameterMm !== null) {
    into.diameterMm = from.diameterMm;
    noteFilled(into, "diameterMm", from.source);
  }
  if (fields.defaultNet && into.defaultNetWeightG === null && from.defaultNetWeightG !== null) {
    into.defaultNetWeightG = from.defaultNetWeightG;
    noteFilled(into, "defaultNetWeightG", from.source);
  }
}

/** Line words that aren't the brand or the material: "Overture PLA Matte" -> "matte". */
function lineRemainder(r: CatalogRecord): string {
  if (!r.line) return "";
  const drop = new Set([...foldText(r.brandName).split(" "), foldText(r.material), foldText(materialFamily(r.material))]);
  return foldText(r.line)
    .split(" ")
    .filter((w) => w && !drop.has(w))
    .join(" ");
}

/**
 * Keys a color answers to for cross-source matching, strongest first:
 * tier 1 = line words + color ("matte charcoal", "charcoal matte"), tier 2 = color name alone.
 */
function colorKeys(r: CatalogRecord): { strong: string[]; weak: string } {
  const prefix = `${brandMatchKey(r.brandName)}|${materialFamily(r.material)}|`;
  const rest = lineRemainder(r);
  const color = foldText(r.colorName);
  const strong = rest ? [compactKey(`${rest} ${color}`), compactKey(`${color} ${rest}`)].map((k) => prefix + k) : [];
  return { strong, weak: prefix + compactKey(color) };
}

/** Material code for matching, keeping "+" ("PLA+" -> "plaplus", "PETG-CF" -> "petgcf"). */
function materialCodeKey(s: string): string {
  return s.toLowerCase().replace(/\+/g, "plus").replace(/[^a-z0-9]/g, "");
}

/**
 * True when a primary record carries the SpoolmanDB material code (its material or line names it):
 * SpoolmanDB "PLA+ Yellow" may only match a primary "PLA+" color, never plain "PLA Basic Yellow".
 */
function carriesCode(primary: CatalogRecord, code: string): boolean {
  if (materialCodeKey(primary.material) === code) return true;
  return primary.line !== null && materialCodeKey(primary.line).includes(code);
}

/** Same diameter for join purposes. Bambu filament is 1.75 mm unless its line says otherwise. */
function sameDiameter(a: number | null, b: number | null): boolean {
  return (a ?? 1.75) === (b ?? 1.75);
}

export function mergeCatalog(bySource: Partial<Record<CatalogSource, CatalogRecord[]>>): {
  records: CatalogRecord[];
  warnings: string[];
} {
  const log = new WarningLog("merge");
  const bambu = (bySource.bambustudio ?? []).map(clone);
  const ofd = (bySource.ofd ?? []).map(clone);
  const sdb = (bySource.spoolmandb ?? []).map(clone);

  // 1. Bambu base, indexed by 5-digit code.
  const bambuByCode = new Map<string, CatalogRecord>();
  for (const r of bambu) if (r.makerCode && /^\d{5}$/.test(r.makerCode)) bambuByCode.set(r.makerCode, r);

  // 2. OFD: join Bambu variants on the code, keep the rest.
  const kept: CatalogRecord[] = [];
  const joined = new Set<CatalogRecord>();
  for (const r of ofd) {
    const isBambu = brandMatchKey(r.brandName) === BAMBU_BRAND_KEY;
    if (!isBambu || bambuByCode.size === 0) {
      kept.push(r);
      continue;
    }
    const base = r.makerCode && /^\d{5}$/.test(r.makerCode) ? bambuByCode.get(r.makerCode) : undefined;
    if (!base) {
      log.add("OFD Bambu Lab colors with no matching BambuStudio code (kept as OFD rows)", `${r.line ?? r.material} ${r.colorName}${r.makerCode ? ` ${r.makerCode}` : ""}`);
      kept.push(r);
      continue;
    }
    if (!sameDiameter(base.diameterMm, r.diameterMm)) {
      log.add("OFD Bambu Lab sizes with another diameter than the BambuStudio line (kept as OFD rows)", `${base.makerCode} ${r.diameterMm} mm`);
      kept.push(r);
      continue;
    }
    for (const s of r.sizes) base.sizes.push({ ...s, source: s.source ?? "ofd" });
    fillGaps(base, r, { temps: true, diameter: true, defaultNet: true });
    if (base.bambuFilamentId === null && r.bambuFilamentId !== null) base.bambuFilamentId = r.bambuFilamentId;
    joined.add(base);
  }
  for (const base of joined) base.sizes = dedupeSizes(base.sizes);

  const primary = [...bambu, ...kept];

  // 3. SpoolmanDB: fill gaps on matching colors, add colors nobody else has.
  const strongIndex = new Map<string, CatalogRecord[]>();
  const weakIndex = new Map<string, CatalogRecord[]>();
  const brandDisplay = new Map<string, string>();
  const push = (m: Map<string, CatalogRecord[]>, k: string, r: CatalogRecord) => {
    const list = m.get(k);
    if (list) list.push(r);
    else m.set(k, [r]);
  };
  for (const r of primary) {
    const k = colorKeys(r);
    for (const s of k.strong) push(strongIndex, s, r);
    push(weakIndex, k.weak, r);
    const bk = brandMatchKey(r.brandName);
    // OFD's spelling wins over BambuStudio's only if Bambu is absent; Bambu rows come first.
    if (!brandDisplay.has(bk)) brandDisplay.set(bk, r.brandName);
  }
  let added = 0;
  for (const r of sdb) {
    const k = colorKeys(r);
    const key = k.weak;
    let matches = strongIndex.get(key) ?? weakIndex.get(key) ?? [];
    // A SpoolmanDB material code that differs from the family (its `line`: "PLA+", "PETG-CF",
    // "TPU-98A") is a different product: only a primary color carrying that code is the same one.
    if (r.line) {
      const code = materialCodeKey(r.line);
      matches = matches.filter((m) => carriesCode(m, code));
    }
    if (matches.length > 0) {
      // Gaps are filled only from an unambiguous match, so one product's density or empty spool
      // weight is never copied onto several different products.
      if (matches.length === 1) fillGaps(matches[0], r, {});
      continue;
    }
    const bk = brandMatchKey(r.brandName);
    if (bk === BAMBU_BRAND_KEY && bambu.length > 0) {
      log.add("SpoolmanDB Bambu Lab colors not in BambuStudio's table (not added)", `${r.material} ${r.colorName}`);
      continue;
    }
    const display = brandDisplay.get(bk);
    if (display && display !== r.brandName) r.brandName = display;
    primary.push(r);
    added++;
  }
  if (sdb.length > 0 && added === 0) log.add("SpoolmanDB added no new colors");

  // 4. Unique (source, sourceRef); every record has a source.
  const out: CatalogRecord[] = [];
  const refs = new Set<string>();
  for (const r of primary) {
    if (!r.source || !r.sourceRef) {
      log.add("dropped records without a source or source ref");
      continue;
    }
    const id = `${r.source}\u0000${r.sourceRef}`;
    if (refs.has(id)) {
      log.add("dropped duplicate source refs", `${r.source} ${r.sourceRef}`);
      continue;
    }
    refs.add(id);
    out.push(r);
  }
  return { records: out, warnings: log.toArray() };
}
