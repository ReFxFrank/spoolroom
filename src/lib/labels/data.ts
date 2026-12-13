/**
 * Spool label data: what a printed QR sticker shows (short ID, product, swatch hex and name, date)
 * and the URL its QR code holds. The URL always comes from APP_URL, never from the request Host,
 * so a label printed from any address points at the real site.
 */
import "server-only";
import { and, desc, eq, inArray, isNull, type SQL } from "drizzle-orm";
import { brands, products, spools, type SpoolStatus } from "@/db/schema/inventory";
import { DEV_ORIGINS, getAppOrigin, isProduction, type AuthEnv } from "@/lib/auth/config";
import { assertId, type DbLike } from "@/lib/inventory/db";
import { InventoryError } from "@/lib/inventory/errors";

/** Spools per print request (a few full letter sheets). */
export const MAX_LABELS_PER_REQUEST = 500;

export interface LabelData {
  spoolId: number;
  code: string;
  /** APP_URL origin + "/s/" + code, e.g. "https://spoolroom.my.test/s/S-0042". */
  url: string;
  brandName: string;
  line: string | null;
  material: string;
  colorName: string;
  /** Swatch hex: the product's store hex, else its first color hex, else null (show "no color"). */
  hex: string | null;
  /** For the label screen's picture (the label itself never prints one). */
  productId: number;
  storeHex: string | null;
  colorHexes: string[];
  format: "spool" | "refill" | "bulk";
  modifiers: string[];
  /** Grams the spool held new (copied from the product when it was added). */
  netWeightG: number;
  /** Received date, else the date the spool was added. */
  receivedOrCreatedAt: Date;
  batchNumber: string | null;
  status: SpoolStatus;
  labelPrintedAt: Date | null;
}

/**
 * The origin label URLs start with: APP_URL's origin. Outside production a missing APP_URL falls
 * back to http://localhost:3000 so dev and tests work; in production it throws (the startup check
 * already refuses to boot without APP_URL). An APP_URL that parses but isn't http(s), such as
 * "spoolroom.my.test:443" (scheme "spoolroom.my.test:", origin "null"), counts as missing: a
 * printed sticker can't be fixed later.
 */
export function labelOrigin(env: AuthEnv = process.env): string {
  const origin = getAppOrigin(env);
  if (origin && /^https?:\/\/[^/]+$/i.test(origin)) return origin;
  if (!isProduction(env)) return DEV_ORIGINS[0];
  throw new Error("APP_URL is not set, so spool label links can't be generated.");
}

/** The URL a spool label's QR code holds. */
export function spoolLabelUrl(code: string, env: AuthEnv = process.env): string {
  return `${labelOrigin(env)}/s/${encodeURIComponent(code)}`;
}

function selectLabels(db: DbLike, where: SQL | undefined, env: AuthEnv): LabelData[] {
  const origin = labelOrigin(env);
  return db
    .select({
      spoolId: spools.id,
      seq: spools.seq,
      code: spools.code,
      status: spools.status,
      initialNetG: spools.initialNetG,
      receivedAt: spools.receivedAt,
      createdAt: spools.createdAt,
      batchNumber: spools.batchNumber,
      labelPrintedAt: spools.labelPrintedAt,
      brandName: brands.name,
      line: products.line,
      material: products.material,
      colorName: products.colorName,
      storeHex: products.storeHex,
      colorHexes: products.colorHexes,
      modifiers: products.modifiers,
      productId: products.id,
      format: products.format,
    })
    .from(spools)
    .innerJoin(products, eq(spools.productId, products.id))
    .innerJoin(brands, eq(products.brandId, brands.id))
    .where(where)
    .orderBy(desc(spools.createdAt), desc(spools.seq))
    .all()
    .map((r) => ({
      spoolId: r.spoolId,
      code: r.code,
      url: `${origin}/s/${encodeURIComponent(r.code)}`,
      brandName: r.brandName,
      line: r.line,
      material: r.material,
      colorName: r.colorName,
      hex: r.storeHex ?? r.colorHexes[0] ?? null,
      productId: r.productId,
      storeHex: r.storeHex,
      colorHexes: r.colorHexes,
      format: r.format,
      modifiers: r.modifiers,
      netWeightG: r.initialNetG,
      receivedOrCreatedAt: r.receivedAt ?? r.createdAt,
      batchNumber: r.batchNumber,
      status: r.status,
      labelPrintedAt: r.labelPrintedAt,
    }));
}

