/**
 * "Will it fit?" (pure, client-safe): does the filament loaded in each printer right now cover a
 * model printed before, by the grams its last finished print used? No DB; src/lib/prints/fit-service.ts
 * feeds it. Rules: docs/how-it-works.md "Will it fit?".
 *
 * - Reference print: the newest print of the model that FINISHED and has grams. Failed or cancelled
 *   prints are booked by progress, so they under-count and are never used. No finished print = no
 *   answer: nothing is guessed.
 * - Needs: one per product of the reference print's lines (two slots of the same product add up),
 *   plus one per line that wasn't tied to a spool (shown, never matched: its color name is unknown
 *   and a hex alone never matches).
 * - Margin (on by default): +5 %, at least 2 g.
 * - Matching per printer: first a loaded spool of the same product, then the same filament type and
 *   the same folded color name. Only the single best spool counts (the most grams left); other
 *   matching spools in the printer are "also loaded", never summed (AMS auto-refill isn't assumed).
 *   A spool answers one need only.
 * - Suggestions when a need is short or not loaded: spools on the shelf (sealed or open, not in a
 *   printer), same product first, then same type + color; ones with enough grams first, opened
 *   before sealed, the smallest that is enough.
 * - Third-party filament works the same: product, type and color name, never Bambu ids or RFID.
 */
import type { RemainingSource, SpoolStatus } from "@/db/schema/inventory";
import { colorNameKey, filamentType, filamentTypeKey } from "@/lib/inventory/filament-type";
import type { PrintOutcome } from "./models";

export const FIT_MARGIN_RATE = 0.05;
export const FIT_MARGIN_MIN_G = 2;
/** At most this many shelf spools are suggested per need. */
export const FIT_MAX_SUGGESTIONS = 3;

const round1 = (g: number) => Math.round(g * 10) / 10;

/** Grams plus the safety margin: 5 %, at least 2 g. */
export function withMargin(grams: number): number {
  return round1(grams + Math.max(FIT_MARGIN_MIN_G, grams * FIT_MARGIN_RATE));
}

// ---------------------------------------------------------------------------
// The reference print
// ---------------------------------------------------------------------------

export interface FitJobInput {
  id: number;
  startedAt: number;
  outcome: PrintOutcome;
  /** Sum of its slot lines' grams; null when it has none yet. */
  gramsTotal: number | null;
}

export type FitReference<J extends FitJobInput> =
  | { kind: "ok"; job: J }
  /** A finished print exists, but Bambu Cloud hasn't given its grams yet. */
  | { kind: "waiting"; job: J }
  /** Never printed to the end (only failed, cancelled, running or unknown prints). */
  | { kind: "not_finished" }
  | { kind: "no_prints" };

/** The newest finished print with grams; see the file comment. */
export function pickReference<J extends FitJobInput>(jobs: readonly J[]): FitReference<J> {
  if (jobs.length === 0) return { kind: "no_prints" };
  const finished = jobs.filter((j) => j.outcome === "finished").sort((a, b) => b.startedAt - a.startedAt || b.id - a.id);
  const withGrams = finished.find((j) => j.gramsTotal !== null && j.gramsTotal > 0);
  if (withGrams) return { kind: "ok", job: withGrams };
  if (finished.length) return { kind: "waiting", job: finished[0] };
  return { kind: "not_finished" };
}

// ---------------------------------------------------------------------------
// Needs
// ---------------------------------------------------------------------------

/** A product's filament, as matching needs it. */
export interface FitFilament {
  productId: number;
  brandName: string;
  line: string | null;
  material: string;
  colorName: string;
  hex: string | readonly string[] | null;
}

/** One slot line of the reference print. */
export interface FitRefLine {
  /** The spool the line was tied to (null: none, e.g. "No spool was in AMS 1 slot 2"). */
  spool: (FitFilament & { code: string }) | null;
  /** The type the printer reported for the slot (used when there is no spool). */
  trayType: string | null;
  trayHex: string | null;
  slotLabel: string;
  grams: number;
}

export interface FitNeed {
  key: string;
  /** Null: the line wasn't tied to a spool, so its color name isn't known. */
  filament: FitFilament | null;
  /** "PLA Matte", "PETG"; the tray's type for a line without a spool; null when unknown. */
  typeLabel: string | null;
  /** Swatch: the product color, else the tray color. */
  swatchName: string;
  swatchHex: string | readonly string[] | null;
  /** What the reference print used. */
  grams: number;
  /** What to look for: grams, plus the margin when it is on. */
  neededG: number;
  /** Spool codes the reference print used for it. */
  usedCodes: string[];
  /** Slot labels of the reference print's lines (for a need without a spool). */
  slotLabels: string[];
}

export function typeOf(f: Pick<FitFilament, "material" | "line">): string {
  return filamentType(f.material, f.line);
}

/** Same filament type and same folded color name (never the hex). */
export function sameTypeAndColor(a: Pick<FitFilament, "material" | "line" | "colorName">, b: Pick<FitFilament, "material" | "line" | "colorName">): boolean {
  const ta = filamentTypeKey(typeOf(a));
  const ca = colorNameKey(a.colorName);
  if (!ta || !ca) return false;
  return ta === filamentTypeKey(typeOf(b)) && ca === colorNameKey(b.colorName);
}

