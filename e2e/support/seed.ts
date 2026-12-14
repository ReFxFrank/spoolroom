import { execFileSync } from "node:child_process";
import path from "node:path";
import { ROOT_DIR, SERVER_DATA_DIR } from "../env.mjs";
import type { SeedOp, SeedResult, SeedSpool } from "./seed-types";

// Seeds the e2e database through the app's own domain services (src/lib/inventory, src/lib/scan),
// in a child Node process (e2e/support/seed-runner.ts) so better-sqlite3 and the "server-only"
// modules never load into the Playwright runner. The test server keeps running: SQLite in WAL
// mode lets this second connection write while the server reads, and pages never cache user data.

/** The test server's database (see e2e/start-server.mjs). */
export const E2E_DATABASE_PATH = path.join(SERVER_DATA_DIR, "e2e.db");

export function seed(ops: SeedOp[]): SeedResult[] {
  const out = execFileSync(
    process.execPath,
    ["--conditions=react-server", "--import", "tsx", path.join(ROOT_DIR, "e2e", "support", "seed-runner.ts"), JSON.stringify(ops)],
    {
      cwd: ROOT_DIR,
      env: { ...process.env, DATABASE_PATH: E2E_DATABASE_PATH, NODE_ENV: "test" },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 60_000,
    },
  );
  const lastLine = out.trim().split(/\r?\n/).pop() ?? "[]";
  return JSON.parse(lastLine) as SeedResult[];
}

function one<K extends SeedResult["op"]>(op: SeedOp & { op: K }): Extract<SeedResult, { op: K }> {
  const [result] = seed([op]);
  if (!result || result.op !== op.op) throw new Error(`seed ${op.op} returned ${JSON.stringify(result)}`);
  return result as Extract<SeedResult, { op: K }>;
}

export type ProductFixture = Omit<Extract<SeedOp, { op: "product" }>, "op">;

/**
 * Test products. Codes in e2e/clips.mjs are GS1 restricted-circulation numbers, so none of this
 * can collide with a real box; colors are plain test values, not catalog data.
 */
export const PRODUCTS = {
  /** The "Bambu box" of the gate: its code (2009876543213, clip known-ean13) is seeded as known. */
  bambuWhite: {
    brandName: "Bambu Lab",
    line: "PLA Basic",
    material: "PLA",
    colorName: "Test White",
    storeHex: "#F5F5F5",
    netWeightG: 1000,
    defaultPriceCents: 1999,
  },
  /** A third-party product for label and receiving tests (no Bambu fields at all). */
  esunGrey: {
    brandName: "eSUN",
    line: null,
    material: "PETG",
    colorName: "Test Grey",
    storeHex: "#8A8D8F",
    netWeightG: 1000,
  },
} satisfies Record<string, ProductFixture>;

export const CODES = {
  /** Clip "known-ean13". */
  knownEan13: "2009876543213",
  /** Clip "upca": UPC-A 212345678909, read as EAN-13 0212345678909. */
  upcA: "212345678909",
  upcAAsEan13: "0212345678909",
  /** A third-party Code 128 vendor code (typed or wedge only; no clip). */
  code128: "PM-TEAL-1KG-7731",
} as const;

export function ensureProduct(fixture: ProductFixture): number {
  return one({ op: "product", ...fixture }).productId;
}

/** Sample-data spec: keep a copy of everything, start from an empty inventory, and put it back. */
export function snapshotInventory(file: string): void {
  seed([{ op: "snapshotInventory", file }]);
}
export function wipeInventory(): void {
  seed([{ op: "wipeInventory" }]);
}
export function restoreInventory(file: string): void {
  seed([{ op: "restoreInventory", file }]);
}

export function ensurePurchase(vendor: string, orderNumber: string, lines: Extract<SeedOp, { op: "purchase" }>["lines"]): number {
  return one({ op: "purchase", vendor, orderNumber, lines }).purchaseId;
}

