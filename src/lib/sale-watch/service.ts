/**
 * Sale alerts for staples (server-only): which products are watched, reading their store pages,
 * recording what changed, and what the screens show.
 *
 * - Watched: every non-archived product with a staple rule, and the product each any-brand staple
 *   suggests (bought most recently), with an https store link. Sample-data products never.
 * - One check per product a day (the worker in worker.ts, one product per tick), "Check now" once
 *   per product per 10 minutes. Every request goes through the pictures' guarded fetcher (https/443,
 *   public addresses checked in the socket lookup, manual redirects, timeouts, byte caps) and its
 *   one-at-a-time queue, with this feature's own gap (5 s) and user agent ("SPOOLROOM/<version>
 *   (price watch ...)"). One store page serves every product on it for 30 minutes (Bambu's store has
 *   one page per filament line), failures included, so siblings never re-ask a failing page.
 * - Errors back off (1 h, 6 h, then daily); a 429 or 403 leaves the whole store alone for a day.
 * - A page that answers without a price SPOOLROOM can trust is "Can't watch this store" with the
 *   reason (readers.ts). Nothing is ever guessed.
 * - Notices are made here (the reading is stored first, so a crash never repeats one) and sent by
 *   the alerts delivery queue (deliverSaleNotice, route group "sale", per-person sale_push_off).
 */
import "server-only";
import { and, asc, desc, eq, gte, inArray, isNotNull, lte, ne, notInArray } from "drizzle-orm";
import { brands, products, purchases, reorderRules, spools } from "@/db/schema/inventory";
import { salePriceHistory, saleWatches, type SaleWatchRow, type SaleWatchStatus } from "@/db/schema/sale-watch";
import { getPushOff, pushOnFor, setPushFor, type PushOff } from "@/lib/alerts/push-choice";
import type { DbLike } from "@/lib/inventory/db";
import { productLabel } from "@/lib/inventory/product-search";
import { getSettings } from "@/lib/inventory/settings";
import { listStapleGroups } from "@/lib/inventory/staple-groups";
import { checkFetchUrl, PictureUrlError } from "@/lib/pictures/address";
import { fixtureFetcher, fixturesDirFor, networkFetcher, networkTurn, PictureFetchError, type PictureFetcher } from "@/lib/pictures/net";
import { looksLikeShopify, shopifyProductJsUrl, variantRefFromUrl } from "@/lib/pictures/resolve";
import { SPOOLROOM_VERSION } from "@/lib/printer-sync/cloud-http";
import { getSampleManifest } from "@/lib/sample-data/service";
import {
  applyReading,
  BLOCKED_FOR_MS,
  buildSaleNotice,
  HISTORY_CAP,
  isBlockingStatus,
  isOnSale,
  manualWaitMinutes,
  nextCheckAfter,
  SALE_PUSH_OFF_KEY,
  type SaleChange,
  type SaleNotice,
} from "./logic";
import { offersFromHtml, offersFromShopify, pageCurrency, pickOffer, readingOf, type Offer, type PriceReading, type ReadHints } from "./readers";

export const SALE_USER_AGENT = `SPOOLROOM/${SPOOLROOM_VERSION} (price watch; personal filament inventory; one request at a time)`;
export const PAGE_MAX_BYTES = 8 * 1024 * 1024;
export const JSON_MAX_BYTES = 2 * 1024 * 1024;
export const DEFAULT_SALE_GAP_MS = 5_000;
/** One store page (or product JSON) answers every product on it for this long, failures included. */
export const PAGE_CACHE_MS = 30 * 60_000;
export { SALE_PUSH_OFF_KEY };

type Env = Record<string, string | undefined>;

export interface SaleDeps {
  fetcher: PictureFetcher;
  /** Pause between two requests (0 in tests and fixture mode). */
  gapMs: number;
  now: () => number;
  /** Fixture mode: links are answered from local files; made-up .test hosts are allowed. */
  fixtures: boolean;
  /** How long one store page answers for every product on it (0 in fixture mode: e2e swaps pages). */
  cacheMs: number;
}

/** The fixture folder (SPOOLROOM_SALE_FIXTURES) when set and allowed, else null. */
export function saleFixturesDir(env: Env = process.env, warn?: (m: string) => void): string | null {
  return fixturesDirFor("SPOOLROOM_SALE_FIXTURES", "sale-watch", env, warn);
}