/** The reference print's lines as needs: one per product, one per line without a spool. */
export function buildNeeds(lines: readonly FitRefLine[], opts: { margin: boolean }): FitNeed[] {
  const out: FitNeed[] = [];
  const byProduct = new Map<number, FitNeed>();
  for (const l of lines) {
    if (!(l.grams > 0)) continue;
    if (l.spool) {
      const existing = byProduct.get(l.spool.productId);
      if (existing) {
        existing.grams = round1(existing.grams + l.grams);
        if (!existing.usedCodes.includes(l.spool.code)) existing.usedCodes.push(l.spool.code);
        existing.slotLabels.push(l.slotLabel);
        continue;
      }
      const s = l.spool;
      const filament: FitFilament = { productId: s.productId, brandName: s.brandName, line: s.line, material: s.material, colorName: s.colorName, hex: s.hex };
      const need: FitNeed = {
        key: `p${filament.productId}`,
        filament,
        typeLabel: typeOf(filament) || null,
        swatchName: filament.colorName,
        swatchHex: filament.hex,
        grams: round1(l.grams),
        neededG: 0,
        usedCodes: [l.spool.code],
        slotLabels: [l.slotLabel],
      };
      byProduct.set(filament.productId, need);
      out.push(need);
    } else {
      const type = l.trayType?.trim() || null;
      out.push({
        key: `s${out.length}:${l.slotLabel}`,
        filament: null,
        typeLabel: type,
        swatchName: `${type ?? "Filament"}, no spool`,
        swatchHex: l.trayHex,
        grams: round1(l.grams),
        neededG: 0,
        usedCodes: [],
        slotLabels: [l.slotLabel],
      });
    }
  }
  for (const n of out) n.neededG = opts.margin ? withMargin(n.grams) : n.grams;
  return out;
}

// ---------------------------------------------------------------------------
// Checking printers
// ---------------------------------------------------------------------------

export interface FitSpool extends FitFilament {
  id: number;
  code: string;
  status: SpoolStatus;
  /** SPOOLROOM's estimate; null = not known. */
  remainingG: number | null;
  remainingSource: RemainingSource;
  /** Where it is: the slot for a loaded spool, the shelf for a stocked one. */
  locationLabel: string | null;
}

export interface FitPrinterInput {
  id: number;
  name: string;
  /** Slots SPOOLROOM knows on this printer (0: no AMS or holder set up). */
  slotCount: number;
  /** Spools in its slots now (not archived). */
  loaded: readonly FitSpool[];
}

export type FitNeedVerdict = "fits" | "short" | "not_loaded" | "unknown_remaining" | "unknown_filament";
export type FitMatch = "product" | "type_color";

export interface FitSuggestion {
  spool: FitSpool;
  match: FitMatch;
  /** Enough grams for the need on its own; null when its remaining isn't known. */
  enough: boolean | null;
}

export interface FitNeedResult {
  need: FitNeed;
  verdict: FitNeedVerdict;
  match: FitMatch | null;
  /** The loaded spool that counts (the best one). */
  spool: FitSpool | null;
  /** Grams missing, rounded up; only for "short". */
  shortByG: number | null;
  /** Other loaded spools that match the same need (not added up). */
  alsoLoaded: FitSpool[];
  /** Shelf spools to load instead, for "short" and "not_loaded". */
  suggestions: FitSuggestion[];
}

export type FitPrinterVerdict = "fits" | "no" | "unsure" | "no_slots";

export interface FitPrinterResult {
  printer: { id: number; name: string };
  verdict: FitPrinterVerdict;
  needs: FitNeedResult[];
}

const OPEN_FIRST: Partial<Record<SpoolStatus, number>> = { open: 0, sealed: 1 };

/** Most grams first (unknown last), then the spool code. */
function bestLoaded(a: FitSpool, b: FitSpool): number {
  const ga = a.remainingG ?? -1;
  const gb = b.remainingG ?? -1;
  return gb - ga || a.code.localeCompare(b.code);
}

function isUsable(s: FitSpool): boolean {
  return s.status !== "archived" && s.status !== "empty" && s.status !== "ordered";
}

/** Shelf spools for a need, best first; see the file comment. */
export function suggestSpools(need: FitNeed, stock: readonly FitSpool[], exclude: ReadonlySet<number> = new Set()): FitSuggestion[] {
  const f = need.filament;
  if (!f) return [];
  const pool = stock.filter((s) => !exclude.has(s.id) && (s.status === "sealed" || s.status === "open") && (s.remainingG === null || s.remainingG > 0));
  const rank = (list: FitSpool[], match: FitMatch): FitSuggestion[] =>
    list
      .map((spool) => ({ spool, match, enough: spool.remainingG === null ? null : spool.remainingG >= need.neededG }))
      .sort((a, b) => {
        const ea = a.enough === true ? 0 : a.enough === null ? 1 : 2;
        const eb = b.enough === true ? 0 : b.enough === null ? 1 : 2;
        if (ea !== eb) return ea - eb;
        if (a.enough === true) {
          const oa = OPEN_FIRST[a.spool.status] ?? 2;
          const ob = OPEN_FIRST[b.spool.status] ?? 2;
          if (oa !== ob) return oa - ob;
          return a.spool.remainingG! - b.spool.remainingG! || a.spool.code.localeCompare(b.spool.code);
        }
        return (b.spool.remainingG ?? -1) - (a.spool.remainingG ?? -1) || a.spool.code.localeCompare(b.spool.code);
      });
  const product = pool.filter((s) => s.productId === f.productId);
  const similar = pool.filter((s) => s.productId !== f.productId && sameTypeAndColor(s, f));
  return [...rank(product, "product"), ...rank(similar, "type_color")].slice(0, FIT_MAX_SUGGESTIONS);
}

