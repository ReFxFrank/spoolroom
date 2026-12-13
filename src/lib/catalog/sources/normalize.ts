import "server-only";
import { normalizeRetailCode } from "@/lib/scan/gtin";
import type { CatalogSizeRecord } from "@/lib/catalog/types";

// Shared helpers for the source parsers and the merge. Pure (no I/O), synchronous.

/**
 * Normalizes a color hex from any source to "#RRGGBB", or "#RRGGBBAA" when the alpha is not FF.
 * Accepts "#rrggbb", "rrggbb", "#RRGGBBAA". Anything else (3-digit, names, junk) -> null, so a
 * hex we can't read is left blank, never guessed.
 */
export function normalizeHex(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const m = /^#?([0-9a-fA-F]{6})([0-9a-fA-F]{2})?$/.exec(raw.trim());
  if (!m) return null;
  const rgb = m[1].toUpperCase();
  const alpha = m[2]?.toUpperCase();
  return alpha && alpha !== "FF" ? `#${rgb}${alpha}` : `#${rgb}`;
}

/** Folds case, accents and symbols ("PolyLite™ Black" -> "polylite black"). Words split by single spaces. */
export function foldText(s: string): string {
  return s
    .replace(/[™®©]/g, " ")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Alphanumerics only, for loose equality ("Add-North" == "add:north", "Printed Solid" == "PrintedSolid"). */
export function compactKey(s: string): string {
  return foldText(s).replace(/ /g, "");
}

/**
 * Brand spellings that differ between sources beyond case/punctuation. Keys and values are
 * compactKey() forms; the value is the canonical key (OFD's spelling wins for display).
 */
const BRAND_ALIASES: Record<string, string> = {
  esun: "esun3d",
  rosa3d: "rosa3dfilaments",
  bambu: "bambulab",
  bambulabs: "bambulab",
};

/** Brand identity used to match brands across sources. */
export function brandMatchKey(name: string): string {
  const k = compactKey(name);
  return BRAND_ALIASES[k] ?? k;
}

export const BAMBU_BRAND_NAME = "Bambu Lab";
export const BAMBU_BRAND_KEY = brandMatchKey(BAMBU_BRAND_NAME);

/**
 * Material family of a material or line code: "PLA+" -> "PLA", "PETG-CF" -> "PETG",
 * "TPU-95A" -> "TPU", "PA12-CF" -> "PA12". Used for cross-source matching only.
 */
export function materialFamily(code: string): string {
  const m = /^[A-Za-z]+[0-9]*/.exec(code.trim());
  return (m ? m[0] : code.trim()).toUpperCase();
}

/** Canonical stored GTIN (normalizeRetailCode().code), or null when the value isn't a valid GTIN. */
export function canonicalGtin(raw: unknown): { code: string } | { invalid: string } | null {
  let s: string;
  if (typeof raw === "string") s = raw.trim();
  else if (typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0) s = String(raw);
  else return null;
  if (!s) return null;
  try {
    const n = normalizeRetailCode(s);
    if (n.kind === "gtin") return { code: n.code };
    return { invalid: s };
  } catch {
    return { invalid: s };
  }
}

/** A positive finite number below `max`, else null. */
export function positive(v: unknown, max = Number.POSITIVE_INFINITY): number | null {
  return typeof v === "number" && Number.isFinite(v) && v > 0 && v < max ? v : null;
}

/** A temperature in °C (0-600), else null. Zero is a real bed temperature ("no heated bed"). */
export function temperature(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 600 ? Math.round(v) : null;
}

/** Trimmed non-empty string, else null. */
export function text(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim().replace(/\s+/g, " ");
  return t ? t : null;
}

/**
 * Merges sizes so every GTIN appears once per record. Any disagreement on the packaging of one
 * GTIN makes its format null (unknown). When the same GTIN is listed as a spool AND as a refill of
 * one color (a genuine conflict: the code may be on either box) it is also flagged
 * `formatConflict`, which survives later merges (the Bambu join dedupes again). A marked size vs an
 * unmarked one is only unknown, not a conflict. GTIN-less sizes are kept once per (format, net
 * weight, empty weight) and dropped when a GTIN size already says the same.
 */
export function dedupeSizes(sizes: CatalogSizeRecord[]): CatalogSizeRecord[] {
  const byGtin = new Map<string, CatalogSizeRecord>();
  const disagree = new Set<string>();
  const named = new Map<string, Set<string>>();
  const loose: CatalogSizeRecord[] = [];
  for (const s of sizes) {
    if (!s.gtin) {
      if (s.format !== null || s.netWeightG !== null || s.emptySpoolWeightG !== null) loose.push(s);
      continue;
    }
    const formats = named.get(s.gtin) ?? new Set<string>();
    if (s.format) formats.add(s.format);
    if (s.formatConflict) formats.add("conflict");
    named.set(s.gtin, formats);
    const prev = byGtin.get(s.gtin);
    if (!prev) {
      byGtin.set(s.gtin, { ...s });
      continue;
    }
    // Any disagreement (spool vs refill, or a marked size vs an unmarked one) means the source
    // can't say which box this code is on: unknown, for good.
    if (disagree.has(s.gtin) || prev.format !== s.format) {
      disagree.add(s.gtin);
      prev.format = null;
    }
    prev.netWeightG ??= s.netWeightG;
    prev.emptySpoolWeightG ??= s.emptySpoolWeightG;
  }
  for (const [gtin, size] of byGtin) {
    const formats = named.get(gtin)!;
    if (formats.has("conflict") || (formats.has("spool") && formats.has("refill"))) {
      size.format = null;
      size.formatConflict = true;
    } else {
      delete size.formatConflict;
    }
  }
  const out = [...byGtin.values()];
  const seen = new Set(out.map((s) => `${s.format}|${s.netWeightG}`));
  for (const s of loose) {
    const key = `${s.format}|${s.netWeightG}`;
    const exact = `${key}|${s.emptySpoolWeightG}`;
    if (seen.has(key) || seen.has(exact)) continue;
    seen.add(key);
    seen.add(exact);
    out.push({ ...s });
  }
  return out;
}

/** Net grams to assume when no size is picked: 1000 when sold that way, else the most common weight. */
export function pickDefaultNetWeight(sizes: CatalogSizeRecord[]): number | null {
  const weights = sizes.map((s) => s.netWeightG).filter((w): w is number => w !== null);
  if (weights.length === 0) return null;
  if (weights.includes(1000)) return 1000;
  const counts = new Map<number, number>();
  for (const w of weights) counts.set(w, (counts.get(w) ?? 0) + 1);
  let best: number | null = null;
  let bestCount = 0;
  for (const [w, c] of counts) {
    if (c > bestCount || (c === bestCount && best !== null && w > best)) [best, bestCount] = [w, c];
  }
  return best;
}

/** Empty spool grams for the color: the 1 kg spool's when listed, else one value all spool sizes agree on. */
export function pickEmptySpoolWeight(sizes: CatalogSizeRecord[]): number | null {
  const spools = sizes.filter((s) => s.format !== "refill" && s.emptySpoolWeightG !== null);
  const kg = spools.find((s) => s.netWeightG === 1000);
  if (kg) return kg.emptySpoolWeightG;
  const distinct = new Set(spools.map((s) => s.emptySpoolWeightG));
  return distinct.size === 1 ? spools[0].emptySpoolWeightG : null;
}


/**
 * Collects warnings without flooding: each kind keeps a count and the first few examples, then
 * renders one line per kind ("ofd: dropped 16 GTINs with a bad check digit (e.g. 123…)").
 */
export class WarningLog {
  private kinds = new Map<string, { count: number; examples: string[] }>();
  constructor(private readonly prefix: string, private readonly maxExamples = 5) {}

  add(kind: string, example?: string): void {
    let entry = this.kinds.get(kind);
    if (!entry) {
      entry = { count: 0, examples: [] };
      this.kinds.set(kind, entry);
    }
    entry.count++;
    if (example && entry.examples.length < this.maxExamples) entry.examples.push(example);
  }

  toArray(): string[] {
    return [...this.kinds].map(([kind, { count, examples }]) => {
      const eg = examples.length ? ` (e.g. ${examples.join("; ")}${count > examples.length ? "; …" : ""})` : "";
      return `${this.prefix}: ${kind}: ${count}${eg}`;
    });
  }
}
