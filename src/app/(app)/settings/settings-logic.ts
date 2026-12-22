/**
 * Pure helpers for the Settings screen (client-safe, tested in settings-logic.test.ts).
 */

/** Currencies offered in the select. A stored code outside this list is still shown. */
export const CURRENCY_OPTIONS = [
  { code: "USD", label: "US dollar (USD)" },
  { code: "CAD", label: "Canadian dollar (CAD)" },
  { code: "EUR", label: "Euro (EUR)" },
  { code: "GBP", label: "British pound (GBP)" },
  { code: "AUD", label: "Australian dollar (AUD)" },
  { code: "NZD", label: "New Zealand dollar (NZD)" },
  { code: "JPY", label: "Japanese yen (JPY)" },
  { code: "CHF", label: "Swiss franc (CHF)" },
  { code: "SEK", label: "Swedish krona (SEK)" },
  { code: "MXN", label: "Mexican peso (MXN)" },
] as const;

export function currencyOptions(current: string): { code: string; label: string }[] {
  const list: { code: string; label: string }[] = [...CURRENCY_OPTIONS];
  if (current && !list.some((c) => c.code === current)) list.unshift({ code: current, label: current });
  return list;
}

/** Labels for the restore result, in the order they're shown. */
const RESTORE_LABELS: readonly (readonly [string, string, string])[] = [
  ["spools", "spool", "spools"],
  ["products", "product", "products"],
  ["brands", "brand", "brands"],
  ["purchases", "purchase", "purchases"],
  ["locations", "location", "locations"],
  ["printers", "printer", "printers"],
  ["ams_units", "AMS unit", "AMS units"],
  ["usage_events", "usage event", "usage events"],
  ["barcodes", "barcode", "barcodes"],
  ["reorder_rules", "staple rule", "staple rules"],
  ["staple_groups", "any-brand staple rule", "any-brand staple rules"],
  ["app_settings", "setting", "settings"],
];

/** ["42 spools", "18 products", …] from the restore endpoint's counts (unknown keys are ignored). */
export function describeRestoreCounts(counts: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const [key, one, many] of RESTORE_LABELS) {
    const n = counts[key];
    if (typeof n !== "number" || !Number.isFinite(n)) continue;
    out.push(`${n.toLocaleString("en-US")} ${n === 1 ? one : many}`);
  }
  return out;
}

export type RestoreResponse =
  | { ok: true; counts: Record<string, number>; snapshot: string | null }
  | { ok: false; error: string };

/** Interprets the restore endpoint's reply (status + parsed JSON, or null when it wasn't JSON). */
export function interpretRestoreResponse(status: number, body: unknown): RestoreResponse {
  const obj = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : null;
  if (status === 200 && obj?.ok === true && typeof obj.counts === "object" && obj.counts !== null) {
    return {
      ok: true,
      counts: obj.counts as Record<string, number>,
      snapshot: typeof obj.snapshot === "string" ? obj.snapshot : null,
    };
  }
  if (status === 401) return { ok: false, error: "You were signed out. Sign in again, then retry the restore." };
  const error = typeof obj?.error === "string" && obj.error ? obj.error : null;
  if (status === 413) return { ok: false, error: error ?? "That file is too large to restore." };
  return { ok: false, error: error ?? `The restore failed (HTTP ${status}).` };
}

// ---------------------------------------------------------------------------
// Learned barcodes
// ---------------------------------------------------------------------------

/** Barcode sources (mirrors BARCODE_SOURCES in the schema; kept as a literal so this module stays light). */
export type BarcodeSourceKey = "seeded-unverified" | "seeded" | "learned" | "manual";

/** How each source reads in Settings, and its pill tone (an outline until someone has confirmed it). */
export const BARCODE_SOURCE_META: Readonly<Record<BarcodeSourceKey, { label: string; plural: string; tone: "neutral" | "outline" }>> = {
  learned: { label: "Learned", plural: "learned from scans", tone: "neutral" },
  manual: { label: "Added by hand", plural: "added by hand", tone: "neutral" },
  seeded: { label: "Catalog", plural: "from the catalog", tone: "neutral" },
  "seeded-unverified": { label: "Unconfirmed", plural: "from the catalog, not confirmed yet", tone: "outline" },
};

