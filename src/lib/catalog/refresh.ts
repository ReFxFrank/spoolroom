/**
 * Catalog refresh: asks each source for changes (conditional requests) and, when any changed,
 * rebuilds the catalog cache in one transaction (replaceCatalog). Server-side only.
 *
 * - All or nothing: the sources are merged (OFD GTINs attach to Bambu rows, SpoolmanDB fills
 *   gaps), so a rebuild needs every source. When one changed, the unchanged ones are downloaded
 *   again in full. When any source fails, nothing is rebuilt: the failure is stored in
 *   catalog_sources.last_error and the catalog keeps its current rows.
 * - A source that answers without error but yields no records is treated as a failure too
 *   (a format change upstream must never wipe the catalog). In fixture mode
 *   (SPOOLROOM_CATALOG_FIXTURES) a missing fixture file just leaves that source out.
 * - At most one refresh runs per process (a second caller shares the running one), and a manual
 *   refresh runs at most once per 10 minutes unless forced.
 * - scheduleAutoRefresh() (called from src/instrumentation.ts) refreshes ~30 s after start when a
 *   source was never imported or was last checked over 7 days ago. It never blocks startup or a
 *   request and never throws. SPOOLROOM_CATALOG_AUTO=0 turns it off.
 */
import "server-only";
import type { Db } from "@/db/client";
import { describeUnexpectedError } from "@/lib/inventory/errors";
import { CATALOG_PARSER_VERSION, rawSqlite, replaceCatalog, markSourceError, markSourcesChecked, type CatalogSourceVersion } from "./store";
import { fetchSource, mergeCatalog, SOURCE_META, type SourceFetchResult, type SourcePrev } from "./sources";
import {
  CATALOG_SOURCES,
  type CatalogAvailability,
  type CatalogRecord,
  type CatalogSource,
  type CatalogSourceStatus,
} from "./types";

/** Manual refreshes closer together than this are skipped unless forced. */
export const REFRESH_THROTTLE_MS = 10 * 60 * 1000;
/** The automatic refresh runs when a source was last checked longer ago than this. */
export const AUTO_REFRESH_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** Delay after server start before the automatic refresh looks at the catalog. */
export const AUTO_REFRESH_DELAY_MS = 30 * 1000;

export interface CatalogCounts {
  /** Visible (non-stale) catalog colors. */
  items: number;
  /** GTIN rows on visible colors. */
  gtins: number;
  /** Stale colors (kept, hidden). */
  stale: number;
}

export interface RefreshResult {
  /** True when the catalog was rebuilt. */
  changed: boolean;
  /** Why nothing was asked upstream: a refresh ran less than 10 minutes ago. */
  skipped: "throttled" | null;
  statuses: CatalogSourceStatus[];
  counts: CatalogCounts;
  /** One line per failed source (also stored in last_error). Empty on success. */
  errors: string[];
  /** Parser warnings (count only reaches the log). */
  warnings: string[];
}

