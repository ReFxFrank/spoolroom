/**
 * Pure helpers for the scan flow's sheets (no directive, client-safe; tested in flow-logic.test.ts).
 * The "use client" components may only export components and hooks, so wording and small
 * decisions live here.
 */
import type { MouseEvent as ReactMouseEvent } from "react";
import type { CatalogFormat, CatalogSource } from "@/lib/catalog/types";

/** Primary button on the confirm sheet: "Add spool", "Add 3 spools". */
export function addButtonLabel(quantity: number): string {
  return quantity === 1 ? "Add spool" : `Add ${quantity} spools`;
}

/** Primary button when the product has spools on order: "Mark received", "Mark 2 received". */
export function receiveButtonLabel(count: number): string {
  return count === 1 ? "Mark received" : `Mark ${count} received`;
}

/** "S-0042" or "S-0042 to S-0044" (codes are contiguous within one save). */
export function codeRange(codes: readonly string[]): string {
  if (codes.length === 0) return "";
  if (codes.length === 1) return codes[0];
  return `${codes[0]} to ${codes[codes.length - 1]}`;
}

/** Toast after adding: "Added S-0042", "Added 3 spools (S-0042 to S-0044)". */
export function addedMessage(codes: readonly string[]): string {
  return codes.length === 1 ? `Added ${codes[0]}` : `Added ${codes.length} spools (${codeRange(codes)})`;
}

/** Toast after receiving: "S-0042 received", "2 spools received (S-0040, S-0041)". */
export function receivedMessage(codes: readonly string[]): string {
  return codes.length === 1 ? `${codes[0]} received` : `${codes.length} spools received (${codes.join(", ")})`;
}

/** Where "View" goes: one spool opens its page, several open the list (newest first). */
export function viewHref(codes: readonly string[]): string {
  return codes.length === 1 ? `/inventory/${encodeURIComponent(codes[0])}` : "/inventory";
}

/** Print labels for exactly these spools (the Labels screen reads ?ids=). */
export function labelsHref(spoolIds: readonly number[]): string {
  return `/labels?ids=${spoolIds.join(",")}`;
}

/** "You have 2 sealed": what is on the shelf already. Nothing to say when there is none. */
export function sealedText(sealed: number | undefined): string | null {
  return sealed ? `You have ${sealed} sealed` : null;
}

/** Few places with short names are all shown at once; more of them are a list to pick from. */
export function placesFitInARow(labels: readonly string[]): boolean {
  return labels.length > 0 && labels.length <= 2 && labels.every((l) => l.length <= 12);
}

/** How many ordered spools "Mark received" flips for a quantity: never more than are on order. */
export function receiveCount(ordered: number, quantity: number): number {
  return Math.max(0, Math.min(ordered, Math.max(1, Math.floor(quantity))));
}

/**
 * True for a plain primary click that a link should hand to the scanner. Modified clicks
 * (new tab, new window, download) and other buttons keep the normal link behavior.
 */