function checkIds(spoolIds: readonly number[]): number[] {
  if (spoolIds.length > MAX_LABELS_PER_REQUEST) {
    throw new InventoryError("invalid", `Print at most ${MAX_LABELS_PER_REQUEST} labels at a time.`);
  }
  for (const id of spoolIds) assertId(id, "Spool");
  return [...new Set(spoolIds)];
}

export interface LabelDataOptions {
  /** Include archived spools (skipped by default). */
  includeArchived?: boolean;
  /** Environment to read APP_URL from (tests). */
  env?: AuthEnv;
}

/**
 * Label data for these spools, in the order asked (a repeated id gives a repeated label). Unknown
 * ids throw not_found; archived spools are skipped unless `includeArchived`.
 */
export function getLabelData(db: DbLike, spoolIds: readonly number[], opts: LabelDataOptions = {}): LabelData[] {
  const unique = checkIds(spoolIds);
  if (unique.length === 0) return [];
  const rows = selectLabels(db, inArray(spools.id, unique), opts.env ?? process.env);
  const byId = new Map(rows.map((r) => [r.spoolId, r]));
  const missing = unique.filter((id) => !byId.has(id));
  if (missing.length) {
    throw new InventoryError(
      "not_found",
      missing.length === 1 ? "That spool doesn't exist." : `${missing.length} of those spools don't exist.`,
    );
  }
  const out: LabelData[] = [];
  for (const id of spoolIds) {
    const row = byId.get(id)!;
    if (row.status === "archived" && !opts.includeArchived) continue;
    out.push(row);
  }
  return out;
}

export interface UnlabeledOptions {
  /** Also list open and loaded spools (refills and spools without boxes); default sealed only. */
  includeOpen?: boolean;
  env?: AuthEnv;
}

/**
 * Spools that never had a label printed, newest first: sealed by default, plus open and loaded
 * with `includeOpen`. Ordered (not here yet), empty and archived spools are never listed.
 */
export function listUnlabeledSpools(db: DbLike, opts: UnlabeledOptions = {}): LabelData[] {
  const statuses: SpoolStatus[] = opts.includeOpen ? ["sealed", "open", "loaded"] : ["sealed"];
  return selectLabels(
    db,
    and(isNull(spools.labelPrintedAt), inArray(spools.status, statuses)),
    opts.env ?? process.env,
  );
}

/** Stamps labelPrintedAt on these spools (re-printing moves the date). Returns how many. */
export function markLabelsPrinted(db: DbLike, spoolIds: readonly number[], now: Date = new Date()): number {
  const unique = checkIds(spoolIds);
  if (unique.length === 0) return 0;
  return db.transaction((tx) => {
    const found = tx.select({ id: spools.id }).from(spools).where(inArray(spools.id, unique)).all();
    if (found.length !== unique.length) {
      throw new InventoryError("not_found", unique.length === 1 ? "That spool doesn't exist." : "Some of those spools don't exist.");
    }
    tx.update(spools).set({ labelPrintedAt: now, updatedAt: now }).where(inArray(spools.id, unique)).run();
    return unique.length;
  });
}

/** Puts a spool back on the unlabeled list (the sticker got lost or misprinted). */
export function clearLabelPrinted(db: DbLike, spoolId: number): void {
  assertId(spoolId, "Spool");
  const row = db
    .update(spools)
    .set({ labelPrintedAt: null })
    .where(eq(spools.id, spoolId))
    .returning({ id: spools.id })
    .get();
  if (!row) throw new InventoryError("not_found", "That spool doesn't exist.");
}
