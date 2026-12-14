/**
 * Test-only: seeds a database with the printer picture the TV dashboard must render, through the
 * app's own domain services and Phase 5's parser (fixture reports, never a printer). Used by
 * src/lib/tv/__tests__/dashboard.test.ts and by test/tv/contract-server.ts (the Roku channel's
 * contract tests against a real SPOOLROOM server). All names, codes and hexes are fictional test
 * values, not catalog data.
 *
 * - "Garage P1S" (bound, online) + AMS: A1 an RFID Bambu spool (feeding the printer, weighed),
 *   A2 a third-party PETG tray SPOOLROOM has no spool for ("unknown" + unclaimed), A3 empty, A4 a
 *   third-party spool whose product has no hex. Printing "Cable clip" at 42 %, layer 50 / 120,
 *   74 min left. The printer reports land in the last minute before `now`.
 * - `live: true` registers the domain process-wide (getPrinterSyncDomain), so the dashboard sees a
 *   live picture, as with a running worker; tests also set the sync phase and reset both after.
 * - Optionally "Workshop P2S" + AMS 2 Pro (the adapted P2S fixture), its print finished, with a
 *   multi-color spool in slot 3.
 * - A Bambu account (token ciphertext made with `secretsKey`), a staple product with no sealed spool
 *   left (low stock), and a multi-color staple too.
 * - `upkeep: true` (needs migration 0006): maintenance jobs on the P1S (one overdue by about 12 h,
 *   one due in about 5 h, one fine) and hotend / plate reorder rules (a 0.4 mm hardened steel hotend
 *   with no spare, a textured PEI plate with 1 of 2, a 0.4 mm stainless hotend with enough spares).
 * - seedTvPicture (async, after the seed): an own photo (a drawn test image) for the Bambu spool's
 *   product in P1S slot A1, stored under SPOOLROOM_IMAGES_DIR / next to DATABASE_PATH.
 */
import { sql } from "drizzle-orm";
import { createAccessories, setStockRule } from "@/lib/accessories/service";
import { createBrand } from "@/lib/inventory/brands";
import { createTask } from "@/lib/maintenance/service";
import { setOwnPictureUpload } from "@/lib/pictures/service";
import type { PictureRef } from "@/lib/pictures/types";
import { products } from "@/db/schema/inventory";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { findSlotLocation } from "@/lib/inventory/locations";
import { createProduct } from "@/lib/inventory/products";
import { createSpools, recordWeighIn } from "@/lib/inventory/spools";
import { assignSpoolToSlot, confirmPrinterSetup, listOpenPrompts } from "@/lib/printer-sync/claims";
import { encryptSecret, TOKEN_AAD } from "@/lib/printer-sync/crypto";
import { PrinterSyncDomain, registerPrinterSyncDomain } from "@/lib/printer-sync/domain";
import { replaceDevices, saveAccount } from "@/lib/printer-sync/store";
import { delta, p1sFull, printPrepare, printRunning } from "@/lib/printer-sync/__fixtures__/p1s-scenario";
import p2sFixture from "@/lib/printer-sync/__fixtures__/p2s-full.json";
import type { Db } from "@/db/client";

export const SEED_P1S_SERIAL = "01P00A391800123";
export const SEED_P2S_SERIAL = "22E00A000000001";
/** A valid-looking SPOOLROOM_SECRETS_KEY for tests (64 hex characters). Not a real secret. */
export const SEED_SECRETS_KEY = "5eed".repeat(16);
/** The env a dashboard with healthy printer sync is built with. */
export const SEED_SYNC_ENV = { SPOOLROOM_PRINTER_SYNC: "1", SPOOLROOM_SECRETS_KEY: SEED_SECRETS_KEY } as const;

/** The seed's last report per printer: the contract run sends them again through the fake Bambu Cloud. */
export const SEED_P1S_RUNNING = printRunning(42, 50, "0");
export const SEED_P2S_FINISHED = delta({ gcode_state: "FINISH", mc_percent: 100 });

export interface DashboardSeed {
  bambuSpoolCode: string;
  thirdPartySpoolCode: string;
  multiColorSpoolCode: string | null;
  lowStockProduct: string;
}

export const SEED_OVERDUE_JOB = "Clean the carbon rods";
export const SEED_DUE_SOON_JOB = "Lubricate the Z screws";