export interface RefreshOptions {
  force?: boolean;
  fetchImpl?: typeof fetch;
  /** Read fixture files instead of the network. Default: SPOOLROOM_CATALOG_FIXTURES or none. */
  fixtureDir?: string | null;
  now?: Date;
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

interface SourceRow {
  source: CatalogSource;
  version: string | null;
  etag: string | null;
  last_modified: string | null;
  imported_at: number | null;
  checked_at: number | null;
  last_error: string | null;
  parser_version: number | null;
}

function sourceRows(db: Db): Map<CatalogSource, SourceRow> {
  const rows = rawSqlite(db)
    .prepare("select source, version, etag, last_modified, imported_at, checked_at, last_error, parser_version from catalog_sources")
    .all() as SourceRow[];
  return new Map(rows.map((r) => [r.source, r]));
}

/** Current totals of the catalog cache. */
export function getCatalogCounts(db: Db): CatalogCounts {
  const sqlite = rawSqlite(db);
  const one = (q: string) => (sqlite.prepare(q).get() as { n: number }).n;
  return {
    items: one("select count(*) as n from catalog_items where stale_at is null"),
    gtins: one(
      "select count(*) as n from catalog_gtins g join catalog_items i on i.id = g.catalog_item_id where i.stale_at is null",
    ),
    stale: one("select count(*) as n from catalog_items where stale_at is not null"),
  };
}

/** One status per source (metadata, last import/check, live counts, last error), in trust order. */
export function getCatalogStatus(db: Db): CatalogSourceStatus[] {
  const sqlite = rawSqlite(db);
  const rows = sourceRows(db);
  const items = new Map(
    (
      sqlite
        .prepare("select source, count(*) as n from catalog_items where stale_at is null group by source")
        .all() as { source: CatalogSource; n: number }[]
    ).map((r) => [r.source, r.n]),
  );
  const gtins = new Map(
    (
      sqlite
        .prepare(
          // Barcodes count under the color's source: Bambu colors get their GTINs from the Open
          // Filament Database, and Settings should say "342 colors · 290 barcodes" for Bambu.
          "select i.source as source, count(*) as n from catalog_gtins g join catalog_items i on i.id = g.catalog_item_id where i.stale_at is null group by i.source",
        )
        .all() as { source: CatalogSource; n: number }[]
    ).map((r) => [r.source, r.n]),
  );
  return CATALOG_SOURCES.map((source) => {
    const meta = SOURCE_META[source];
    const row = rows.get(source);
    return {
      source,
      label: meta.label,
      url: meta.homepage,
      license: meta.license,
      attribution: meta.attribution,
      version: row?.version ?? null,
      importedAt: row?.imported_at ?? null,
      checkedAt: row?.checked_at ?? null,
      itemCount: items.get(source) ?? 0,
      gtinCount: gtins.get(source) ?? 0,
      lastError: row?.last_error ?? null,
    };
  });
}

export type { CatalogAvailability };

/** What the picker says when it has no catalog data: still downloading, failed, or turned off. */
export function getCatalogAvailability(db: Db): CatalogAvailability {
  const rows = [...sourceRows(db).values()];
  return {
    hasData: getCatalogCounts(db).items > 0,
    refreshing: isCatalogRefreshRunning(),
    lastError: rows.map((r) => r.last_error).find((e): e is string => Boolean(e) && e !== AUTO_REFRESH_MARKER) ?? null,
    autoDisabled: process.env.SPOOLROOM_CATALOG_AUTO === "0",
  };
}

/** True while a refresh runs in this process (manual or automatic). */
export function isCatalogRefreshRunning(): boolean {
  return Boolean(globalForRefresh.__spoolroomCatalogRefresh);
}

/**
 * True when a source was never imported, was last checked over 7 days ago, or was imported by an
 * older parser (CATALOG_PARSER_VERSION).
 */
export function needsAutoRefresh(db: Db, now: Date = new Date()): boolean {
  const rows = sourceRows(db);
  return CATALOG_SOURCES.some((s) => {
    const row = rows.get(s);
    if (!row || row.imported_at === null || row.checked_at === null) return true;
    if ((row.parser_version ?? 1) < CATALOG_PARSER_VERSION) return true;
    return now.getTime() - row.checked_at > AUTO_REFRESH_MAX_AGE_MS;
  });
}

// ---------------------------------------------------------------------------
// Refresh
// ---------------------------------------------------------------------------

const globalForRefresh = globalThis as unknown as {
  __spoolroomCatalogRefresh?: Promise<RefreshResult> | null;
  __spoolroomCatalogAutoScheduled?: boolean;
};

function errorLine(source: CatalogSource, e: unknown): string {
  const msg = e instanceof Error ? e.message : "unknown error";
  // Messages from the fetchers name the host and status only; cut anything long or multi-line anyway.
  return `${SOURCE_META[source].label}: ${msg.split(/\r?\n/)[0].slice(0, 300)}`;
}

async function doRefresh(db: Db, opts: RefreshOptions): Promise<RefreshResult> {
  const now = opts.now ?? new Date();
  const fixtureDir = opts.fixtureDir !== undefined ? opts.fixtureDir : process.env.SPOOLROOM_CATALOG_FIXTURES || null;
  const rows = sourceRows(db);
  const result = (changed: boolean, errors: string[], warnings: string[], skipped: RefreshResult["skipped"] = null) => ({
    changed,
    skipped,
    statuses: getCatalogStatus(db),
    counts: getCatalogCounts(db),
    errors,
    warnings,
  });

  // Throttle manual refreshes, but never right after a failure (the owner may retry at once).
  const hadError = [...rows.values()].some((r) => r.last_error);
  if (!opts.force && !hadError) {
    const lastChecked = Math.max(0, ...[...rows.values()].map((r) => r.checked_at ?? 0));
    if (now.getTime() - lastChecked < REFRESH_THROTTLE_MS) return result(false, [], [], "throttled");
  }

  const fetchOpts = { fetchImpl: opts.fetchImpl, fixtureDir };
  const prevOf = (s: CatalogSource): SourcePrev | null => {
    const row = rows.get(s);
    // Only send validators when the rows they describe exist (a never-imported source downloads in full).
    if (!row || row.imported_at === null) return null;
    // Rows written by an older parser (e.g. before Phase 5's tag color codes) download in full once.
    if ((row.parser_version ?? 1) < CATALOG_PARSER_VERSION) return null;
    return { etag: row.etag, lastModified: row.last_modified, version: row.version };
  };

  const errors: string[] = [];
  const warnings: string[] = [];
  const results = new Map<CatalogSource, SourceFetchResult>();
  const failed: CatalogSource[] = [];

  const fetchAll = async (sources: readonly CatalogSource[], conditional: boolean) => {
    const settled = await Promise.allSettled(sources.map((s) => fetchSource(s, conditional ? prevOf(s) : null, fetchOpts)));
    settled.forEach((r, i) => {
      const s = sources[i];
      if (r.status === "fulfilled") {
        results.set(s, r.value);
        warnings.push(...r.value.warnings);
      } else {
        failed.push(s);
        errors.push(errorLine(s, r.reason));
      }
    });
  };

  await fetchAll(CATALOG_SOURCES, true);
  const anyChanged = () => [...results.values()].some((r) => !r.notModified && r.records.length > 0);
  if (!failed.length && anyChanged()) {
    // A rebuild needs every source's records: download the unchanged ones in full.
    const unchanged = [...results.values()].filter((r) => r.notModified).map((r) => r.source);
    if (unchanged.length) await fetchAll(unchanged, false);
  }

  // A source that yields nothing is broken upstream (or a fixture is missing): never import "empty".
  const omitted: CatalogSource[] = [];
  for (const [s, r] of results) {
    if (r.notModified || r.records.length > 0) continue;
    if (fixtureDir) omitted.push(s);
    else {
      failed.push(s);
      errors.push(`${SOURCE_META[s].label}: the download had no filament records, so the catalog was left as it was.`);
    }
  }

  for (const s of new Set(failed)) {
    const line = errors.find((e) => e.startsWith(`${SOURCE_META[s].label}:`)) ?? `${SOURCE_META[s].label}: failed`;
    markSourceError(db, s, line, now);
  }
  if (warnings.length) console.warn(`[catalog] refresh: ${warnings.length} source warning(s)`);
  if (failed.length) {
    for (const e of errors) console.error(`[catalog] refresh failed: ${e}`);
    // Sources that answered fine still count as checked.
    const ok = [...results.keys()].filter((s) => !failed.includes(s));
    if (ok.length) markSourcesChecked(db, ok, now);
    return result(false, errors, warnings);
  }

  if (!anyChanged()) {
    markSourcesChecked(db, [...results.keys()], now);
    return result(false, [], warnings);
  }

  const bySource: Partial<Record<CatalogSource, CatalogRecord[]>> = {};
  const versions: Partial<Record<CatalogSource, CatalogSourceVersion>> = {};
  for (const [s, r] of results) {
    if (omitted.includes(s)) continue;
    bySource[s] = r.records;
    versions[s] = { version: r.version, etag: r.etag, lastModified: r.lastModified };
  }
  const merged = mergeCatalog(bySource);
  warnings.push(...merged.warnings);
  const written = replaceCatalog(db, merged.records, { versions }, now);
  if (omitted.length) markSourcesChecked(db, omitted, now);
  console.info(
    `[catalog] rebuilt: ${written.items} colors, ${written.gtins} barcodes, ${written.stale} stale, ${written.skipped} skipped`,
  );
  return result(true, [], warnings);
}

/**
 * Checks every source and rebuilds the catalog when any changed. Shares a refresh that is already
 * running. Resolves (never rejects for upstream failures; errors are in the result).
 */
export function refreshCatalogs(db: Db, opts: RefreshOptions = {}): Promise<RefreshResult> {
  const running = globalForRefresh.__spoolroomCatalogRefresh;
  if (running) return running;
  const p = doRefresh(db, opts).finally(() => {
    globalForRefresh.__spoolroomCatalogRefresh = null;
  });
  globalForRefresh.__spoolroomCatalogRefresh = p;
  return p;
}

/**
 * Stored in last_error of every source while an automatic refresh runs. A refresh that finishes,
 * even with an error, replaces it. Finding it at the next start means the process died during the
 * refresh (for example a heap OOM on a broken download), so the next automatic run waits a day
 * instead of crashing the app again in a restart loop. "Update now" still works at once.
 */
export const AUTO_REFRESH_MARKER = "An automatic update started and didn't finish.";
/** How long the automatic refresh backs off after a run that never finished. */
export const AUTO_REFRESH_BACKOFF_MS = 24 * 60 * 60 * 1000;

/** True when the previous automatic refresh never finished and that was less than a day ago. */
export function autoRefreshBackingOff(db: Db, now: Date = new Date()): boolean {
  const rows = rawSqlite(db)
    .prepare("select updated_at from catalog_sources where last_error = ?")
    .all(AUTO_REFRESH_MARKER) as { updated_at: number | null }[];
  return rows.some((r) => r.updated_at !== null && now.getTime() - r.updated_at < AUTO_REFRESH_BACKOFF_MS);
}

/**
 * Schedules the automatic refresh once per process: after AUTO_REFRESH_DELAY_MS (or
 * SPOOLROOM_CATALOG_AUTO_DELAY_MS), and only when needsAutoRefresh says so. Off with
 * SPOOLROOM_CATALOG_AUTO=0. Honours SPOOLROOM_CATALOG_FIXTURES. Never throws.
 */
export function scheduleAutoRefresh(): void {
  try {
    if (process.env.SPOOLROOM_CATALOG_AUTO === "0") return;
    if (globalForRefresh.__spoolroomCatalogAutoScheduled) return;
    globalForRefresh.__spoolroomCatalogAutoScheduled = true;
    const configured = Number(process.env.SPOOLROOM_CATALOG_AUTO_DELAY_MS);
    const delay = Number.isFinite(configured) && configured >= 0 ? configured : AUTO_REFRESH_DELAY_MS;
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const { getDb } = await import("@/db/client");
          const db = getDb();
          if (!needsAutoRefresh(db)) return;
          if (autoRefreshBackingOff(db)) {
            console.warn("[catalog] the last automatic refresh never finished; skipping it for a day (Update now still works)");
            return;
          }
          if (isCatalogRefreshRunning()) return;
          for (const s of CATALOG_SOURCES) markSourceError(db, s, AUTO_REFRESH_MARKER);
          const r = await refreshCatalogs(db, { force: true });
          if (r.errors.length) console.error(`[catalog] automatic refresh incomplete (${r.errors.length} source error(s))`);
        } catch (e) {
          console.error(`[catalog] automatic refresh failed: ${describeUnexpectedError(e)}`);
        }
      })();
    }, delay);
    timer.unref?.();
  } catch (e) {
    console.error(`[catalog] could not schedule the automatic refresh: ${describeUnexpectedError(e)}`);
  }
}