export function learnCode(raw: string, productId: number, format = "EAN13"): void {
  one({ op: "barcode", raw, format, productId });
}

export function forgetCode(raw: string, format = "EAN13"): void {
  one({ op: "forgetBarcode", raw, format });
}

export function barcodeInfo(raw: string, format = "EAN13") {
  return one({ op: "barcodeInfo", raw, format }).barcodes;
}

export function ensureLocation(name: string): number {
  return one({ op: "location", name }).locationId;
}

export function ensurePrinter(name: string, model: string): number {
  return one({ op: "printer", name, model }).printerId;
}

export function upkeepInfo() {
  const r = one({ op: "upkeepInfo" });
  return { accessories: r.accessories, log: r.log };
}

export function addSpools(productId: number, quantity = 1, status: "sealed" | "ordered" | "open" = "sealed"): SeedSpool[] {
  return one({ op: "spools", productId, quantity, status }).spools;
}

/** Runs-out forecast: an open spool bought `startDaysAgo` and set to each [days ago, grams left]. */
export function addUsageHistory(productId: number, startDaysAgo: number, readings: [number, number][]): SeedSpool {
  return one({ op: "usageHistory", productId, startDaysAgo, readings }).spool;
}

export function ensureSpool(code: string, productId: number): SeedSpool {
  return one({ op: "ensureSpool", code, productId }).spool;
}

export function spoolInfo(codes: string[]) {
  return one({ op: "spoolInfo", codes }).spools;
}

export function spoolsOfProduct(productId: number) {
  return one({ op: "latestSpools", productId }).spools;
}

/** The known Bambu product with clip known-ean13's code mapped to it. Returns the product id. */
export function seedKnownBambuBox(): number {
  const productId = ensureProduct(PRODUCTS.bambuWhite);
  learnCode(CODES.knownEan13, productId);
  return productId;
}

// ---------------------------------------------------------------------------
// Catalog (Phase 3)
// ---------------------------------------------------------------------------

/** The fictional catalog fixtures the e2e server imports (SPOOLROOM_CATALOG_FIXTURES). */
export const CATALOG_FIXTURE_DIR = path.join(ROOT_DIR, "e2e", "fixtures", "catalog");

/** Per-source catalog status and totals, read through the app's own getCatalogStatus. */
export function catalogStatus() {
  const { sources, counts } = one({ op: "catalogStatus" });
  return { sources, counts };
}

/** Runs the app's catalog refresh on the e2e database against the fixture files. */
export function refreshCatalogFixtures(force = true) {
  return one({ op: "catalogRefresh", force, fixtureDir: CATALOG_FIXTURE_DIR });
}

export function productInfo(productId: number) {
  return one({ op: "productInfo", productId }).product;
}

export function brandInfo(name: string) {
  return one({ op: "brandInfo", name }).brand;
}

export function dropBrandPrefixes(name: string, prefixes: string[]): string[] {
  return one({ op: "dropBrandPrefixes", name, prefixes }).barcodePrefixes;
}

/** How many spools and products exist (every status, archived included). */
export function counts(): { spools: number; products: number } {
  const { spools, products } = one({ op: "counts" });
  return { spools, products };
}

/** The owner's active products of a brand with this color name (case-insensitive), oldest first. */
export function findProducts(brandName: string, colorName: string): number[] {
  return one({ op: "findProducts", brandName, colorName }).productIds;
}

// ---------------------------------------------------------------------------
// Label photos (Phase 4)
// ---------------------------------------------------------------------------

/** The spend log (oldest first) and the label photo settings. */
export function labelPhotoInfo() {
  const { calls, enabled, capCents } = one({ op: "labelPhotoInfo" });
  return { calls, enabled, capCents };
}

/** Logs a past read of this estimated cost (model "e2e-seed", outcome ok). */
export function seedLabelSpend(cents: number): void {
  one({ op: "labelPhotoSpend", cents });
}

/** Empties the spend log and restores the defaults: label reading on, $50 a month. */
export function resetLabelPhotos(): void {
  one({ op: "labelPhotoReset" });
}