export interface SeedOptions {
  now: number;
  withP2S?: boolean;
  account?: boolean;
  secretsKey?: string;
  /** Register the domain process-wide, so the printer picture is "live" (default: a saved picture only). */
  live?: boolean;
  /** Bambu account uid and token (the contract run uses the fake Bambu Cloud's). */
  uid?: string;
  token?: string;
  /** Maintenance jobs and accessory reorder rules (the database must have migration 0006). */
  upkeep?: boolean;
  /** The name the P1S reports for its print (default "Cable clip"). */
  jobName?: string;
}

export function seedTvDashboard(db: Db, opts: SeedOptions): DashboardSeed {
  let clock = opts.now - 10 * 60_000;
  const config = { getDb: () => db, now: () => clock, setTimer: () => ({}), clearTimer: () => {} };
  const domain = (opts.live ? registerPrinterSyncDomain(config) : null) ?? new PrinterSyncDomain(config);
  const devices = [{ serial: SEED_P1S_SERIAL, name: "Garage P1S", modelCode: "C12", productName: "P1S", online: true }];
  if (opts.withP2S) devices.push({ serial: SEED_P2S_SERIAL, name: "Workshop P2S", modelCode: "N7", productName: "P2S", online: true });
  replaceDevices(db, devices);
  if (opts.account !== false) {
    const key = Buffer.from(opts.secretsKey ?? SEED_SECRETS_KEY, "hex");
    saveAccount(db, {
      email: "owner@example.com",
      uid: opts.uid ?? "1234567",
      tokenCiphertext: encryptSecret(opts.token ?? "fictional-test-token", key, TOKEN_AAD),
      tokenObtainedAt: opts.now - 86_400_000,
      tokenExpiresAt: opts.now + 60 * 86_400_000,
      devicesFetchedAt: opts.now - 86_400_000,
    });
  }

  const feed = (serial: string, payload: unknown) => {
    domain.handleReport(serial, payload, clock);
    clock += 1000;
  };
  const setUp = (serial: string, name: string) => {
    const setup = listOpenPrompts(db, { kind: "printer_setup", serial })[0];
    if (!setup) throw new Error(`no setup prompt for ${name}`);
    return confirmPrinterSetup(db, { promptId: setup.id, printerId: null, name }, clock);
  };

  // Products and spools.
  const bambu = createBrand(db, { name: "Bambu Lab", defaultEmptySpoolWeightG: 250 });
  const thirdParty = createBrand(db, { name: "Sunlu Test", defaultEmptySpoolWeightG: 150 });
  const white = createProduct(db, { brandId: bambu.id, line: "PLA Basic", material: "PLA", colorName: "Test Jade White", storeHex: "#f5f5f0", netWeightG: 1000 });
  const noHex = createProduct(db, { brandId: thirdParty.id, material: "PLA", colorName: "Mystery Green", netWeightG: 1000 });
  const duo = createProduct(db, {
    brandId: thirdParty.id,
    line: "Silk Dual",
    material: "PLA",
    colorName: "Test Galaxy Duo",
    colorHexes: ["#1B2A6B", "#7A3FA0"],
    netWeightG: 1000,
  });
  const charcoal = createProduct(db, { brandId: bambu.id, line: "PLA Matte", material: "PLA", colorName: "Test Charcoal", storeHex: "#000000", netWeightG: 1000 });

  const [whiteSpool] = createSpools(db, { productId: white.id, status: "open" }, new Date(clock));
  recordWeighIn(db, { spoolId: whiteSpool.id, grossG: 1062 }, new Date(clock));
  const [noHexSpool] = createSpools(db, { productId: noHex.id, status: "open" }, new Date(clock));
  const [duoSpool] = createSpools(db, { productId: duo.id, status: "open" }, new Date(clock));
  // Low stock: a staple whose last spool is open (72 g left), and the multi-color staple.
  const [charcoalSpool] = createSpools(db, { productId: charcoal.id, status: "open" }, new Date(clock));
  recordWeighIn(db, { spoolId: charcoalSpool.id, grossG: 322 }, new Date(clock));
  // Raw SQL, not setStaple: the migration tests seed databases from before reorder_rules.min_grams (0010).
  for (const id of [charcoal.id, duo.id]) db.run(sql`insert into reorder_rules (product_id, staple, min_sealed) values (${id}, 1, 1)`);

  // P1S: full frame, setup, slots, then a print at 42 %. Reports from the last minute (a fresh picture).
  clock = Math.max(clock, opts.now - 60_000);
  feed(SEED_P1S_SERIAL, p1sFull());
  const p1s = setUp(SEED_P1S_SERIAL, "Garage P1S");
  assignSpoolToSlot(db, { locationId: findSlotLocation(db, p1s.id, 0, 0)!.id, spoolId: whiteSpool.id }, clock);
  assignSpoolToSlot(db, { locationId: findSlotLocation(db, p1s.id, 0, 3)!.id, spoolId: noHexSpool.id }, clock);
  feed(SEED_P1S_SERIAL, printPrepare());
  if (opts.jobName) feed(SEED_P1S_SERIAL, delta({ subtask_name: opts.jobName }));
  feed(SEED_P1S_SERIAL, delta({ gcode_state: "RUNNING", mc_remaining_time: 74 }));
  feed(SEED_P1S_SERIAL, SEED_P1S_RUNNING);

  if (opts.upkeep) {
    // Hours since last done as of now; the running print adds a few seconds of print time.
    createTask(db, { printerId: p1s.id, title: SEED_OVERDUE_JOB, intervalHours: 50, hoursSinceDone: 62 }, null, opts.now);
    createTask(db, { printerId: p1s.id, title: SEED_DUE_SOON_JOB, intervalHours: 100, hoursSinceDone: 95 }, null, opts.now);
    createTask(db, { printerId: p1s.id, title: "Clean the build plate", intervalHours: 200, hoursSinceDone: 10 }, null, opts.now);
    setStockRule(db, { kind: "hotend", nozzleDiameterMm: 0.4, nozzleMaterial: "hardened_steel", minInStock: 1 }, opts.now);
    createAccessories(db, { kind: "build_plate", plateType: "textured_pei", quantity: 1 }, null, opts.now);
    setStockRule(db, { kind: "build_plate", plateType: "textured_pei", minInStock: 2 }, opts.now);
    createAccessories(db, { kind: "hotend", nozzleDiameterMm: 0.4, nozzleMaterial: "stainless_steel", quantity: 2 }, null, opts.now);
    setStockRule(db, { kind: "hotend", nozzleDiameterMm: 0.4, nozzleMaterial: "stainless_steel", minInStock: 1 }, opts.now);
  }

  let multiColorSpoolCode: string | null = null;
  if (opts.withP2S) {
    const fx = p2sFixture as unknown as { version: unknown; report: unknown };
    feed(SEED_P2S_SERIAL, fx.version);
    feed(SEED_P2S_SERIAL, fx.report);
    const p2s = setUp(SEED_P2S_SERIAL, "Workshop P2S");
    // Slot 3 holds a third-party tray: the multi-color spool goes there.
    assignSpoolToSlot(db, { locationId: findSlotLocation(db, p2s.id, 0, 2)!.id, spoolId: duoSpool.id }, clock);
    feed(SEED_P2S_SERIAL, SEED_P2S_FINISHED);
    multiColorSpoolCode = duoSpool.code;
  }
  domain.stop();

  return {
    bambuSpoolCode: whiteSpool.code,
    thirdPartySpoolCode: noHexSpool.code,
    multiColorSpoolCode,
    lowStockProduct: "Bambu Lab PLA Matte Test Charcoal",
  };
}