export function defaultSaleDeps(env: Env = process.env): SaleDeps {
  const dir = saleFixturesDir(env);
  const raw = env.SPOOLROOM_SALE_GAP_MS?.trim();
  const gap = raw ? Number(raw) : NaN;
  return {
    fetcher: dir ? fixtureFetcher(dir) : networkFetcher,
    fixtures: dir !== null,
    gapMs: Number.isFinite(gap) && gap >= 0 ? gap : dir ? 0 : DEFAULT_SALE_GAP_MS,
    cacheMs: dir ? 0 : PAGE_CACHE_MS,
    now: Date.now,
  };
}

export function saleAutoEnabled(env: Env = process.env): boolean {
  return env.SPOOLROOM_SALE_AUTO !== "0";
}

// ---------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------

export const NO_LINK_TEXT = "Add a store link to watch the price.";

/** Why a store link can't be watched, or null when it can. */
export function linkProblem(raw: string | null | undefined, fixtures: boolean): string | null {
  const url = (raw ?? "").trim();
  if (!url) return NO_LINK_TEXT;
  if (!url.startsWith("https://")) return "Only https:// store links can be watched.";
  if (fixtures) return null;
  try {
    checkFetchUrl(url);
    return null;
  } catch (e) {
    return e instanceof PictureUrlError ? e.message : "That store link can't be watched.";
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/**
 * The address actually fetched: the link without its #fragment, and without the variant id on a
 * `/products/<handle>` page or Bambu's store (the page lists every variant either way), so one
 * request serves every color of a line.
 */
export function pageFetchUrl(link: string): string {
  try {
    const u = new URL(link);
    u.hash = "";
    if (/\/products\/[^/]+\/?$/i.test(u.pathname) || u.hostname.toLowerCase() === "us.store.bambulab.com") {
      u.searchParams.delete("variant");
      u.searchParams.delete("id");
    }
    return u.toString();
  } catch {
    return link;
  }
}

// ---------------------------------------------------------------------------
// Which products are watched
// ---------------------------------------------------------------------------

function sampleProductIds(db: DbLike): Set<number> {
  return new Set(getSampleManifest(db)?.ids.products ?? []);
}

/** Product ids to watch: staples, and the product each any-brand staple suggests (sample data never). */
export function watchedProductIds(db: DbLike, now: number): Set<number> {
  const sample = sampleProductIds(db);
  const out = new Set<number>();
  for (const r of db
    .select({ id: products.id, archivedAt: products.archivedAt })
    .from(reorderRules)
    .innerJoin(products, eq(reorderRules.productId, products.id))
    .where(eq(reorderRules.staple, true))
    .all()) {
    if (r.archivedAt === null && !sample.has(r.id)) out.add(r.id);
  }
  for (const g of listStapleGroups(db, now)) {
    const id = g.suggested?.productId;
    if (id !== undefined && !sample.has(id)) out.add(id);
  }
  return out;
}

function resetRowFor(storeUrl: string, now: number) {
  return {
    pageUrl: storeUrl,
    host: hostOf(storeUrl),
    status: "pending" as SaleWatchStatus,
    reader: null,
    variantRef: null,
    priceCents: null,
    currency: null,
    available: null,
    saleFromCents: null,
    saleAt: null,
    lowestCents: null,
    lowestAt: null,
    readAt: null,
    checkedAt: null,
    nextCheckAt: now,
    attempts: 0,
    lastError: null,
    updatedAt: now,
  };
}

/** Creates the product's watch row, or starts a new baseline when its store link changed. */
function ensureRow(db: DbLike, productId: number, storeUrl: string, now: number): SaleWatchRow {
  const row = db.select().from(saleWatches).where(eq(saleWatches.productId, productId)).get();
  if (row && row.pageUrl === storeUrl) return row;
  if (row) {
    db.delete(salePriceHistory).where(eq(salePriceHistory.productId, productId)).run();
    db.update(saleWatches).set(resetRowFor(storeUrl, now)).where(eq(saleWatches.id, row.id)).run();
  } else {
    db.insert(saleWatches).values({ productId, ...resetRowFor(storeUrl, now), createdAt: now }).run();
  }
  return db.select().from(saleWatches).where(eq(saleWatches.productId, productId)).get()!;
}

function dropRows(db: DbLike, productIds: readonly number[]): void {
  if (productIds.length === 0) return;
  db.delete(salePriceHistory).where(inArray(salePriceHistory.productId, [...productIds])).run();
  db.delete(saleWatches).where(inArray(saleWatches.productId, [...productIds])).run();
}

/**
 * Brings the watch rows in line with what is watched now: a row (due at once) for every watched
 * product with a usable link, a fresh baseline for a changed link, and no row (nor history) for
 * anything else. Cheap; the worker runs it every 10 minutes.
 */
export function syncWatches(db: DbLike, now: number, fixtures: boolean): { watched: number; removed: number } {
  const ids = watchedProductIds(db, now);
  return db.transaction((tx) => {
    const keep: number[] = [];
    if (ids.size > 0) {
      for (const p of tx
        .select({ id: products.id, storeUrl: products.storeUrl })
        .from(products)
        .where(inArray(products.id, [...ids]))
        .all()) {
        if (linkProblem(p.storeUrl, fixtures) !== null) continue;
        ensureRow(tx, p.id, p.storeUrl!.trim(), now);
        keep.push(p.id);
      }
    }
    const stale = tx
      .select({ productId: saleWatches.productId })
      .from(saleWatches)
      .where(keep.length ? notInArray(saleWatches.productId, keep) : undefined)
      .all()
      .map((r) => r.productId);
    dropRows(tx, stale);
    return { watched: keep.length, removed: stale.length };
  });
}

/** The watch row whose check is due first, if any. */
export function nextDueWatch(db: DbLike, now: number): SaleWatchRow | undefined {
  return db.select().from(saleWatches).where(lte(saleWatches.nextCheckAt, now)).orderBy(asc(saleWatches.nextCheckAt), asc(saleWatches.id)).get();
}

// ---------------------------------------------------------------------------
// Reading a store
// ---------------------------------------------------------------------------

interface PageFacts {
  url: string;
  html: boolean;
  offers: Offer[];
  currency: string | null;
  /** `/products/<handle>.js` when the page is a Shopify store's product page. */
  shopifyJsUrl: string | null;
}

type Cached<T> = { at: number; value: T } | { at: number; error: PictureFetchError };

const caches = globalThis as unknown as {
  __spoolroomSalePages?: Map<string, Cached<PageFacts>>;
  __spoolroomSaleJson?: Map<string, Cached<unknown>>;
  __spoolroomSaleInFlight?: Set<number>;
};

function cacheOf<T>(key: "__spoolroomSalePages" | "__spoolroomSaleJson"): Map<string, Cached<T>> {
  caches[key] ??= new Map();
  return caches[key] as Map<string, Cached<T>>;
}

function inFlight(): Set<number> {
  caches.__spoolroomSaleInFlight ??= new Set();
  return caches.__spoolroomSaleInFlight;
}

/** Test hook. */
export function clearSaleCachesForTests(): void {
  caches.__spoolroomSalePages = undefined;
  caches.__spoolroomSaleJson = undefined;
  caches.__spoolroomSaleInFlight = undefined;
}

function asFetchError(e: unknown): PictureFetchError {
  return e instanceof PictureFetchError ? e : new PictureFetchError("Couldn't read the store page.");
}

async function cached<T>(
  key: "__spoolroomSalePages" | "__spoolroomSaleJson",
  url: string,
  deps: SaleDeps,
  load: () => Promise<T>,
): Promise<T> {
  const map = cacheOf<T>(key);
  const hit = map.get(url);
  if (hit && deps.now() - hit.at < deps.cacheMs) {
    if ("error" in hit) throw hit.error;
    return hit.value;
  }
  try {
    const value = await load();
    map.set(url, { at: deps.now(), value });
    return value;
  } catch (e) {
    const error = asFetchError(e);
    map.set(url, { at: deps.now(), error });
    throw error;
  } finally {
    if (map.size > 16) map.delete(map.keys().next().value!);
  }
}

function fetchOnce(deps: SaleDeps, url: string, accept: string, maxBytes: number) {
  return networkTurn(deps.gapMs, () => deps.fetcher(url, { accept, maxBytes, userAgent: SALE_USER_AGENT }));
}

async function pageFacts(deps: SaleDeps, url: string): Promise<PageFacts> {
  return cached("__spoolroomSalePages", url, deps, async () => {
    const res = await fetchOnce(deps, url, "text/html,application/xhtml+xml;q=0.9", PAGE_MAX_BYTES);
    if (!/html|xml/.test(res.contentType)) return { url: res.url, html: false, offers: [], currency: null, shopifyJsUrl: null };
    const html = res.body.toString("utf8");
    const offers = offersFromHtml(html);
    return {
      url: res.url,
      html: true,
      offers,
      currency: pageCurrency(html, offers),
      shopifyJsUrl: looksLikeShopify(html, res.headers) ? shopifyProductJsUrl(res.url) : null,
    };
  });
}

async function productJson(deps: SaleDeps, url: string): Promise<unknown> {
  return cached("__spoolroomSaleJson", url, deps, async () => {
    const res = await fetchOnce(deps, url, "application/json,text/javascript;q=0.9", JSON_MAX_BYTES);
    try {
      return JSON.parse(res.body.toString("utf8")) as unknown;
    } catch {
      return null;
    }
  });
}

export type StoreRead = { ok: true; reading: PriceReading } | { ok: false; reason: string };

/**
 * Reads one product's price from its store link: the page (JSON-LD, currency, "is this Shopify?"),
 * then for a Shopify product page its `.js` product JSON. Throws PictureFetchError on a network or
 * HTTP error (its status tells a 429 / 403 apart).
 */
export async function readStore(deps: SaleDeps, link: string, hints: ReadHints): Promise<StoreRead> {
  const page = await pageFacts(deps, pageFetchUrl(link));
  if (!page.html) return { ok: false, reason: "The store link isn't a web page." };
  let shopifyReason: string | null = null;
  if (page.shopifyJsUrl) {
    try {
      const json = await productJson(deps, page.shopifyJsUrl);
      const pick = pickOffer(offersFromShopify(json, page.currency), hints);
      if (pick.ok) return { ok: true, reading: readingOf(pick.offer, "shopify", hints) };
      shopifyReason = pick.reason;
    } catch (e) {
      if (e instanceof PictureFetchError && isBlockingStatus(e.status)) throw e;
      // the page's own JSON-LD may still answer
    }
  }
  const pick = pickOffer(page.offers, hints);
  if (pick.ok) return { ok: true, reading: readingOf(pick.offer, "jsonld", hints) };
  return { ok: false, reason: shopifyReason ?? pick.reason };
}

// ---------------------------------------------------------------------------
// One check
// ---------------------------------------------------------------------------

export type CheckResult =
  | { outcome: "ok"; notice: SaleNotice | null; changed: boolean; change: SaleChange }
  | { outcome: "unreadable" | "error" | "blocked"; notice: null; reason: string }
  | { outcome: "skipped"; notice: null };

function trim(s: string): string {
  return s.slice(0, 300);
}

/** The store's block on this host, if one of its watches answered 429 / 403 in the last day. */
function hostBlockedUntil(db: DbLike, host: string, now: number): number | null {
  const row = db
    .select({ checkedAt: saleWatches.checkedAt })
    .from(saleWatches)
    .where(and(eq(saleWatches.host, host), eq(saleWatches.status, "blocked"), gte(saleWatches.checkedAt, now - BLOCKED_FOR_MS)))
    .orderBy(desc(saleWatches.checkedAt))
    .get();
  return row?.checkedAt != null ? row.checkedAt + BLOCKED_FOR_MS : null;
}

/** What was paid for the newest priced spool of the product (its purchase's currency, else the app's). */
export function lastPaidFor(db: DbLike, productId: number): { cents: number; currency: string; at: number } | null {
  const rows = db
    .select({
      id: spools.id,
      cents: spools.pricePaidCents,
      orderedAt: spools.orderedAt,
      receivedAt: spools.receivedAt,
      createdAt: spools.createdAt,
      purchaseOrderedAt: purchases.orderedAt,
      currency: purchases.currency,
    })
    .from(spools)
    .leftJoin(purchases, eq(spools.purchaseId, purchases.id))
    .where(and(eq(spools.productId, productId), isNotNull(spools.pricePaidCents)))
    .all();
  if (rows.length === 0) return null;
  const dated = rows.map((r) => ({ ...r, at: (r.purchaseOrderedAt ?? r.orderedAt ?? r.receivedAt ?? r.createdAt).getTime() }));
  dated.sort((a, b) => b.at - a.at || b.id - a.id);
  const top = dated[0];
  return { cents: top.cents!, currency: top.currency ?? getSettings(db).currency, at: top.at };
}

function productFor(db: DbLike, productId: number) {
  return db
    .select({
      id: products.id,
      storeUrl: products.storeUrl,
      archivedAt: products.archivedAt,
      code: products.bambuColorCode,
      colorName: products.colorName,
      format: products.format,
      line: products.line,
      material: products.material,
      brandName: brands.name,
    })
    .from(products)
    .innerJoin(brands, eq(products.brandId, brands.id))
    .where(eq(products.id, productId))
    .get();
}

function recordFailure(db: DbLike, row: SaleWatchRow, outcome: "unreadable" | "error" | "blocked", reason: string, now: number): void {
  const attempts = outcome === "error" ? row.attempts + 1 : 0;
  db.update(saleWatches)
    .set({ status: outcome, attempts, lastError: trim(reason), checkedAt: now, nextCheckAt: nextCheckAfter(outcome, attempts, now), updatedAt: now })
    .where(eq(saleWatches.id, row.id))
    .run();
}

/**
 * Checks one watched product now. Never throws: the row records what happened. Returns the notice
 * to send (a drop or back in stock), already recorded so it can never be sent twice.
 */
export async function checkWatch(db: DbLike, productId: number, deps: SaleDeps, opts: { manual?: boolean } = {}): Promise<CheckResult> {
  const busy = inFlight();
  if (busy.has(productId)) return { outcome: "skipped", notice: null };
  busy.add(productId);
  try {
    const now = deps.now();
    const p = productFor(db, productId);
    const existing = db.select().from(saleWatches).where(eq(saleWatches.productId, productId)).get();
    if (!p || !existing || p.archivedAt !== null || linkProblem(p.storeUrl, deps.fixtures) !== null) return { outcome: "skipped", notice: null };
    const row = ensureRow(db, productId, p.storeUrl!.trim(), now);
    if (opts.manual) db.update(saleWatches).set({ manualAt: now }).where(eq(saleWatches.id, row.id)).run();

    const blockedUntil = hostBlockedUntil(db, row.host, now);
    if (blockedUntil !== null) {
      const reason = `${row.host} asked SPOOLROOM to slow down, so the store is left alone for a day.`;
      db.update(saleWatches)
        .set({ status: "blocked", lastError: reason, nextCheckAt: blockedUntil, updatedAt: now })
        .where(eq(saleWatches.id, row.id))
        .run();
      return { outcome: "blocked", notice: null, reason };
    }

    const hints: ReadHints = { variantRef: variantRefFromUrl(row.pageUrl), bambuCode: p.code, colorName: p.colorName, format: p.format };
    let read: StoreRead;
    try {
      read = await readStore(deps, row.pageUrl, hints);
    } catch (e) {
      const err = asFetchError(e);
      const outcome = isBlockingStatus(err.status) ? "blocked" : "error";
      const reason = outcome === "blocked" ? `${row.host} answered HTTP ${err.status} (asked SPOOLROOM to stop), so the store is left alone for a day.` : err.message;
      const current = db.select().from(saleWatches).where(eq(saleWatches.id, row.id)).get();
      if (current && current.pageUrl === row.pageUrl) recordFailure(db, current, outcome, reason, deps.now());
      return { outcome, notice: null, reason };
    }

    const at = deps.now();
    return db.transaction((tx): CheckResult => {
      const current = tx.select().from(saleWatches).where(eq(saleWatches.id, row.id)).get();
      if (!current || current.pageUrl !== row.pageUrl) return { outcome: "skipped", notice: null }; // the link changed meanwhile
      if (!read.ok) {
        recordFailure(tx, current, "unreadable", read.reason, at);
        return { outcome: "unreadable", notice: null, reason: read.reason };
      }
      const r = read.reading;
      // Another variant than last time (the page changed which one the link names): a new baseline.
      const sameVariant = current.variantRef === null || current.variantRef === r.variantRef;
      const prev = sameVariant
        ? current
        : { ...current, priceCents: null, currency: null, available: null, saleFromCents: null, saleAt: null, lowestCents: null, lowestAt: null };
      const applied = applyReading(prev, r, at);
      tx.update(saleWatches)
        .set({
          ...applied.next,
          status: "ok",
          reader: r.reader,
          variantRef: r.variantRef,
          readAt: at,
          checkedAt: at,
          nextCheckAt: nextCheckAfter("ok", 0, at),
          attempts: 0,
          lastError: null,
          updatedAt: at,
        })
        .where(eq(saleWatches.id, current.id))
        .run();
      if (applied.changed) {
        tx.insert(salePriceHistory).values({ productId, priceCents: r.priceCents, currency: r.currency, available: r.available, at }).run();
        const old = tx
          .select({ id: salePriceHistory.id })
          .from(salePriceHistory)
          .where(eq(salePriceHistory.productId, productId))
          .orderBy(desc(salePriceHistory.at), desc(salePriceHistory.id))
          .offset(HISTORY_CAP)
          .limit(1000)
          .all();
        if (old.length) tx.delete(salePriceHistory).where(inArray(salePriceHistory.id, old.map((o) => o.id))).run();
      }
      let notice: SaleNotice | null = null;
      if (applied.change === "drop" || applied.change === "back" || applied.change === "drop_back") {
        if (!sampleProductIds(tx).has(productId)) {
          const paid = lastPaidFor(tx, productId);
          notice = buildSaleNotice({
            productId,
            label: productLabel({ brandName: p.brandName, line: p.line, material: p.material, colorName: p.colorName }),
            change: applied.change,
            priceCents: r.priceCents,
            currency: r.currency,
            wasCents: applied.wasCents,
            lowestCents: applied.next.lowestCents,
            lastPaid: paid ? { cents: paid.cents, currency: paid.currency } : null,
            host: current.host,
          });
        }
      }
      return { outcome: "ok", notice, changed: applied.changed, change: applied.change };
    });
  } catch (e) {
    console.error(`[sale-watch] check of product ${productId} failed: ${e instanceof Error ? e.message : "unknown error"}`);
    try {
      // A bug must not make this row due on every tick.
      const later = deps.now() + 3600_000;
      db.update(saleWatches).set({ nextCheckAt: later, updatedAt: deps.now() }).where(eq(saleWatches.productId, productId)).run();
    } catch {
      // nothing more to do
    }
    return { outcome: "skipped", notice: null };
  } finally {
    busy.delete(productId);
  }
}

// ---------------------------------------------------------------------------
// "Check now"
// ---------------------------------------------------------------------------

export type CheckNowResult =
  | { kind: "checked"; result: CheckResult }
  | { kind: "too_soon"; minutes: number }
  | { kind: "not_watched"; reason: string };

/** "Check now" on the product page: one check right away, at most once per product per 10 minutes. */
export async function checkPriceNow(db: DbLike, productId: number, deps: SaleDeps): Promise<CheckNowResult> {
  const now = deps.now();
  const p = productFor(db, productId);
  if (!p) return { kind: "not_watched", reason: "That product doesn't exist anymore." };
  if (sampleProductIds(db).has(productId)) return { kind: "not_watched", reason: "Sample products aren't watched." };
  if (p.archivedAt !== null) return { kind: "not_watched", reason: "Archived products aren't watched." };
  if (!watchedProductIds(db, now).has(productId)) return { kind: "not_watched", reason: "Only staples are watched. Mark this product as a staple first." };
  const problem = linkProblem(p.storeUrl, deps.fixtures);
  if (problem) return { kind: "not_watched", reason: problem };
  const row = ensureRow(db, productId, p.storeUrl!.trim(), now);
  const wait = manualWaitMinutes(row.manualAt, now);
  if (wait > 0) return { kind: "too_soon", minutes: wait };
  return { kind: "checked", result: await checkWatch(db, productId, deps, { manual: true }) };
}

// ---------------------------------------------------------------------------
// Screens
// ---------------------------------------------------------------------------

export interface PricePoint {
  priceCents: number;
  currency: string;
  available: boolean | null;
  at: number;
}

export type PriceWatchView =
  | { state: "sample" | "archived" | "not_watched" }
  | { state: "no_link"; reason: string }
  | {
      state: "watched";
      status: SaleWatchStatus;
      host: string;
      priceCents: number | null;
      currency: string | null;
      available: boolean | null;
      onSale: boolean;
      saleFromCents: number | null;
      lowestCents: number | null;
      lowestAt: number | null;
      lastPaid: { cents: number; currency: string; at: number } | null;
      readAt: number | null;
      checkedAt: number | null;
      nextCheckAt: number | null;
      lastError: string | null;
      /** Minutes until "Check now" works again (0 = now). */
      manualWait: number;
      history: PricePoint[];
    };

/** The product page's Price watch card. `watched`: a staple, or the product an any-brand staple suggests. */
export function priceWatchView(
  db: DbLike,
  product: { id: number; storeUrl: string | null; archived: boolean },
  ctx: { watched: boolean; fixtures: boolean },
  now: number,
): PriceWatchView {
  if (sampleProductIds(db).has(product.id)) return { state: "sample" };
  if (product.archived) return { state: "archived" };
  if (!ctx.watched) return { state: "not_watched" };
  const problem = linkProblem(product.storeUrl, ctx.fixtures);
  if (problem) return { state: "no_link", reason: problem };
  const row = db.select().from(saleWatches).where(eq(saleWatches.productId, product.id)).get();
  const current = row && row.pageUrl === product.storeUrl!.trim() ? row : null;
  const history = current
    ? db
        .select({ priceCents: salePriceHistory.priceCents, currency: salePriceHistory.currency, available: salePriceHistory.available, at: salePriceHistory.at })
        .from(salePriceHistory)
        .where(eq(salePriceHistory.productId, product.id))
        .orderBy(desc(salePriceHistory.at), desc(salePriceHistory.id))
        .limit(10)
        .all()
    : [];
  return {
    state: "watched",
    status: current?.status ?? "pending",
    host: current?.host ?? hostOf(product.storeUrl!),
    priceCents: current?.priceCents ?? null,
    currency: current?.currency ?? null,
    available: current?.available ?? null,
    onSale: current ? isOnSale(current, now) : false,
    saleFromCents: current?.saleFromCents ?? null,
    lowestCents: current?.lowestCents ?? null,
    lowestAt: current?.lowestAt ?? null,
    lastPaid: lastPaidFor(db, product.id),
    readAt: current?.readAt ?? null,
    checkedAt: current?.checkedAt ?? null,
    nextCheckAt: current?.nextCheckAt ?? null,
    lastError: current?.lastError ?? null,
    manualWait: manualWaitMinutes(current?.manualAt ?? null, now),
    history,
  };
}

/** The product page's card: the view at this moment (and that moment, for "checked 5 min ago"). */
export function productPriceWatch(
  db: DbLike,
  product: { id: number; storeUrl: string | null; archived: boolean },
  watched: boolean,
): { view: PriceWatchView; now: number } {
  const now = Date.now();
  return { view: priceWatchView(db, product, { watched, fixtures: saleFixturesDir() !== null }, now), now };
}

/** Products whose latest reading is a drop that still holds (one query; Home's Staples card). */
export function onSaleProductIds(db: DbLike, now: number): Set<number> {
  const rows = db
    .select({
      productId: saleWatches.productId,
      status: saleWatches.status,
      priceCents: saleWatches.priceCents,
      saleFromCents: saleWatches.saleFromCents,
      available: saleWatches.available,
      readAt: saleWatches.readAt,
    })
    .from(saleWatches)
    .where(and(isNotNull(saleWatches.saleFromCents), ne(saleWatches.status, "unreadable")))
    .all();
  return new Set(rows.filter((r) => isOnSale(r, now)).map((r) => r.productId));
}

/**
 * The store price of every watched product whose page was read, with the one before the drop while
 * it is on sale (one query; the shopping list). `pageUrl` is the link it was read from.
 */
export function storePrices(db: DbLike, now: number): Map<number, { pageUrl: string; cents: number; currency: string; wasCents: number | null }> {
  const rows = db
    .select()
    .from(saleWatches)
    .where(and(isNotNull(saleWatches.priceCents), isNotNull(saleWatches.currency), isNotNull(saleWatches.readAt), ne(saleWatches.status, "unreadable")))
    .all();
  return new Map(
    rows.map((r) => [r.productId, { pageUrl: r.pageUrl, cents: r.priceCents!, currency: r.currency!, wasCents: isOnSale(r, now) ? r.saleFromCents : null }]),
  );
}

// ---------------------------------------------------------------------------
// Each person's own choice (push devices are per person)
// ---------------------------------------------------------------------------

export function getSalePushOff(db: DbLike): PushOff {
  return getPushOff(db, SALE_PUSH_OFF_KEY);
}

/** True when this person (member id, null = the owner) gets sale pushes on their devices. */
export function salePushOnFor(db: DbLike, memberId: number | null): boolean {
  return pushOnFor(db, SALE_PUSH_OFF_KEY, memberId);
}

/** One person's own switch (the caller passes actorMemberId of the signed-in person). */
export function setSalePushFor(db: DbLike, memberId: number | null, on: boolean): void {
  setPushFor(db, SALE_PUSH_OFF_KEY, memberId, on);
}