// ---------------------------------------------------------------------------
// Household members
// ---------------------------------------------------------------------------

/** Every household member (with session, passkey and known-device counts) and every invite, oldest first. */
export function householdInfo() {
  const { members, invites } = one({ op: "householdInfo" });
  return { members, invites };
}

/** Makes every open invite for `displayName` expired (expiry one minute ago). Returns how many. */
export function expireInvite(displayName: string): number {
  return one({ op: "expireInvite", displayName }).expired;
}

/** Who added the spool and who made each of its usage events, oldest first (null = the owner). */
export function spoolAttribution(code: string) {
  const { createdByMemberId, events } = one({ op: "spoolAttribution", code });
  return { createdByMemberId, events };
}

// ---------------------------------------------------------------------------
// Printer sync (Phase 5)
// ---------------------------------------------------------------------------

/** Remaining weight, status, slot and usage events of these spools. */
export function spoolUsage(codes: string[]) {
  return one({ op: "spoolUsage", codes }).spools;
}

/** The spools linked to these RFID tray UUIDs. */
export function spoolsByTrayUuid(trayUuids: string[]) {
  return one({ op: "spoolUsage", trayUuids }).spools;
}

export function spoolUsageOne(code: string) {
  const [s] = spoolUsage([code]);
  if (!s) throw new Error(`no spool ${code}`);
  return s;
}

/** The printer-sync account as stored; `tokenMarker` is searched for in the raw row (plaintext token leak check). */
export function syncAccount(tokenMarker: string) {
  return one({ op: "syncAccount", tokenMarker }).account;
}

export function printJobs(serial?: string) {
  return one({ op: "printJobs", ...(serial ? { serial } : {}) }).jobs;
}

export function syncPrompts() {
  return one({ op: "syncPrompts" }).prompts;
}

/** Back-dated purchases and usage for the Stats page (see the "statsHistory" op). */
export function statsHistory(op: Omit<Extract<SeedOp, { op: "statsHistory" }>, "op">) {
  return one({ op: "statsHistory", ...op });
}

/** Drying log: open spools opened `openedDaysAgo` days back. */
export function openSpools(productId: number, quantity: number, openedDaysAgo: number): SeedSpool[] {
  return one({ op: "openSpools", productId, quantity, openedDaysAgo }).spools;
}

/** Drying log: dried dates and sessions per spool code. */
export function dryingInfo(codes: string[]) {
  return one({ op: "dryingInfo", codes }).spools;
}

/** Print history: printers by serial, priced and unpriced spools, booked, failed and running prints (see the "printHistory" op). */
export function printHistory() {
  return one({ op: "printHistory" });
}

/** A project with these prints, made through the app's own service (idempotent by name). Returns its id. */
export function ensureProject(name: string, printJobIds: number[]): number {
  return one({ op: "project", name, printJobIds }).projectId;
}

/** Projects: four prints with priced, third-party and unpriced spools (see the "projectHistory" op). */
export function projectHistory() {
  return one({ op: "projectHistory" });
}

/** Sale alerts: staple switch, forget the watch, or move it back a day (see the "saleWatch" op). */
export function saleWatch(productId: number, opts: { staple?: boolean; reset?: boolean; rewind?: boolean } = {}) {
  return one({ op: "saleWatch", productId, ...opts }).watch;
}

/** Print queue: products, a printer and the "Queue Bracket" / "Queue Hook" prints; resets the queue (see the "printQueue" op). */
export function printQueueSeed(opts: { fill?: boolean } = {}) {
  return one({ op: "printQueue", ...opts });
}

/** A finished print of a model, ending now, on the print-queue printer. */
export function printQueueFinish(name: string) {
  return one({ op: "printQueueFinish", name });
}

/** "Will it fit?": a hand-made printer with loaded spools, a shelf spool and the "Fit Bracket" prints (see the "willItFit" op). */
export function willItFit() {
  return one({ op: "willItFit" });
}
