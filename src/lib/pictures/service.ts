/**
 * Pictures for products, hotends and build plates (server-only).
 *
 * Which picture shows (the owner, 2026-12-12): the owner's own (upload or pasted link) > the official one
 * from the store page > the drawing made in code (src/components/pictures/drawn.tsx). A spool
 * shows its product's picture; an accessory picked from the catalog shows the catalog row's
 * official picture unless it has its own.
 *
 * Official pictures are never fetched while a page renders: `backfillOfficial` queues them
 * (products with an https store URL, catalog rows) and the background worker (worker.ts) fetches
 * one at a time, politely spaced, with retries and backoff; "Find picture" runs one at once.
 * All network work goes through one queue (`networkTurn`), at most one request in flight and a
 * gap between requests.
 */
import "server-only";
import { and, eq, inArray, isNotNull, isNull, like, lte, or } from "drizzle-orm";
import { accessories } from "@/db/schema/accessories";
import { products } from "@/db/schema/inventory";
import { accessoryCatalogItems, itemPictures, type ItemPictureRow, type PictureSource } from "@/db/schema/pictures";
import type { DbLike } from "@/lib/inventory/db";
import { InventoryError } from "@/lib/inventory/errors";
import { checkFetchUrl, PictureUrlError } from "./address";
import { copyPictureFiles, deletePictureFiles, fileKeyFor, hasPictureFiles, writePictureFiles } from "./files";
import { isAllowedImageType, PICTURE_MAX_BYTES, PictureImageError, processPicture } from "./image";
import { defaultFetcher, PictureFetchError, type FetchedBody, type PictureFetcher } from "./net";
import {
  imageFromShopifyProduct,
  looksLikeShopify,
  resolveFromHtml,
  shopifyProductJsUrl,
  variantRefFromUrl,
  type ResolvedImage,
  type VariantHints,
} from "./resolve";
import type { PictureDetails, PictureRef, PictureSlotState, PictureSubject } from "./types";

export const PAGE_MAX_BYTES = 8 * 1024 * 1024;
export const JSON_MAX_BYTES = 2 * 1024 * 1024;
/** Retry delays after a failed official fetch; past the last one the row is marked failed. */
export const RETRY_DELAYS_MS = [60_000, 10 * 60_000, 60 * 60_000, 6 * 60 * 60_000] as const;
export const DEFAULT_GAP_MS = 3_000;

export interface PictureDeps {
  fetcher: PictureFetcher;
  /** Pause between two network requests (0 in tests and fixture mode). */
  gapMs: number;
  now: () => number;
  /** Fixture mode (e2e): made-up .test hosts are answered from local files, never the network. */
  fixtures?: boolean;
}

export function defaultPictureDeps(): PictureDeps {
  const { fetcher, fixtures } = defaultFetcher();
  const gap = Number(process.env.SPOOLROOM_IMAGES_GAP_MS);
  return { fetcher, fixtures, gapMs: Number.isFinite(gap) && gap >= 0 ? gap : fixtures ? 0 : DEFAULT_GAP_MS, now: Date.now };
}

// ---------------------------------------------------------------------------
// One network request at a time, spaced out
// ---------------------------------------------------------------------------

const net = globalThis as unknown as { __spoolroomPictureQueue?: { tail: Promise<unknown>; lastAt: number } };

function queueState() {
  net.__spoolroomPictureQueue ??= { tail: Promise.resolve(), lastAt: 0 };
  return net.__spoolroomPictureQueue;
}

/** Runs `fn` after every earlier network turn, at least `gapMs` after the previous one. */
async function networkTurn<T>(gapMs: number, fn: () => Promise<T>): Promise<T> {
  const q = queueState();
  const run = q.tail.then(async () => {
    const wait = q.lastAt + gapMs - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    try {
      return await fn();
    } finally {
      q.lastAt = Date.now();
    }
  });
  q.tail = run.catch(() => undefined);
  return run;
}

/** Short-lived page cache: one store page serves many catalog variants. */
const pageCache = new Map<string, { at: number; res: FetchedBody }>();
const PAGE_CACHE_MS = 10 * 60_000;