export function isPlainClick(event: Pick<ReactMouseEvent, "button" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">): boolean {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

/** Where a spool label (or a scanned spool code) takes the owner. */
export function spoolHref(code: string): string {
  return `/inventory/${encodeURIComponent(code)}?from=label`;
}

/** "Looking up 6975337123459…" for the overlay caption while the server resolves a read. */
export function lookingUpCaption(text: string): string {
  const shown = text.length > 32 ? `${text.slice(0, 31)}…` : text;
  return `Looking up ${shown}…`;
}

/** Overlay caption after a save in continuous mode, so the result shows above the camera. */
export function continuousSavedCaption(message: string, productLabel: string | null): string {
  return productLabel ? `${message} · ${productLabel}` : message;
}

/**
 * Whether the overlay was opened in continuous mode. ScanControls may carry a `continuous` flag;
 * without one the overlay counts as single-scan, so a save closes it (the gate path: tap Scan,
 * tap Add, done).
 */
export function isContinuousControls(controls: object): boolean {
  return "continuous" in controls && (controls as { continuous?: unknown }).continuous === true;
}

/** The decoder format to send, or null for typed / wedge input ("Unknown"). */
export function hitFormat(format: string | null | undefined): string | null {
  if (!format) return null;
  return format.trim().toLowerCase() === "unknown" ? null : format;
}

/** Window event that runs a typed code through the scan flow (the /scan page's "Type a code"). */
export const MANUAL_SCAN_EVENT = "spoolroom:manual-scan";

/** Sends a typed code to the scan flow. Returns false outside a browser. */
export function dispatchManualScan(text: string): boolean {
  if (typeof window === "undefined") return false;
  window.dispatchEvent(new CustomEvent(MANUAL_SCAN_EVENT, { detail: { text } }));
  return true;
}

// ---------------------------------------------------------------------------
// Catalog matches (Phase 3)
// ---------------------------------------------------------------------------

/** Short source names for provenance lines ("From Open Filament Database"). */
const SOURCE_SHORT: Record<CatalogSource, string> = {
  bambustudio: "Bambu Lab's color table",
  ofd: "Open Filament Database",
  spoolmandb: "SpoolmanDB",
};

/**
 * The provenance line under a catalog match: where the barcode match comes from, plus where the
 * color comes from when that's another source. "From Open Filament Database. Check it matches the box."
 */
export function catalogProvenance(c: { gtinSource: CatalogSource; source: CatalogSource }): string {
  const colors = c.source !== c.gtinSource ? ` (color from ${SOURCE_SHORT[c.source]})` : "";
  return `From ${SOURCE_SHORT[c.gtinSource]}${colors}. Check it matches the box.`;
}

/** "Bambu Lab PLA Basic" / "Testbrand PLA" heading for a catalog color. */
export function catalogHeading(c: { brandName: string; line: string | null; material: string }): string {
  return [c.brandName, c.line?.trim() || c.material].filter(Boolean).join(" ");
}

/** Second line of a catalog color: material (when a line is shown), weight, packaging, odd diameter, maker code. */
export function catalogDetail(
  c: { line: string | null; material: string; makerCode: string | null; diameterMm: number | null },
  netWeightG: number,
  format: CatalogFormat | null,
): string {
  const grams = netWeightG >= 1000 && netWeightG % 1000 === 0 ? `${netWeightG / 1000} kg` : `${Math.round(netWeightG)} g`;
  return [
    c.line?.trim() ? c.material : null,
    grams,
    format === "refill" ? "refill" : null,
    c.diameterMm !== null && Math.abs(c.diameterMm - 1.75) > 0.01 ? `${c.diameterMm} mm` : null,
    c.makerCode ? `Code ${c.makerCode}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** The packaging Add saves: what the GTIN says, else the owner's pick (default spool). */
export function effectivePackFormat(gtinFormat: CatalogFormat | null, picked: CatalogFormat | null | undefined): CatalogFormat {
  return gtinFormat ?? picked ?? "spool";
}

/**
 * Hint under the Spool / Refill switch (shown only when the GTIN's format is null). A GTIN whose
 * packaging is merely unknown is saved with the owner's choice; one listed for both packagings
 * (formatConflict), or that the owner marked as on both boxes (markedBoth), is never saved, so the
 * switch comes back on every scan. `where` "receive": in Receive a delivery each box of such a
 * code gets its own line, so the hint says to set each one.
 */
export function packagingHint(c: { formatConflict?: boolean; markedBoth?: boolean }, where: "scan" | "receive" = "scan"): string {
  if (!c.formatConflict) return "The catalog doesn't say for this barcode. Your choice is saved with it.";
  const why = c.markedBoth
    ? "You marked this barcode as on both spool and refill boxes"
    : "This barcode is listed for both a spool and a refill";
  return where === "receive"
    ? `${why}, so every box gets its own line. Set each one.`
    : `${why}, so Spoolroom asks every time.`;
}

/** "refill" for "spool" and back. */
export function otherPackFormat(f: CatalogFormat): CatalogFormat {
  return f === "spool" ? "refill" : "spool";
}

/** Known sheet link to the packaging switch: "It's a refill, not a spool". */
export function packagingSwitchLabel(fromFormat: CatalogFormat): string {
  return `It's a ${otherPackFormat(fromFormat)}, not a ${fromFormat}`;
}

/**
 * A repeat scan of the code whose catalog sheet is open. Usually +1 (the brief: "scanning the same
 * code again adds 1"), but a code on both spool and refill boxes (formatConflict) may be the other
 * packaging this time, so it isn't counted silently: the sheet asks instead.
 */
export function catalogRepeatScan(candidates: readonly { formatConflict?: boolean; format: CatalogFormat | null }[]): "bump" | "ask" {
  return candidates.some((c) => c.format === null && c.formatConflict) ? "ask" : "bump";
}

/** The candidate preselected on the sheet: the only one, else none (the owner picks first). */
export function initialCandidateId(candidates: readonly { catalogItemId: number }[]): number | null {
  return candidates.length === 1 ? candidates[0].catalogItemId : null;
}

/** Brand names compared the way the server does (case and inner spaces ignored). */
export function sameBrandName(a: string | null | undefined, b: string | null | undefined): boolean {
  const k = (s: string | null | undefined) => (s ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  return k(a) !== "" && k(a) === k(b);
}

/**
 * Whether the learn sheet offers "Codes starting with <prefix> are <brand>": the code has a
 * prefix candidate, a brand is chosen, it isn't Bambu Lab (its blocks come from the catalog) and
 * it isn't the brand the prefixes already guessed.
 */
export function offerPrefix(prefix: string | null, chosenBrand: string | null | undefined, guessedBrand: string | null | undefined): boolean {
  if (!prefix || !chosenBrand?.trim()) return false;
  if (sameBrandName(chosenBrand, "Bambu Lab")) return false;
  return !sameBrandName(chosenBrand, guessedBrand);
}

/** The owner's product of each packaging a catalog color already is (see CatalogCandidateView.owned). */
interface OwnedByFormat {
  owned?: { spool: { archived: boolean } | null; refill: { archived: boolean } | null };
}

/**
 * Packaging preselected for a GTIN that doesn't say: Refill when the owner only has this color as a
 * refill product, else Spool. A GTIN that does say always wins.
 */
export function defaultPackFormat(c: ({ format: CatalogFormat | null } & OwnedByFormat) | null): CatalogFormat {
  if (!c) return "spool";
  if (c.format) return c.format;
  return c.owned?.refill && !c.owned.refill.archived && !c.owned.spool ? "refill" : "spool";
}

/**
 * Whether the selected color + packaging is already one of the owner's (non-archived) products, so
 * "In your catalog" is never shown for a packaging Add would create. Views without per-packaging
 * data fall back to inCatalog.
 */
export function ownedInPackaging(c: { inCatalog: boolean } & OwnedByFormat, format: CatalogFormat): boolean {
  if (!c.owned) return c.inCatalog;
  const o = c.owned[format];
  return Boolean(o && !o.archived);
}

/** Leaving the catalog sheet for the learn sheet: the brand to preselect when all matches agree. */
export function notThisBrandGuess(candidates: readonly { brandName: string }[]): { id: null; name: string } | null {
  const first = candidates[0]?.brandName;
  if (!first || !candidates.every((c) => sameBrandName(c.brandName, first))) return null;
  return { id: null, name: first };
}