/** Display order for source filters and the summary. */
export const BARCODE_SOURCE_ORDER: readonly BarcodeSourceKey[] = ["learned", "manual", "seeded", "seeded-unverified"];

export function isBarcodeSourceKey(v: unknown): v is BarcodeSourceKey {
  return typeof v === "string" && (BARCODE_SOURCE_ORDER as readonly string[]).includes(v);
}

/** "12 saved: 8 learned from scans, 3 added by hand, 1 from the catalog." (sources with 0 are left out). */
export function describeBarcodeCounts(counts: Partial<Record<BarcodeSourceKey, number>> & { total: number }): string {
  if (!counts.total) return "None saved yet.";
  const parts = BARCODE_SOURCE_ORDER.filter((s) => (counts[s] ?? 0) > 0).map(
    (s) => `${(counts[s] ?? 0).toLocaleString("en-US")} ${BARCODE_SOURCE_META[s].plural}`,
  );
  const head = `${counts.total.toLocaleString("en-US")} saved`;
  return parts.length ? `${head}: ${parts.join(", ")}.` : `${head}.`;
}

/** "Bambu Lab PLA Basic Jade White" minus its color ("Bambu Lab PLA Basic"), since the swatch shows the color. */
export function titleWithoutColor(label: string, colorName: string): string {
  const color = colorName.trim();
  if (color && label.toLowerCase().endsWith(color.toLowerCase()) && label.length > color.length) {
    return label.slice(0, label.length - color.length).trim();
  }
  return label;
}

// ---------------------------------------------------------------------------
// Settings > Catalogs
// ---------------------------------------------------------------------------

const dateTimeFormat = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

/** "Dec 12, 2026, 2:05 PM", or "Never" for a missing timestamp. */
export function formatCatalogTime(ms: number | null | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return "Never";
  return dateTimeFormat.format(new Date(ms));
}

/** "1,234 colors · 290 barcodes" for one source. */
export function describeCatalogCounts(itemCount: number, gtinCount: number): string {
  const n = (v: number) => (Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
  const items = n(itemCount);
  const gtins = n(gtinCount);
  return `${items.toLocaleString("en-US")} ${items === 1 ? "color" : "colors"} · ${gtins.toLocaleString("en-US")} ${
    gtins === 1 ? "barcode" : "barcodes"
  }`;
}

/**
 * Shortens an upstream version for display: a long ETag or hash keeps its first 12 characters,
 * quotes and the weak-ETag prefix are dropped. Null when unknown.
 */
export function shortCatalogVersion(version: string | null | undefined): string | null {
  const v = version?.trim().replace(/^W\//, "").replace(/^"|"$/g, "");
  if (!v) return null;
  return v.length > 24 ? `${v.slice(0, 12)}…` : v;
}

/** One-line summary above the source list. */
export function describeCatalogState(sources: readonly { importedAt: number | null; itemCount: number; lastError: string | null }[]): string {
  if (sources.length === 0 || sources.every((s) => s.importedAt === null && s.itemCount === 0)) {
    return sources.some((s) => s.lastError)
      ? "The catalogs haven't downloaded yet: the last try failed. Try Update now."
      : "The catalogs haven't downloaded yet. They download by themselves shortly after the server starts, or use Update now.";
  }
  if (sources.some((s) => s.lastError)) return "The last update failed, so the catalogs were left as they were.";
  return "Catalogs are checked about once a week. Your own products and edits are never changed by an update.";
}

/** True for the "Update now" answers that mean the refresh goes on in the background. */
export function refreshStarted(message: string | null | undefined): boolean {
  return Boolean(message && (message.startsWith("Update started") || message.startsWith("An update is already running")));
}

/** Who is in the household, for the section index: "Alex and Sam". The owner comes first. */
export function peopleState(ownerName: string, memberNames: readonly string[]): string {
  if (memberNames.length === 0) return "Only you";
  if (memberNames.length === 1) return `${ownerName} and ${memberNames[0]}`;
  return `${memberNames.length + 1} people`;
}

/** "2 devices", "1 passkey", "No devices". */
export function countState(count: number, one: string, many = `${one}s`): string {
  if (count === 0) return `No ${many}`;
  return `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
}