async function fetchCached(deps: PictureDeps, url: string, accept: string, maxBytes: number): Promise<FetchedBody> {
  const hit = pageCache.get(url);
  if (hit && deps.now() - hit.at < PAGE_CACHE_MS) return hit.res;
  const res = await networkTurn(deps.gapMs, () => deps.fetcher(url, { accept, maxBytes }));
  pageCache.set(url, { at: deps.now(), res });
  if (pageCache.size > 24) pageCache.delete(pageCache.keys().next().value!);
  return res;
}

/** Test hook. */
export function clearPictureCachesForTests(): void {
  pageCache.clear();
  net.__spoolroomPictureQueue = undefined;
}

// ---------------------------------------------------------------------------
// Subjects
// ---------------------------------------------------------------------------

function subjectWhere(s: PictureSubject) {
  if (s.kind === "product") return eq(itemPictures.productId, s.id);
  if (s.kind === "accessory") return eq(itemPictures.accessoryId, s.id);
  return eq(itemPictures.catalogRef, s.ref);
}

function subjectColumns(s: PictureSubject) {
  return s.kind === "product" ? { productId: s.id } : s.kind === "accessory" ? { accessoryId: s.id } : { catalogRef: s.ref };
}

function slot(db: DbLike, s: PictureSubject, source: PictureSource): ItemPictureRow | undefined {
  return db.select().from(itemPictures).where(and(subjectWhere(s), eq(itemPictures.source, source))).get();
}

function requireSubject(db: DbLike, s: PictureSubject): void {
  const found =
    s.kind === "product"
      ? db.select({ id: products.id }).from(products).where(eq(products.id, s.id)).get()
      : s.kind === "accessory"
        ? db.select({ id: accessories.id }).from(accessories).where(eq(accessories.id, s.id)).get()
        : db.select({ id: accessoryCatalogItems.id }).from(accessoryCatalogItems).where(eq(accessoryCatalogItems.ref, s.ref)).get();
  if (!found) throw new InventoryError("not_found", "That item doesn't exist anymore.");
}

/** Where an official picture for this subject comes from, with the hints that pick the variant. */
function officialSource(db: DbLike, s: PictureSubject): { subject: PictureSubject; pageUrl: string; hints: VariantHints } | null {
  if (s.kind === "product") {
    const p = db
      .select({ storeUrl: products.storeUrl, code: products.bambuColorCode, color: products.colorName, format: products.format })
      .from(products)
      .where(eq(products.id, s.id))
      .get();
    if (!p?.storeUrl || !p.storeUrl.startsWith("https://")) return null;
    return { subject: s, pageUrl: p.storeUrl, hints: { variantRef: variantRefFromUrl(p.storeUrl), bambuCode: p.code, colorName: p.color, format: p.format } };
  }
  if (s.kind === "accessory") {
    const a = db.select({ ref: accessories.catalogRef }).from(accessories).where(eq(accessories.id, s.id)).get();
    return a?.ref ? officialSource(db, { kind: "catalog", ref: a.ref }) : null;
  }
  const c = db
    .select({ url: accessoryCatalogItems.sourceUrl, variantRef: accessoryCatalogItems.variantRef })
    .from(accessoryCatalogItems)
    .where(eq(accessoryCatalogItems.ref, s.ref))
    .get();
  return c ? { subject: s, pageUrl: c.url, hints: { variantRef: c.variantRef ?? variantRefFromUrl(c.url) } } : null;
}