/** A drawn test picture (not a real product photo): a grey spool on white. */
export async function seedTvPictureBytes(): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><rect width="400" height="400" fill="#FFFFFF"/><circle cx="200" cy="200" r="160" fill="#4B4B52"/><circle cx="200" cy="200" r="120" fill="#F5F5F0"/><circle cx="200" cy="200" r="40" fill="#2A2A2F"/></svg>`;
  return sharp(Buffer.from(svg)).jpeg().toBuffer();
}

/** An own photo for the seed's Bambu spool's product (slot A1 on the P1S). */
export async function seedTvPicture(db: Db, now: number): Promise<PictureRef> {
  const product = db.select({ id: products.id }).from(products).where(eq(products.colorName, "Test Jade White")).get();
  if (!product) throw new Error("seed the dashboard first");
  return setOwnPictureUpload(db, { kind: "product", id: product.id }, await seedTvPictureBytes(), "image/jpeg", null, now);
}

/**
 * Gives the seed's running P1S print a known plan (the slicer's grams per slot), so the run-out
 * warning has something to judge. `grams` on AMS slot A1 (the seed's weighed Bambu spool, about 812 g
 * left): 2000 g at 42 % needs more than that spool holds, so the warning applies; 100 g does not.
 */
export function seedRunoutPlan(db: Db, grams: number): void {
  db.run(
    sql`update printer_sync_print_jobs set plan_grams_json = ${JSON.stringify({
      state: "known",
      tries: 1,
      source: "cloud",
      slots: [{ unit: 0, tray: 0, grams }],
      warned: [],
      noted: [],
    })} where serial = ${SEED_P1S_SERIAL} and status = 'running'`,
  );
}