/** One printer against the needs. */
export function checkPrinter(needs: readonly FitNeed[], printer: FitPrinterInput, stock: readonly FitSpool[]): FitPrinterResult {
  const loaded = printer.loaded.filter(isUsable);
  const used = new Set<number>();
  const chosen = new Map<string, { spool: FitSpool; match: FitMatch; others: FitSpool[] }>();
  const pass = (match: FitMatch) => {
    for (const n of needs) {
      if (!n.filament || chosen.has(n.key)) continue;
      const f = n.filament;
      const candidates = loaded
        .filter((s) => !used.has(s.id) && (match === "product" ? s.productId === f.productId : s.productId !== f.productId && sameTypeAndColor(s, f)))
        .sort(bestLoaded);
      if (!candidates.length) continue;
      used.add(candidates[0].id);
      chosen.set(n.key, { spool: candidates[0], match, others: candidates.slice(1) });
    }
  };
  pass("product");
  pass("type_color");

  const results: FitNeedResult[] = needs.map((need) => {
    const c = chosen.get(need.key);
    const base = { need, match: c?.match ?? null, spool: c?.spool ?? null, alsoLoaded: c ? c.others.filter((s) => !used.has(s.id)) : [], shortByG: null, suggestions: [] };
    if (!need.filament) return { ...base, verdict: "unknown_filament" as const };
    if (!c) return { ...base, verdict: "not_loaded" as const, suggestions: suggestSpools(need, stock) };
    if (c.spool.remainingG === null) return { ...base, verdict: "unknown_remaining" as const };
    if (c.spool.remainingG >= need.neededG) return { ...base, verdict: "fits" as const };
    return {
      ...base,
      verdict: "short" as const,
      shortByG: Math.ceil(round1(need.neededG - c.spool.remainingG)),
      suggestions: suggestSpools(need, stock),
    };
  });

  let verdict: FitPrinterVerdict;
  if (printer.slotCount === 0) verdict = "no_slots";
  else if (results.some((r) => r.verdict === "short" || r.verdict === "not_loaded")) verdict = "no";
  else if (results.every((r) => r.verdict === "fits")) verdict = "fits";
  else verdict = "unsure";
  return { printer: { id: printer.id, name: printer.name }, verdict, needs: results };
}

const VERDICT_ORDER: Readonly<Record<FitPrinterVerdict, number>> = { fits: 0, unsure: 1, no: 2, no_slots: 3 };

/** Every printer, the ones it fits on first. */
export function checkFit(needs: readonly FitNeed[], printers: readonly FitPrinterInput[], stock: readonly FitSpool[]): FitPrinterResult[] {
  return printers
    .map((p) => checkPrinter(needs, p, stock))
    .sort((a, b) => VERDICT_ORDER[a.verdict] - VERDICT_ORDER[b.verdict] || a.printer.name.localeCompare(b.printer.name) || a.printer.id - b.printer.id);
}

// ---------------------------------------------------------------------------
// Wording
// ---------------------------------------------------------------------------

export const FIT_PRINTER_VERDICT_LABEL: Readonly<Record<FitPrinterVerdict, string>> = {
  fits: "Fits",
  no: "Doesn’t fit as loaded",
  unsure: "Check by hand",
  no_slots: "No slots set up",
};

export const FIT_NEED_VERDICT_LABEL: Readonly<Record<Exclude<FitNeedVerdict, "short">, string>> = {
  fits: "Fits",
  not_loaded: "Not loaded",
  unknown_remaining: "Grams left not known",
  unknown_filament: "Filament not known",
};

/** "Fits", "Short by 40 g", "Not loaded", ... */
export function needVerdictText(r: Pick<FitNeedResult, "verdict" | "shortByG">): string {
  if (r.verdict === "short") return `Short by ${new Intl.NumberFormat("en-US").format(r.shortByG ?? 0)} g`;
  return FIT_NEED_VERDICT_LABEL[r.verdict];
}

/** "Load S-0071 (1,000 g, Shelf A)". */
export function suggestionText(s: FitSuggestion): string {
  const grams = s.spool.remainingG === null ? "grams left not known" : `${new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(s.spool.remainingG)} g`;
  const where = s.spool.locationLabel ? `, ${s.spool.locationLabel}` : ", no location";
  return `Load ${s.spool.code} (${grams}${where})`;
}