function hintsForRow(db: DbLike, row: ItemPictureRow): VariantHints {
  const s: PictureSubject | null = row.productId ? { kind: "product", id: row.productId } : row.catalogRef ? { kind: "catalog", ref: row.catalogRef } : null;
  const src = s ? officialSource(db, s) : null;
  return src && src.pageUrl === row.pageUrl ? src.hints : { variantRef: variantRefFromUrl(row.pageUrl) };
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

/** Deletes a key's files in `source`'s folder once no row of that source uses it. */
function releaseFiles(db: DbLike, source: PictureSource, key: string | null): void {
  if (!key) return;
  const used = db
    .select({ id: itemPictures.id })
    .from(itemPictures)
    .where(and(eq(itemPictures.source, source), eq(itemPictures.fileKey, key)))
    .get();
  if (!used) deletePictureFiles(source, key);
}

function trimError(e: unknown): string {
  const msg =
    e instanceof PictureFetchError || e instanceof PictureImageError || e instanceof PictureUrlError || e instanceof InventoryError
      ? e.message
      : "Something went wrong fetching the picture.";
  return msg.slice(0, 300);
}

async function downloadImage(deps: PictureDeps, imageUrl: string): Promise<{ bytes: Buffer; contentType: string }> {
  const res = await networkTurn(deps.gapMs, () =>
    deps.fetcher(imageUrl, { accept: "image/avif,image/webp,image/png,image/jpeg;q=0.9", maxBytes: PICTURE_MAX_BYTES }),
  );
  if (!isAllowedImageType(res.contentType)) throw new PictureImageError("The store's picture isn't a JPEG, PNG, WebP or AVIF file.");
  return { bytes: res.body, contentType: res.contentType };
}

/** Finds the image URL on a page (or the page itself when it is an image). */
async function resolvePage(deps: PictureDeps, pageUrl: string, hints: VariantHints): Promise<ResolvedImage | { direct: FetchedBody } | null> {
  const page = await fetchCached(deps, pageUrl, "text/html,application/xhtml+xml;q=0.9,image/*;q=0.8", PAGE_MAX_BYTES);
  if (isAllowedImageType(page.contentType)) return { direct: page };
  if (!/html|xml/.test(page.contentType)) throw new PictureFetchError("That address isn't a web page or a picture.");
  const html = page.body.toString("utf8");
  if (looksLikeShopify(html, page.headers)) {
    const jsUrl = shopifyProductJsUrl(page.url);
    if (jsUrl) {
      try {
        const js = await fetchCached(deps, jsUrl, "application/json,text/javascript;q=0.9", JSON_MAX_BYTES);
        const found = imageFromShopifyProduct(JSON.parse(js.body.toString("utf8")), page.url, { ...hints, variantRef: hints.variantRef ?? variantRefFromUrl(pageUrl) });
        if (found) return found;
      } catch {
        // fall back to the page's own markup
      }
    }
  }
  return resolveFromHtml(html, page.url, { ...hints, variantRef: hints.variantRef ?? variantRefFromUrl(pageUrl) });
}

/** A ready row elsewhere that already cached this exact image URL in `source`'s folder. */
function cachedKeyFor(db: DbLike, imageUrl: string, source: PictureSource): { key: string; width: number | null; height: number | null } | null {
  const rows = db
    .select({ key: itemPictures.fileKey, width: itemPictures.width, height: itemPictures.height, source: itemPictures.source })
    .from(itemPictures)
    .where(and(eq(itemPictures.imageUrl, imageUrl), isNotNull(itemPictures.fileKey)))
    .all();
  for (const r of rows) {
    if (!r.key) continue;
    if (r.source === source && hasPictureFiles(source, r.key)) return { key: r.key, width: r.width, height: r.height };
    if (r.source !== source && copyPictureFiles(r.source, source, r.key)) return { key: r.key, width: r.width, height: r.height };
  }
  return null;
}

async function storeBytes(source: PictureSource, bytes: Buffer, contentType: string | null) {
  const processed = await processPicture(bytes, contentType);
  const key = fileKeyFor(bytes);
  writePictureFiles(source, key, processed);
  return { key, width: processed.width, height: processed.height };
}

// ---------------------------------------------------------------------------
// Official pictures: queue, backfill, fetch
// ---------------------------------------------------------------------------

/** Queues (or re-queues) the official picture of a subject. Returns the row id, or null when there is no page. */
export function queueOfficial(db: DbLike, subject: PictureSubject, now: number, opts: { force?: boolean } = {}): number | null {
  const src = officialSource(db, subject);
  if (!src) return null;
  const row = slot(db, src.subject, "official");
  if (!row) {
    return db
      .insert(itemPictures)
      .values({ ...subjectColumns(src.subject), source: "official", pageUrl: src.pageUrl, status: "pending", nextAttemptAt: now, createdAt: now, updatedAt: now })
      .returning({ id: itemPictures.id })
      .get().id;
  }
  const changed = row.pageUrl !== src.pageUrl;
  if (changed || opts.force) {
    db.update(itemPictures)
      .set({ pageUrl: src.pageUrl, status: "pending", attempts: 0, nextAttemptAt: now, lastError: null, updatedAt: now })
      .where(eq(itemPictures.id, row.id))
      .run();
  }
  return row.id;
}

/**
 * Queues every official picture that is missing or whose page changed: products with an https
 * store URL (not archived) and live catalog rows. Drops the official picture of a product whose
 * store URL was removed. Cheap (a few queries); the worker runs it every few minutes.
 */
export function backfillOfficial(db: DbLike, now: number): { queued: number; dropped: number } {
  let queued = 0;
  let dropped = 0;
  const official = new Map<string, ItemPictureRow>();
  for (const r of db.select().from(itemPictures).where(eq(itemPictures.source, "official")).all()) {
    official.set(r.productId ? `p${r.productId}` : r.catalogRef ? `c${r.catalogRef}` : `a${r.accessoryId}`, r);
  }
  const want: PictureSubject[] = [];
  for (const p of db
    .select({ id: products.id })
    .from(products)
    .where(and(isNull(products.archivedAt), like(products.storeUrl, "https://%")))
    .all()) {
    want.push({ kind: "product", id: p.id });
  }
  for (const c of db.select({ ref: accessoryCatalogItems.ref }).from(accessoryCatalogItems).where(isNull(accessoryCatalogItems.staleAt)).all()) {
    want.push({ kind: "catalog", ref: c.ref });
  }
  db.transaction((tx) => {
    for (const s of want) {
      const key = s.kind === "product" ? `p${s.id}` : s.kind === "catalog" ? `c${s.ref}` : `a${s.id}`;
      const row = official.get(key);
      const src = officialSource(tx, s);
      if (!src) continue;
      if (!row || row.pageUrl !== src.pageUrl) {
        queueOfficial(tx, s, now);
        queued++;
      }
    }
    // Products whose store link was removed: their official picture goes too.
    const orphaned = tx
      .select({ id: itemPictures.id, key: itemPictures.fileKey })
      .from(itemPictures)
      .innerJoin(products, eq(products.id, itemPictures.productId))
      .where(and(eq(itemPictures.source, "official"), or(isNull(products.storeUrl), eq(products.storeUrl, ""))))
      .all();
    for (const o of orphaned) {
      tx.delete(itemPictures).where(eq(itemPictures.id, o.id)).run();
      releaseFiles(tx, "official", o.key);
      dropped++;
    }
  });
  return { queued, dropped };
}

/** The next queued official fetch that is due, if any. */
export function nextDuePicture(db: DbLike, now: number): ItemPictureRow | undefined {
  return db
    .select()
    .from(itemPictures)
    .where(and(eq(itemPictures.status, "pending"), eq(itemPictures.source, "official"), or(isNull(itemPictures.nextAttemptAt), lte(itemPictures.nextAttemptAt, now))))
    .orderBy(itemPictures.nextAttemptAt, itemPictures.id)
    .get();
}

export type FetchOutcome = "ready" | "none" | "retry" | "failed" | "skipped";

/** Fetches one queued official picture now. Never throws; the row records what happened. */
export async function fetchOfficialPicture(db: DbLike, rowId: number, deps: PictureDeps): Promise<FetchOutcome> {
  const row = db.select().from(itemPictures).where(eq(itemPictures.id, rowId)).get();
  if (!row || row.source !== "official" || !row.pageUrl) return "skipped";
  const pageUrl = row.pageUrl;
  const hints = hintsForRow(db, row);
  try {
    const found = await resolvePage(deps, pageUrl, hints);
    const current = db.select().from(itemPictures).where(eq(itemPictures.id, rowId)).get();
    if (!current || current.pageUrl !== pageUrl) return "skipped"; // changed meanwhile; the next run picks it up
    if (!found) {
      db.update(itemPictures)
        .set({ status: "none", fileKey: null, imageUrl: null, width: null, height: null, lastError: null, nextAttemptAt: null, fetchedAt: deps.now(), updatedAt: deps.now() })
        .where(eq(itemPictures.id, rowId))
        .run();
      releaseFiles(db, "official", current.fileKey);
      return "none";
    }
    let stored: { key: string; width: number | null; height: number | null };
    let imageUrl: string;
    if ("direct" in found) {
      imageUrl = found.direct.url;
      stored = cachedKeyFor(db, imageUrl, "official") ?? (await storeBytes("official", found.direct.body, found.direct.contentType));
    } else {
      imageUrl = found.imageUrl;
      const cached = cachedKeyFor(db, imageUrl, "official");
      if (cached) stored = cached;
      else {
        const img = await downloadImage(deps, imageUrl);
        stored = await storeBytes("official", img.bytes, img.contentType);
      }
    }
    const old = db.select({ key: itemPictures.fileKey }).from(itemPictures).where(eq(itemPictures.id, rowId)).get();
    db.update(itemPictures)
      .set({
        status: "ready",
        imageUrl: checkFetchUrlOrNull(imageUrl),
        fileKey: stored.key,
        width: stored.width,
        height: stored.height,
        lastError: null,
        attempts: 0,
        nextAttemptAt: null,
        fetchedAt: deps.now(),
        updatedAt: deps.now(),
      })
      .where(eq(itemPictures.id, rowId))
      .run();
    if (old?.key && old.key !== stored.key) releaseFiles(db, "official", old.key);
    return "ready";
  } catch (e) {
    const attempts = row.attempts + 1;
    const delay = RETRY_DELAYS_MS[attempts - 1];
    const giveUp = delay === undefined;
    db.update(itemPictures)
      .set({
        status: giveUp ? "failed" : "pending",
        attempts,
        nextAttemptAt: giveUp ? null : deps.now() + delay,
        lastError: trimError(e),
        updatedAt: deps.now(),
      })
      .where(eq(itemPictures.id, rowId))
      .run();
    return giveUp ? "failed" : "retry";
  }
}

/** The image URL as stored (https only, else null: the CHECK would refuse it). */
function checkFetchUrlOrNull(url: string): string | null {
  return url.startsWith("https://") && url.length <= 2048 ? url : null;
}

/** "Find picture": queue the official picture again and fetch it right away. */
export async function findOfficialPicture(db: DbLike, subject: PictureSubject, deps: PictureDeps): Promise<FetchOutcome> {
  requireSubject(db, subject);
  const id = queueOfficial(db, subject, deps.now(), { force: true });
  if (id === null) {
    throw new InventoryError(
      "invalid",
      subject.kind === "product" ? "Add the store link (https) to the product first, or upload a photo." : "Pick it from the catalog first, or upload a photo.",
    );
  }
  return fetchOfficialPicture(db, id, deps);
}

// ---------------------------------------------------------------------------
// Own pictures
// ---------------------------------------------------------------------------

function saveOwn(
  db: DbLike,
  subject: PictureSubject,
  values: { ownKind: "upload" | "link"; pageUrl: string | null; imageUrl: string | null; key: string; width: number | null; height: number | null },
  memberId: number | null,
  now: number,
): void {
  const existing = slot(db, subject, "own");
  const { key, ...rest } = values;
  const columns = { ...rest, fileKey: key };
  db.transaction((tx) => {
    if (existing) {
      tx.update(itemPictures)
        .set({ ...columns, status: "ready", lastError: null, attempts: 0, nextAttemptAt: null, fetchedAt: now, createdByMemberId: memberId, updatedAt: now })
        .where(eq(itemPictures.id, existing.id))
        .run();
    } else {
      tx.insert(itemPictures)
        .values({ ...subjectColumns(subject), source: "own", ...columns, status: "ready", fetchedAt: now, createdByMemberId: memberId, createdAt: now, updatedAt: now })
        .run();
    }
    if (existing?.fileKey && existing.fileKey !== key) releaseFiles(tx, "own", existing.fileKey);
  });
}

/** The owner's own photo (already downscaled by the browser). Replaces any earlier own picture. */
export async function setOwnPictureUpload(
  db: DbLike,
  subject: PictureSubject,
  bytes: Buffer,
  contentType: string | null,
  memberId: number | null,
  now = Date.now(),
): Promise<PictureRef> {
  requireSubject(db, subject);
  const stored = await storeBytes("own", bytes, contentType);
  saveOwn(db, subject, { ownKind: "upload", pageUrl: null, imageUrl: null, ...stored }, memberId, now);
  return { key: stored.key, source: "own", width: stored.width, height: stored.height };
}

/** A pasted link: a picture's own address, or a page whose picture (og:image / product data) is used. */
export async function setOwnPictureLink(db: DbLike, subject: PictureSubject, rawUrl: string, memberId: number | null, deps: PictureDeps): Promise<PictureRef> {
  requireSubject(db, subject);
  const url = rawUrl.trim();
  try {
    checkFetchUrl(url);
  } catch (e) {
    // Fixture mode answers made-up hosts; real fetches are checked again by the network fetcher.
    if (!deps.fixtures) throw new InventoryError("invalid", e instanceof PictureUrlError ? e.message : "That isn't a web address.", "url");
  }
  try {
    const found = await resolvePage(deps, url, {});
    if (!found) throw new InventoryError("invalid", "That page has no picture SPOOLROOM can use. Try the picture's own address.", "url");
    let stored: { key: string; width: number | null; height: number | null };
    let imageUrl: string;
    if ("direct" in found) {
      imageUrl = found.direct.url;
      stored = await storeBytes("own", found.direct.body, found.direct.contentType);
    } else {
      imageUrl = found.imageUrl;
      const img = await downloadImage(deps, imageUrl);
      stored = await storeBytes("own", img.bytes, img.contentType);
    }
    saveOwn(db, subject, { ownKind: "link", pageUrl: url, imageUrl: checkFetchUrlOrNull(imageUrl), ...stored }, memberId, deps.now());
    return { key: stored.key, source: "own", width: stored.width, height: stored.height };
  } catch (e) {
    if (e instanceof InventoryError) throw e;
    throw new InventoryError("invalid", trimError(e), "url");
  }
}

/** Removes the owner's own picture (the official one or the drawing shows again). */
export function removeOwnPicture(db: DbLike, subject: PictureSubject): boolean {
  const row = slot(db, subject, "own");
  if (!row) return false;
  db.delete(itemPictures).where(eq(itemPictures.id, row.id)).run();
  releaseFiles(db, "own", row.fileKey);
  return true;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

function refOf(r: Pick<ItemPictureRow, "fileKey" | "source" | "width" | "height" | "status">): PictureRef | null {
  if (!r.fileKey || (r.status !== "ready" && r.status !== "pending")) return null;
  return { key: r.fileKey, source: r.source, width: r.width, height: r.height };
}

const CHUNK = 500;

function chunks<T>(list: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += CHUNK) out.push(list.slice(i, i + CHUNK));
  return out;
}

/** The picture to show for each product (own over official); products without one are absent. */
export function productPictures(db: DbLike, productIds: readonly number[]): Map<number, PictureRef> {
  const out = new Map<number, PictureRef>();
  const ids = [...new Set(productIds)];
  for (const part of chunks(ids)) {
    const rows = db
      .select({ productId: itemPictures.productId, fileKey: itemPictures.fileKey, source: itemPictures.source, width: itemPictures.width, height: itemPictures.height, status: itemPictures.status })
      .from(itemPictures)
      .where(and(inArray(itemPictures.productId, part), isNotNull(itemPictures.fileKey)))
      .all();
    for (const r of rows) {
      const ref = refOf(r);
      if (!ref || r.productId === null) continue;
      const have = out.get(r.productId);
      if (!have || (have.source === "official" && ref.source === "own")) out.set(r.productId, ref);
    }
  }
  return out;
}

/** The picture to show for each accessory: its own, else its catalog row's official one. */
export function accessoryPictures(db: DbLike, items: readonly { id: number; catalogRef: string | null }[]): Map<number, PictureRef> {
  const out = new Map<number, PictureRef>();
  if (items.length === 0) return out;
  const own = new Map<number, PictureRef>();
  for (const part of chunks(items.map((i) => i.id))) {
    for (const r of db.select().from(itemPictures).where(and(inArray(itemPictures.accessoryId, part), eq(itemPictures.source, "own"))).all()) {
      const ref = refOf(r);
      if (ref && r.accessoryId !== null) own.set(r.accessoryId, ref);
    }
  }
  const refs = [...new Set(items.map((i) => i.catalogRef).filter((r): r is string => !!r))];
  const catalog = new Map<string, PictureRef>();
  for (const part of chunks(refs)) {
    for (const r of db.select().from(itemPictures).where(and(inArray(itemPictures.catalogRef, part), eq(itemPictures.source, "official"))).all()) {
      const ref = refOf(r);
      if (ref && r.catalogRef) catalog.set(r.catalogRef, ref);
    }
  }
  for (const i of items) {
    const ref = own.get(i.id) ?? (i.catalogRef ? catalog.get(i.catalogRef) : undefined);
    if (ref) out.set(i.id, ref);
  }
  return out;
}

function slotState(r: ItemPictureRow | undefined): PictureSlotState | null {
  if (!r) return null;
  return { status: r.status, ownKind: r.ownKind, pageUrl: r.pageUrl, lastError: r.lastError, attempts: r.attempts, hasFile: !!r.fileKey };
}

/** The picture and both slots of one subject, for its detail page. */
export function pictureDetails(db: DbLike, subject: PictureSubject): PictureDetails {
  const own = slot(db, subject, "own");
  const src = officialSource(db, subject);
  const official = src ? slot(db, src.subject, "official") : subject.kind !== "accessory" ? slot(db, subject, "official") : undefined;
  const officialRef = official && (!src || official.pageUrl === src.pageUrl) ? refOf(official) : null;
  return {
    shown: (own ? refOf(own) : null) ?? officialRef,
    own: slotState(own),
    official: slotState(official),
    officialPage: src?.pageUrl ?? null,
  };
}

// ---------------------------------------------------------------------------
// After a restore (and at start): rows and files back in step
// ---------------------------------------------------------------------------

export const MISSING_FILE_ERROR = "The photo file isn't on this server (restore the photos archive).";

/**
 * The JSON backup carries item_pictures rows, not the image files (those are in the ops photos
 * archive, docs/self-hosting.md). After a restore, or at start once the archive is back:
 * - an official row whose files are missing is dropped (the backfill queues it again);
 * - an own row whose files are missing is marked failed (the drawing or official picture shows;
 *   the row stays so the photo comes back once its files are restored);
 * - an own row marked missing whose files are back is ready again.
 */
export function reconcilePictureFiles(db: DbLike, now = Date.now()): { dropped: number; missing: number; back: number } {
  let dropped = 0;
  let missing = 0;
  let back = 0;
  const rows = db.select().from(itemPictures).where(isNotNull(itemPictures.fileKey)).all();
  for (const r of rows) {
    const present = hasPictureFiles(r.source, r.fileKey!);
    if (r.source === "official") {
      if (!present) {
        db.delete(itemPictures).where(eq(itemPictures.id, r.id)).run();
        dropped += 1;
      }
      continue;
    }
    if (!present && r.status !== "failed") {
      db.update(itemPictures).set({ status: "failed", lastError: MISSING_FILE_ERROR, updatedAt: now }).where(eq(itemPictures.id, r.id)).run();
      missing += 1;
    } else if (present && r.status === "failed" && r.lastError === MISSING_FILE_ERROR) {
      db.update(itemPictures).set({ status: "ready", lastError: null, updatedAt: now }).where(eq(itemPictures.id, r.id)).run();
      back += 1;
    }
  }
  return { dropped, missing, back };
}
