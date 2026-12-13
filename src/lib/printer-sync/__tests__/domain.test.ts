// Phase 5 domain against a real migrated SQLite database: printer setup, RFID auto-claim and claim
// prompts, third-party sticky assignments, removal, per-print grams from a mocked Bambu Cloud
// (never the real one), idempotency, review items and the AMS cross-check.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { amsUnits, locations, printers, products, spools, usageEvents } from "@/db/schema/inventory";
import { printerSyncAmsBaselines, printerSyncPrintJobs, printerSyncPrintUsage, printerSyncRfidTags, printerSyncSlotAssignments } from "@/db/schema/printer-sync";
import { replaceCatalog } from "@/lib/catalog/store";
import type { CatalogRecord } from "@/lib/catalog/types";
import { createBrand } from "@/lib/inventory/brands";
import { addAmsUnit, createLocation, createPrinter, findSlotLocation } from "@/lib/inventory/locations";
import { createProduct } from "@/lib/inventory/products";
import { wipeInventory } from "@/lib/inventory/backup";
import {
  archiveSpool,
  changeSpoolStatus,
  createSpools,
  getSpool,
  moveSpool,
  moveSpools,
  recordWeighIn,
  setRemainingManually,
  undoMoveSpools,
} from "@/lib/inventory/spools";
import {
  assignSpoolToSlot,
  clearSlot,
  confirmClaim,
  confirmClaimWithNewSpool,
  confirmPrinterSetup,
  deriveBambuColorCode,
  dismissPrompt,
  getClaimOptions,
  getPrinterSetupOptions,
  listOpenPrompts,
  listSlotSpoolCandidates,
  listTrayReadings,
} from "../claims";
import { BambuHttpClient, memoryLedger } from "../cloud-http";
import { encryptSecret, loadSecretsKey, TOKEN_AAD } from "../crypto";
import { PrinterSyncDomain, TRACKING_GAP_MS } from "../domain";
import { RESTORE_REVIEW_REASON } from "../restore";
import { saveAccount } from "../store";
import { getSpoolPrinterSyncView, listPrinterCards } from "../view";
import { MAX_TASK_LOOKUPS, matchCloudTask, parseCloudTask } from "../tasks";
import {
  acceptAmsValue,
  bookPrintJob,
  bookUnbookedSlot,
  dismissPrintJob,
  getAmsCrossCheck,
  listAmsDrift,
  listPrintJobs,
  listPrintUsage,
  recordPrintEnded,
} from "../usage";
import {
  delta,
  externalRfid,
  fourRfidTrays,
  insertRead,
  insertStart,
  P1S_SERIAL,
  p1sFull,
  printFailedResetPercent,
  printFinish,
  printPrepare,
  printRunning,
  remainDrop,
  removeSlot1,
  RFID_A,
  RFID_A_TRAY,
  RFID_B,
  RFID_B_TRAY,
  RFID_C,
  RFID_D,
  RFID_E,
} from "../__fixtures__/p1s-scenario";
import { fakeCloud, FAKE_TOKEN, FAKE_UID, type FakeRoute } from "./fake-cloud";

const ENV = { SPOOLROOM_SECRETS_KEY: "2e".repeat(32) };
const T0 = 1_800_000_000_000;

let t: TestDb;
let clock: number;
let timers: { fn: () => void; ms: number; cancelled: boolean }[];
let routes: Record<string, FakeRoute>;
let cloud: ReturnType<typeof fakeCloud>;
let domain: PrinterSyncDomain;

function makeDomain() {
  cloud = fakeCloud(routes);
  const http = new BambuHttpClient({ baseUrl: "https://api.example.test", fetchImpl: cloud.fetchImpl, ledger: memoryLedger(), now: () => clock });
  return new PrinterSyncDomain({
    getDb: () => t.db,
    now: () => clock,
    lookupDeps: { http, env: ENV, now: () => clock },
    setTimer: (fn, ms) => {
      const timer = { fn, ms, cancelled: false };
      timers.push(timer);
      return timer;
    },
    clearTimer: (x) => {
      (x as { cancelled: boolean }).cancelled = true;
    },
  });
}

beforeEach(() => {
  t = openTestDb();
  clock = T0;
  timers = [];
  routes = { "GET /v1/user-service/my/tasks": { json: { hits: [] } } };
  saveAccount(t.db, {
    email: "robin@example.test",
    uid: FAKE_UID,
    tokenCiphertext: encryptSecret(FAKE_TOKEN, loadSecretsKey(ENV)!, TOKEN_AAD),
    tokenObtainedAt: T0 - 1000,
    tokenExpiresAt: T0 + 80 * 86_400_000,
    devicesFetchedAt: T0,
  });
  domain = makeDomain();
});
afterEach(() => {
  domain.stop();
  t.close();
});

/** Feeds a report at the current clock and advances the clock by a second. */
function feed(payload: unknown, serial = P1S_SERIAL) {
  const out = domain.handleReport(serial, payload, clock);
  clock += 1000;
  return out;
}

function bambuCatalog() {
  const base = {
    source: "bambustudio" as const,
    brandName: "Bambu Lab",
    line: "PLA Basic",
    material: "PLA",
    colorType: "solid",
    diameterMm: null,
    density: null,
    nozzleTempMinC: null,
    nozzleTempMaxC: null,
    bedTempMinC: null,
    bedTempMaxC: null,
    emptySpoolWeightG: null,
    sizes: [],
    defaultNetWeightG: 1000,
    sourceUrl: null,
  };
  const records: CatalogRecord[] = [
    { ...base, sourceRef: "10100", colorName: "Jade White", hexes: ["#FFFFFF"], makerCode: "10100", bambuFilamentId: "GFA00", tagColorCode: "W1" },
    { ...base, sourceRef: "10400", colorName: "Yellow", hexes: ["#F4EE2A"], makerCode: "10400", bambuFilamentId: "GFA00", tagColorCode: "Y0" },
    { ...base, sourceRef: "11101", line: "PLA Matte", colorName: "Charcoal", hexes: ["#000000"], makerCode: "11101", bambuFilamentId: "GFA01", tagColorCode: "K1" },
  ];
  replaceCatalog(t.db, records, { versions: { bambustudio: { version: "test", etag: null, lastModified: null } } });
}

function bambuProducts() {
  const brand = createBrand(t.db, { name: "Bambu Lab", defaultEmptySpoolWeightG: 250 });
  const jade = createProduct(t.db, {
    brandId: brand.id,
    line: "PLA Basic",
    material: "PLA",
    colorName: "Jade White",
    storeHex: "#FFFFFF",
    bambuColorCode: "10100",
    bambuFilamentId: "GFA00",
    netWeightG: 1000,
    emptySpoolWeightG: 250,
  });
  const yellow = createProduct(t.db, {
    brandId: brand.id,
    line: "PLA Basic",
    material: "PLA",
    colorName: "Yellow",
    storeHex: "#F4EE2A",
    bambuColorCode: "10400",
    bambuFilamentId: "GFA00",
    netWeightG: 1000,
  });
  return { brand, jade, yellow };
}

function thirdParty() {
  const brand = createBrand(t.db, { name: "Polymaker", defaultEmptySpoolWeightG: 140 });
  const pla = createProduct(t.db, { brandId: brand.id, material: "PLA", colorName: "Lilac", storeHex: "#D357FE", netWeightG: 1000 });
  const petg = createProduct(t.db, { brandId: brand.id, material: "PETG", colorName: "Blue", storeHex: "#1F6FD0", netWeightG: 1000 });
  return { pla, petg };
}

/** First full frame, then the owner confirms the setup prompt (creates the printer). */
function setUpPrinter(opts: { printerId?: number } = {}) {
  feed(p1sFull());
  const [setup] = listOpenPrompts(t.db, { kind: "printer_setup" });
  expect(setup).toBeTruthy();
  const printer = confirmPrinterSetup(t.db, { promptId: setup.id, printerId: opts.printerId ?? null, name: "P1S" }, clock);
  return printer;
}

function slot(printerId: number, unit: number, tray: number) {
  return findSlotLocation(t.db, printerId, unit, tray)!;
}

function usageOf(spoolId: number) {
  return t.db.select().from(usageEvents).where(eq(usageEvents.spoolId, spoolId)).all();
}

function tasksReply(hits: unknown[]): FakeRoute {
  return { json: { total: hits.length, hits } };
}

/** Runs every armed (not cancelled) timer once, awaiting the lookups. */
async function runTimers() {
  const due = timers.filter((x) => !x.cancelled);
  timers = [];
  for (const x of due) {
    clock += x.ms;
    x.fn();
  }
  await Promise.all(domain.pendingLookups().map(() => Promise.resolve()));
  // Let the lookups' awaited fetches settle.
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
}

// ---------------------------------------------------------------------------

describe("printer setup (ask once)", () => {
  it("records readings but creates nothing until Robin confirms; then slots appear with the reported unit indexes", () => {
    feed(p1sFull());
    expect(t.db.select().from(printers).all()).toHaveLength(0);
    expect(listTrayReadings(t.db, P1S_SERIAL).filter((r) => r.occupied).map((r) => [r.unitIndex, r.trayIndex])).toEqual([
      [0, 0],
      [0, 1],
      [0, 3],
    ]);
    const prompts = listOpenPrompts(t.db);
    expect(prompts.map((p) => p.kind)).toEqual(["printer_setup"]);
    const opts = getPrinterSetupOptions(t.db, prompts[0].id);
    expect(opts.payload.units.map((u) => [u.unit, u.kind])).toEqual([
      [0, "ams"],
      [254, "external"],
    ]);

    // A second full frame does not open a second prompt.
    feed(p1sFull());
    expect(listOpenPrompts(t.db, { kind: "printer_setup" })).toHaveLength(1);

    const printer = confirmPrinterSetup(t.db, { promptId: prompts[0].id, name: "P1S" }, clock);
    expect(printer).toMatchObject({ cloudDeviceId: P1S_SERIAL, serial: P1S_SERIAL, name: "P1S" });
    const units = t.db.select().from(amsUnits).where(eq(amsUnits.printerId, printer.id)).all();
    expect(units.map((u) => [u.unitIndex, u.kind])).toEqual([
      [0, "ams"],
      [254, "external"],
    ]);
    expect(t.db.select().from(locations).where(eq(locations.printerId, printer.id)).all()).toHaveLength(5);
    // The replay asks about the three occupied slots: RFID claim + two third-party assigns.
    expect(listOpenPrompts(t.db).map((p) => [p.kind, p.trayIndex])).toEqual([
      ["claim", 0],
      ["assign", 1],
      ["assign", 3],
    ]);
  });

  it("links an existing Phase 1 printer, keeps its units and adopts a spool already in a third-party slot", () => {
    const { pla } = thirdParty();
    const p = createPrinter(t.db, { name: "Garage P1S", model: "P1S" });
    const { slots } = addAmsUnit(t.db, { printerId: p.id, kind: "ams" });
    const [spool] = createSpools(t.db, { productId: pla.id, status: "open", locationId: slots[3].id });
    expect(spool.status).toBe("loaded");

    const printer = setUpPrinter({ printerId: p.id });
    expect(printer.id).toBe(p.id);
    // External unit added; the AMS unit kept (same index 0).
    expect(t.db.select().from(amsUnits).where(eq(amsUnits.printerId, p.id)).all().map((u) => u.unitIndex)).toEqual([0, 254]);
    const asg = t.db.select().from(printerSyncSlotAssignments).all();
    expect(asg).toMatchObject([{ locationId: slots[3].id, spoolId: spool.id, source: "adopted", fingerprint: "GFL99|PLA|#D357FEFF" }]);
    expect(listOpenPrompts(t.db, { kind: "assign" }).map((x) => x.trayIndex)).toEqual([1]);
  });

  it("a dismissed setup stays dismissed for the same units", () => {
    feed(p1sFull());
    const [setup] = listOpenPrompts(t.db, { kind: "printer_setup" });
    dismissPrompt(t.db, setup.id, clock);
    const fresh = makeDomain();
    domain.stop();
    domain = fresh;
    feed(p1sFull());
    expect(listOpenPrompts(t.db, { kind: "printer_setup" })).toHaveLength(0);
  });
});

describe("RFID claims", () => {
  it("derives the 5-digit code from tray_id_name via the catalog, ranks candidates and never links silently", () => {
    bambuCatalog();
    const { jade, yellow } = bambuProducts();
    const sealed = createSpools(t.db, { productId: jade.id, status: "sealed" })[0];
    const opened = createSpools(t.db, { productId: jade.id, status: "open" })[0];
    createSpools(t.db, { productId: yellow.id, status: "open" });
    expect(deriveBambuColorCode(t.db, "GFA00", "A00-W01")).toBe("10100");
    expect(deriveBambuColorCode(t.db, "GFA00", "A00-Z9")).toBeNull();

    setUpPrinter();
    const [claim] = listOpenPrompts(t.db, { kind: "claim" });
    expect(getSpool(t.db, opened.id)!.bambuTrayUuid).toBeNull();
    const opts = getClaimOptions(t.db, claim.id);
    expect(opts.colorCode).toBe("10100");
    expect(opts.candidates.map((c) => [c.spool.code, c.match])).toEqual([
      [opened.code, "color_code"],
      [sealed.code, "color_code"],
    ]);
    expect(opts.catalog.map((c) => c.makerCode)).toEqual(["10100"]);

    const linked = confirmClaim(t.db, { promptId: claim.id, spoolId: sealed.id }, clock);
    expect(linked).toMatchObject({ bambuTrayUuid: RFID_A.uuid, tagUid: RFID_A.tagUid, status: "loaded" });
    expect(linked.locationId).toBe(slot(t.db.select().from(printers).get()!.id, 0, 0).id);
    expect(t.db.select().from(products).where(eq(products.id, jade.id)).get()!.amsHex).toBe("#FFFFFFFF");
    expect(t.db.select().from(printerSyncRfidTags).all().map((r) => r.tagUid)).toEqual([RFID_A.tagUid]);
    // Remaining takes the AMS reading (80 % of 1000 g), written by the printer.
    expect(linked).toMatchObject({ remainingG: 800, remainingSource: "ams" });
    expect(usageOf(sealed.id).map((e) => [e.kind, e.remainingG, e.amsPercent, e.byPrinter, e.createdByMemberId])).toEqual([
      ["initial", 1000, null, null, null],
      ["ams_sync", 800, 80, true, null],
    ]);
    expect(listOpenPrompts(t.db, { kind: "claim" })).toHaveLength(0);
  });

  it("auto-claims a linked spool wherever it shows up; removal sends it to open with its last slot kept", () => {
    const { jade } = bambuProducts();
    const spool = createSpools(t.db, { productId: jade.id, status: "sealed" })[0];
    const printer = setUpPrinter();
    const [claim] = listOpenPrompts(t.db, { kind: "claim" });
    confirmClaim(t.db, { promptId: claim.id, spoolId: spool.id }, clock);

    // Pull it out of slot 0...
    feed(delta({ ams: { tray_exist_bits: "a", ams: [{ id: "0", tray: [{ id: "0" }] }] } }));
    let s = getSpool(t.db, spool.id)!;
    expect(s).toMatchObject({ status: "open", locationId: null, lastSlotLocationId: slot(printer.id, 0, 0).id });

    // ...and into slot 2 (other side of the spool: other tag uid, same tray uuid).
    feed(delta({ ams: { tray_exist_bits: "e", tray_reading_bits: "4" } }));
    feed(delta({ ams: { ams: [{ id: "0", tray: [{ ...RFID_A_TRAY(2, 79), tag_uid: RFID_A.tagUidOtherSide }] }], tray_reading_bits: "0" } }));
    s = getSpool(t.db, spool.id)!;
    expect(s).toMatchObject({ status: "loaded", locationId: slot(printer.id, 0, 2).id });
    expect(listOpenPrompts(t.db, { kind: "claim" })).toHaveLength(0);
    expect(t.db.select().from(printerSyncRfidTags).all().map((r) => r.tagUid).sort()).toEqual([RFID_A.tagUid, RFID_A.tagUidOtherSide].sort());
  });

  it("waits for the RFID read to finish before asking, then 'New spool' adds it from the catalog at the AMS reading", () => {
    bambuCatalog();
    const printer = setUpPrinter();
    feed(insertStart());
    expect(listOpenPrompts(t.db, { kind: "claim" }).map((p) => p.trayIndex)).toEqual([0]);
    feed(insertRead());
    const claim = listOpenPrompts(t.db, { kind: "claim" }).find((p) => p.trayIndex === 2)!;
    const opts = getClaimOptions(t.db, claim.id);
    expect(opts.colorCode).toBe("11101");
    const created = confirmClaimWithNewSpool(t.db, { promptId: claim.id, catalogItemId: opts.catalog[0].catalogItemId }, clock);
    // 95 % of the 1000 g net weight, source "ams"; one "initial" event that says so.
    expect(created).toMatchObject({ status: "loaded", locationId: slot(printer.id, 0, 2).id, bambuTrayUuid: RFID_B.uuid, remainingG: 950, initialNetG: 1000, remainingSource: "ams" });
    expect(usageOf(created.id)).toMatchObject([{ kind: "initial", remainingG: 950, amsPercent: 95, note: "From the AMS reading (95%)" }]);
    const product = t.db.select().from(products).where(eq(products.id, created.productId)).get()!;
    expect(product).toMatchObject({ colorName: "Charcoal", bambuColorCode: "11101", amsHex: "#000000FF" });
  });

  it("a different RFID spool (or none) read in a slot moves the linked spool SPOOLROOM had there out", () => {
    const { jade } = bambuProducts();
    const [a] = createSpools(t.db, { productId: jade.id, status: "sealed" });
    const printer = setUpPrinter();
    confirmClaim(t.db, { promptId: listOpenPrompts(t.db, { kind: "claim" })[0].id, spoolId: a.id }, clock);
    // Swapped while SPOOLROOM wasn't listening: slot 0 now reads spool B.
    domain.connectionReset(clock);
    const full = p1sFull();
    (full.print.ams.ams[0].tray as unknown[])[0] = { ...RFID_A_TRAY(0, 50), tray_uuid: RFID_B.uuid, tag_uid: RFID_B.tagUid };
    feed(full);
    expect(getSpool(t.db, a.id)).toMatchObject({ status: "open", locationId: null, lastSlotLocationId: slot(printer.id, 0, 0).id });
    expect(listOpenPrompts(t.db, { kind: "claim" }).map((p) => (p.payload as { identity: { trayUuid: string } }).identity.trayUuid)).toEqual([RFID_B.uuid]);

    // The owner puts spool A into slot 3 by hand (its tag faced away); when slot 3 next reports a
    // tag-less spool, A leaves and the owner is asked, with A offered again.
    assignSpoolToSlot(t.db, { locationId: slot(printer.id, 0, 3).id, spoolId: a.id }, clock);
    expect(getSpool(t.db, a.id)!.locationId).toBe(slot(printer.id, 0, 3).id);
    feed(delta({ ams: { ams: [{ id: "0", tray: [{ id: "3", tray_color: "FFFFFFFF" }] }] } }));
    expect(getSpool(t.db, a.id)!.locationId).toBeNull();
    expect(listOpenPrompts(t.db, { kind: "assign" }).find((p) => p.trayIndex === 3)!.payload).toMatchObject({ previousSpoolId: a.id });
  });

  it("an archived spool's tag read again can go to another spool (the archived one lets go of it)", () => {
    const { jade } = bambuProducts();
    const [old, fresh] = createSpools(t.db, { productId: jade.id, status: "sealed", quantity: 2 });
    setUpPrinter();
    confirmClaim(t.db, { promptId: listOpenPrompts(t.db, { kind: "claim" })[0].id, spoolId: old.id }, clock);
    feed(delta({ ams: { tray_exist_bits: "a", ams: [{ id: "0", tray: [{ id: "0" }] }] } }));
    archiveSpool(t.db, old.id, new Date(clock));
    feed(delta({ ams: { tray_exist_bits: "b", tray_reading_bits: "1" } }));
    feed(delta({ ams: { ams: [{ id: "0", tray: [RFID_A_TRAY(0, 100)] }], tray_reading_bits: "0" } }));
    const claim = listOpenPrompts(t.db, { kind: "claim" }).find((p) => p.trayIndex === 0)!;
    expect(claim.payload).toMatchObject({ linkedSpoolId: old.id, archived: true });
    confirmClaim(t.db, { promptId: claim.id, spoolId: fresh.id }, clock);
    expect(getSpool(t.db, fresh.id)).toMatchObject({ bambuTrayUuid: RFID_A.uuid, status: "loaded" });
    expect(getSpool(t.db, old.id)).toMatchObject({ bambuTrayUuid: null, status: "archived" });
    expect(t.db.select().from(printerSyncRfidTags).all().every((r) => r.spoolId === fresh.id)).toBe(true);
  });

  it("an archived spool's tag can also become a new spool from the catalog", () => {
    bambuCatalog();
    const { jade } = bambuProducts();
    const [old] = createSpools(t.db, { productId: jade.id, status: "sealed" });
    setUpPrinter();
    confirmClaim(t.db, { promptId: listOpenPrompts(t.db, { kind: "claim" })[0].id, spoolId: old.id }, clock);
    feed(delta({ ams: { tray_exist_bits: "a", ams: [{ id: "0", tray: [{ id: "0" }] }] } }));
    archiveSpool(t.db, old.id, new Date(clock));
    feed(delta({ ams: { tray_exist_bits: "b", tray_reading_bits: "1" } }));
    feed(delta({ ams: { ams: [{ id: "0", tray: [RFID_A_TRAY(0, 100)] }], tray_reading_bits: "0" } }));
    const claim = listOpenPrompts(t.db, { kind: "claim" }).find((p) => p.trayIndex === 0)!;
    const opts = getClaimOptions(t.db, claim.id);
    const created = confirmClaimWithNewSpool(t.db, { promptId: claim.id, catalogItemId: opts.catalog[0].catalogItemId }, clock);
    expect(created).toMatchObject({ bambuTrayUuid: RFID_A.uuid, status: "loaded" });
    expect(getSpool(t.db, old.id)!.bambuTrayUuid).toBeNull();
  });

  it("a tag-less spool SPOOLROOM had in a slot leaves when an RFID spool of another material is read there", () => {
    const { petg } = thirdParty();
    const [blue] = createSpools(t.db, { productId: petg.id, status: "open" });
    const printer = setUpPrinter();
    const slot1 = slot(printer.id, 0, 1);
    assignSpoolToSlot(t.db, { locationId: slot1.id, spoolId: blue.id }, clock);
    // Swapped while SPOOLROOM wasn't listening: slot 1 now reads an RFID PLA spool.
    feed(delta({ ams: { ams: [{ id: "0", tray: [RFID_B_TRAY(1, 95)] }], tray_is_bbl_bits: "3" } }));
    expect(getSpool(t.db, blue.id)).toMatchObject({ status: "open", locationId: null, lastSlotLocationId: slot1.id });
    expect(listOpenPrompts(t.db, { kind: "claim" }).map((p) => p.trayIndex)).toContain(1);
  });

  it("refuses to link a uuid twice", () => {
    const { jade } = bambuProducts();
    const [a, b] = createSpools(t.db, { productId: jade.id, status: "sealed", quantity: 2 });
    setUpPrinter();
    const [claim] = listOpenPrompts(t.db, { kind: "claim" });
    t.db.update(spools).set({ bambuTrayUuid: RFID_A.uuid }).where(eq(spools.id, a.id)).run();
    expect(() => confirmClaim(t.db, { promptId: claim.id, spoolId: b.id }, clock)).toThrow(/already linked to S-0001/);
  });
});

describe("third-party slots", () => {
  it("'This slot holds ...' is sticky until the tray's color changes, then asks again", () => {
    const { pla, petg } = thirdParty();
    const [lilac] = createSpools(t.db, { productId: pla.id, status: "open" });
    const [blue] = createSpools(t.db, { productId: petg.id, status: "sealed" });
    const printer = setUpPrinter();
    const slot3 = slot(printer.id, 0, 3);

    const cands = listSlotSpoolCandidates(t.db, slot3.id);
    expect(cands[0]).toMatchObject({ spool: { id: lilac.id }, matches: true });
    assignSpoolToSlot(t.db, { locationId: slot3.id, spoolId: lilac.id }, clock);
    expect(getSpool(t.db, lilac.id)).toMatchObject({ status: "loaded", locationId: slot3.id });
    expect(listOpenPrompts(t.db, { kind: "assign" }).map((p) => p.trayIndex)).toEqual([1]);

    // Same tray again (full frame): kept, no new question.
    feed(p1sFull());
    expect(getSpool(t.db, lilac.id)!.locationId).toBe(slot3.id);
    expect(listOpenPrompts(t.db, { kind: "assign" }).map((p) => p.trayIndex)).toEqual([1]);

    // The owner changes the slot's color in Handy: the old assignment ends and SPOOLROOM asks again.
    feed(delta({ ams: { ams: [{ id: "0", tray: [{ id: "3", tray_color: "1F6FD0FF", tray_type: "PETG", tray_info_idx: "GFG99" }] }] } }));
    expect(getSpool(t.db, lilac.id)).toMatchObject({ status: "open", locationId: null, lastSlotLocationId: slot3.id });
    const ask = listOpenPrompts(t.db, { kind: "assign" }).find((p) => p.trayIndex === 3)!;
    expect(ask.payload).toMatchObject({ previousSpoolId: lilac.id, type: "PETG" });
    expect(listSlotSpoolCandidates(t.db, slot3.id)[0].spool.id).toBe(blue.id);
    assignSpoolToSlot(t.db, { locationId: slot3.id, spoolId: blue.id }, clock);
    expect(getSpool(t.db, blue.id)).toMatchObject({ status: "loaded", locationId: slot3.id });
  });

  it("removal frees the slot; clearSlot unloads by hand; assignment works with printer sync off", () => {
    const { pla, petg } = thirdParty();
    const [blue] = createSpools(t.db, { productId: petg.id, status: "open" });
    const printer = setUpPrinter();
    const slot1 = slot(printer.id, 0, 1);
    assignSpoolToSlot(t.db, { locationId: slot1.id, spoolId: blue.id }, clock);
    feed(removeSlot1());
    expect(getSpool(t.db, blue.id)).toMatchObject({ status: "open", locationId: null, lastSlotLocationId: slot1.id });
    // The assignment stays as memory for the reinsertion (sticky until the fingerprint changes).
    expect(t.db.select().from(printerSyncSlotAssignments).where(eq(printerSyncSlotAssignments.locationId, slot1.id)).get()).toMatchObject({ spoolId: blue.id });

    // A printer that was never linked to Bambu: assignment is a plain move with no fingerprint yet.
    const other = createPrinter(t.db, { name: "A1 mini", model: "A1 mini" });
    const { slots } = addAmsUnit(t.db, { printerId: other.id, kind: "ams_lite" });
    const [lilac] = createSpools(t.db, { productId: pla.id, status: "sealed" });
    expect(assignSpoolToSlot(t.db, { locationId: slots[0].id, spoolId: lilac.id }, clock).fingerprint).toBeNull();
    expect(clearSlot(t.db, slots[0].id, clock).map((s) => s.id)).toEqual([lilac.id]);
    expect(getSpool(t.db, lilac.id)).toMatchObject({ status: "open", lastSlotLocationId: slots[0].id });
  });
});

describe("third-party reinsertion", () => {
  const petgTray = () => (p1sFull().print.ams.ams[0].tray as unknown[])[1];

  it("pulling a third-party spool out and putting the same one back restores it without asking", () => {
    const { petg } = thirdParty();
    const [blue] = createSpools(t.db, { productId: petg.id, status: "open" });
    const printer = setUpPrinter();
    const slot1 = slot(printer.id, 0, 1);
    assignSpoolToSlot(t.db, { locationId: slot1.id, spoolId: blue.id }, clock);
    feed(removeSlot1());
    expect(getSpool(t.db, blue.id)!.locationId).toBeNull();
    feed(delta({ ams: { tray_exist_bits: "b", ams: [{ id: "0", tray: [petgTray()] }] } }));
    expect(getSpool(t.db, blue.id)).toMatchObject({ status: "loaded", locationId: slot1.id });
    expect(listOpenPrompts(t.db, { kind: "assign" }).filter((p) => p.trayIndex === 1)).toHaveLength(0);
  });

  it("asks again (offering the old spool) when that spool was used up or moved meanwhile", () => {
    const { petg } = thirdParty();
    const [blue] = createSpools(t.db, { productId: petg.id, status: "open" });
    const printer = setUpPrinter();
    assignSpoolToSlot(t.db, { locationId: slot(printer.id, 0, 1).id, spoolId: blue.id }, clock);
    feed(removeSlot1());
    changeSpoolStatus(t.db, blue.id, "empty", new Date(clock));
    feed(delta({ ams: { tray_exist_bits: "b", ams: [{ id: "0", tray: [petgTray()] }] } }));
    expect(getSpool(t.db, blue.id)!.locationId).toBeNull();
    expect(listOpenPrompts(t.db, { kind: "assign" }).find((p) => p.trayIndex === 1)!.payload).toMatchObject({ previousSpoolId: blue.id });
  });
});

describe("inventory restore", () => {
  it("wiping or restoring the inventory turns open print jobs into review items without spool references", () => {
    const { jade } = bambuProducts();
    const [spool] = createSpools(t.db, { productId: jade.id, status: "sealed" });
    setUpPrinter();
    confirmClaim(t.db, { promptId: listOpenPrompts(t.db, { kind: "claim" })[0].id, spoolId: spool.id }, clock);
    feed(printPrepare());
    wipeInventory(t.db);
    const [job] = listPrintJobs(t.db);
    expect(job).toMatchObject({ status: "needs_review", reviewReason: RESTORE_REVIEW_REASON });
    expect(job.snapshot).toEqual([]);
    expect(listOpenPrompts(t.db, { kind: "print_review" })).toHaveLength(1);
    for (const p of listOpenPrompts(t.db)) {
      expect(p.payload).not.toHaveProperty("linkedSpoolId");
      expect(p.payload).not.toHaveProperty("previousSpoolId");
    }
  });
});

describe("per-print grams", () => {
  function loadedSetup() {
    const { jade } = bambuProducts();
    const { pla } = thirdParty();
    const [rfid] = createSpools(t.db, { productId: jade.id, status: "sealed" });
    const [lilac] = createSpools(t.db, { productId: pla.id, status: "open" });
    const printer = setUpPrinter();
    // The RFID spool is full by the AMS too, so the link keeps its 1000 g.
    feed(remainDrop(100));
    confirmClaim(t.db, { promptId: listOpenPrompts(t.db, { kind: "claim" })[0].id, spoolId: rfid.id }, clock);
    assignSpoolToSlot(t.db, { locationId: slot(printer.id, 0, 3).id, spoolId: lilac.id }, clock);
    return { rfid, lilac, printer };
  }

  const task = (over: Record<string, unknown> = {}) => ({
    id: 700001,
    deviceId: P1S_SERIAL,
    status: 2,
    title: "Cable clip",
    weight: 16.5,
    amsDetailMapping: [
      { ams: 0, weight: 12.5, filamentId: "GFA00", filamentType: "PLA", sourceColor: "FFFFFFFF", targetColor: "FFFFFFFF" },
      { ams: 3, weight: 4, filamentId: "GFL99", filamentType: "PLA", sourceColor: "D357FEFF", targetColor: "D357FEFF" },
    ],
    ...over,
  });

  it("snapshots the slots at start and books each slot's slicer grams to that spool once, however often the end arrives", async () => {
    const { rfid, lilac } = loadedSetup();
    feed(printPrepare());
    const [job] = listPrintJobs(t.db);
    expect(job).toMatchObject({ status: "running", taskId: "700001", observedFromStart: true });
    expect(job.snapshot.filter((s) => s.spoolId).map((s) => [s.flat, s.spoolId])).toEqual([
      [0, rfid.id],
      [3, lilac.id],
    ]);
    feed(printRunning(30, 40, "0"));
    feed(printRunning(60, 70, "3"));
    const end = feed(printFinish());
    expect(end.lookups).toEqual([job.id]);
    expect(timers.map((x) => x.ms)).toEqual([15_000]);

    routes["GET /v1/user-service/my/tasks"] = tasksReply([task({ id: 699999, weight: 99 }), task()]);
    await runTimers();
    const call = cloud.calls.find((c) => c.path === "/v1/user-service/my/tasks")!;
    expect(call.query).toMatchObject({ deviceId: P1S_SERIAL, limit: "10" });
    expect(call.headers["user-agent"]).toMatch(/^SPOOLROOM\//);

    const booked = listPrintJobs(t.db)[0];
    expect(booked).toMatchObject({ status: "booked", cloudTaskId: "700001", cloudWeightG: 16.5 });
    expect(getSpool(t.db, rfid.id)).toMatchObject({ remainingG: 987.5, remainingSource: "estimate" });
    expect(getSpool(t.db, lilac.id)!.remainingG).toBe(996);
    const ev = usageOf(rfid.id).find((e) => e.printTaskId)!;
    expect(ev).toMatchObject({ kind: "manual", gramsDelta: -12.5, remainingG: 987.5, printTaskId: "700001" });
    expect(ev.note).toMatch(/Print “Cable clip”: 12\.5 g, slicer estimate/);

    // Double delivery: the end again, a lookup again, a booking again: nothing new.
    feed(printFinish());
    expect(recordPrintEnded(t.db, { type: "PrintEnded", serial: P1S_SERIAL, at: clock, result: "FINISH", endReason: "state", taskId: "700001", subtaskId: "700002", subtaskName: "Cable clip", startedAt: job.startedAt, observedFromStart: true, lastPercent: 100, lastLayer: 120, totalLayers: 120, startSnapshot: null, mapping: null, traysUsed: [] }).lookup).toBe(false);
    expect(await domain.runLookup(job.id)).toEqual({ kind: "skipped" });
    bookPrintJob(t.db, job.id, parseCloudTask(task())!, clock);
    expect(usageOf(rfid.id).filter((e) => e.printTaskId)).toHaveLength(1);
    expect(t.db.select().from(printerSyncPrintUsage).all()).toHaveLength(2);
    expect(cloud.calls.filter((c) => c.path === "/v1/user-service/my/tasks")).toHaveLength(1);
  });

  it("scales a failed print by the last progress seen and marks it an estimate", async () => {
    const { rfid } = loadedSetup();
    feed(printPrepare());
    feed(printRunning(40, 50, "0"));
    feed(printFailedResetPercent());
    const [job] = listPrintJobs(t.db);
    expect(job).toMatchObject({ status: "awaiting_task", result: "FAILED", lastPercent: 40 });
    routes["GET /v1/user-service/my/tasks"] = tasksReply([task({ status: 3, amsDetailMapping: [{ ams: 0, weight: 20, filamentType: "PLA" }] })]);
    await runTimers();
    expect(getSpool(t.db, rfid.id)!.remainingG).toBe(992);
    const ev = usageOf(rfid.id).find((e) => e.printTaskId)!;
    expect(ev.note).toMatch(/8 g, slicer estimate \(40% of 20 g, print failed\)/);
    expect(listPrintUsage(t.db, job.id)[0]).toMatchObject({ grams: 8, factor: 0.4, status: "booked" });
  });

  it("a print without a cloud task becomes a review item right away (no lookup)", () => {
    loadedSetup();
    feed(delta({ gcode_state: "PREPARE", task_id: "0", subtask_id: "0", subtask_name: "From SD card", mc_percent: 0 }));
    feed(printRunning(50, 10, "0"));
    const out = feed(printFinish());
    expect(out.lookups).toEqual([]);
    const [job] = listPrintJobs(t.db);
    expect(job).toMatchObject({ status: "needs_review", taskId: null });
    expect(listOpenPrompts(t.db, { kind: "print_review" })).toHaveLength(1);
    // Same end delivered again: still one job, one prompt.
    feed(printFinish());
    expect(listPrintJobs(t.db)).toHaveLength(1);
    dismissPrintJob(t.db, job.id, clock);
    expect(listOpenPrompts(t.db, { kind: "print_review" })).toHaveLength(0);
  });

  it("retries a bounded number of times, then asks for review; a Cloudflare block asks at once", async () => {
    loadedSetup();
    feed(printPrepare());
    feed(printFinish());
    for (let i = 0; i < MAX_TASK_LOOKUPS; i++) await runTimers();
    expect(timers).toHaveLength(0);
    expect(cloud.calls.filter((c) => c.path === "/v1/user-service/my/tasks")).toHaveLength(MAX_TASK_LOOKUPS);
    expect(listPrintJobs(t.db)[0]).toMatchObject({ status: "needs_review", fetchAttempts: MAX_TASK_LOOKUPS });

    // A second print: Cloudflare challenge -> review, no retry.
    feed(delta({ gcode_state: "PREPARE", task_id: "800001", subtask_id: "800002", subtask_name: "Hook", mc_percent: 0 }));
    feed(printFinish());
    routes["GET /v1/user-service/my/tasks"] = { status: 403, body: "<html><title>Just a moment...</title>cloudflare</html>", headers: { "cf-mitigated": "challenge" } };
    await runTimers();
    expect(timers).toHaveLength(0);
    expect(listPrintJobs(t.db)[0]).toMatchObject({ taskId: "800001", status: "needs_review" });
  });

  it("a weigh-in after the print started wins: that spool's share is skipped", async () => {
    const { rfid, lilac } = loadedSetup();
    feed(printPrepare());
    recordWeighIn(t.db, { spoolId: lilac.id, grossG: 1100 }, new Date(clock));
    feed(printFinish());
    routes["GET /v1/user-service/my/tasks"] = tasksReply([task()]);
    await runTimers();
    expect(getSpool(t.db, lilac.id)).toMatchObject({ remainingG: 960, remainingSource: "weigh_in" });
    expect(getSpool(t.db, rfid.id)!.remainingG).toBe(987.5);
    const rows = listPrintUsage(t.db, listPrintJobs(t.db)[0].id);
    expect(rows.find((r) => r.trayIndex === 3)).toMatchObject({ status: "skipped" });
    expect(listPrintJobs(t.db)[0].status).toBe("booked");
  });

  it("splits by progress when the AMS switched to a backup slot, and flags the print", async () => {
    const { jade } = bambuProducts();
    const printer = setUpPrinter();
    const [a, b] = createSpools(t.db, { productId: jade.id, status: "open", quantity: 2 });
    feed(remainDrop(100));
    assignSpoolToSlot(t.db, { locationId: slot(printer.id, 0, 0).id, spoolId: a.id }, clock);
    assignSpoolToSlot(t.db, { locationId: slot(printer.id, 0, 1).id, spoolId: b.id }, clock);
    feed(printPrepare());
    feed(printRunning(10, 5, "0"));
    feed(printRunning(60, 70, "1")); // runout: backup slot 1 takes over at 60 %
    feed(printFinish());
    routes["GET /v1/user-service/my/tasks"] = tasksReply([task({ amsDetailMapping: [{ ams: 0, weight: 50 }] })]);
    await runTimers();
    expect(getSpool(t.db, a.id)!.remainingG).toBe(970);
    expect(getSpool(t.db, b.id)!.remainingG).toBe(980);
    const job = listPrintJobs(t.db)[0];
    expect(job.status).toBe("needs_review");
    expect(job.reviewReason).toMatch(/backup slot/);
  });

  it("a slot with no spool at the start stays unbooked until Robin picks one", async () => {
    const { rfid } = loadedSetup();
    feed(printPrepare());
    feed(printFinish());
    routes["GET /v1/user-service/my/tasks"] = tasksReply([task({ amsDetailMapping: [{ ams: 0, weight: 10 }, { ams: 1, weight: 5, filamentType: "PETG" }] })]);
    await runTimers();
    const job = listPrintJobs(t.db)[0];
    expect(job.status).toBe("needs_review");
    expect(getSpool(t.db, rfid.id)!.remainingG).toBe(990);
    const unbooked = listPrintUsage(t.db, job.id).find((u) => u.status === "unbooked")!;
    expect(unbooked).toMatchObject({ trayIndex: 1, grams: 5 });
    const blueId = t.db.select().from(products).where(eq(products.material, "PETG")).get()!.id;
    const [blue] = createSpools(t.db, { productId: blueId, status: "open" });
    bookUnbookedSlot(t.db, { jobId: job.id, unit: 0, tray: 1, spoolId: blue.id }, clock);
    expect(getSpool(t.db, blue.id)!.remainingG).toBe(995);
    expect(listPrintJobs(t.db)[0].status).toBe("booked");
    expect(listOpenPrompts(t.db, { kind: "print_review" })).toHaveLength(0);
  });

  it("an automatic booking is the printer's; a slot booked from the review is the person's", async () => {
    const { rfid } = loadedSetup();
    feed(printPrepare());
    feed(printFinish());
    routes["GET /v1/user-service/my/tasks"] = tasksReply([task({ amsDetailMapping: [{ ams: 0, weight: 10 }, { ams: 1, weight: 5, filamentType: "PETG" }] })]);
    await runTimers();
    expect(usageOf(rfid.id).find((e) => e.printTaskId)).toMatchObject({ byPrinter: true, createdByMemberId: null });
    const job = listPrintJobs(t.db)[0];
    const blueId = t.db.select().from(products).where(eq(products.material, "PETG")).get()!.id;
    const [blue] = createSpools(t.db, { productId: blueId, status: "open" });
    bookUnbookedSlot(t.db, { jobId: job.id, unit: 0, tray: 1, spoolId: blue.id }, clock, MEMBER);
    expect(usageOf(blue.id).find((e) => e.printTaskId)).toMatchObject({ byPrinter: null, createdByMemberId: MEMBER });
  });

  it("survives a restart mid-print: the saved parser state ends the job", async () => {
    const { rfid } = loadedSetup();
    feed(printPrepare());
    feed(printRunning(50, 60, "0"));
    domain.stop();
    domain = makeDomain();
    const out = feed(printFinish());
    expect(out.events.map((e) => e.type)).toContain("PrintEnded");
    routes["GET /v1/user-service/my/tasks"] = tasksReply([task({ amsDetailMapping: [{ ams: 0, weight: 10 }] })]);
    await runTimers();
    expect(getSpool(t.db, rfid.id)!.remainingG).toBe(990);
  });

  it("a task id that only arrives after PREPARE is adopted: one job, its start snapshot kept, booked once", async () => {
    const { rfid, lilac } = loadedSetup();
    feed(delta({ gcode_state: "PREPARE", task_id: "0", subtask_id: "0", subtask_name: "Cable clip", mc_percent: 0, layer_num: 0, total_layer_num: 120 }));
    expect(listPrintJobs(t.db)[0]).toMatchObject({ status: "running", taskId: null, observedFromStart: true });
    feed(delta({ gcode_state: "RUNNING", task_id: "700001", subtask_id: "700002", mc_percent: 5, layer_num: 6, ams: { tray_now: "0" } }));
    expect(listPrintJobs(t.db)).toHaveLength(1);
    expect(listPrintJobs(t.db)[0]).toMatchObject({ status: "running", taskId: "700001" });
    feed(printRunning(60, 70, "3"));
    const end = feed(printFinish());
    const jobs = listPrintJobs(t.db);
    expect(jobs).toHaveLength(1);
    expect(end.lookups).toEqual([jobs[0].id]);
    expect(jobs[0].snapshot.filter((x) => x.spoolId).map((x) => x.spoolId)).toEqual([rfid.id, lilac.id]);
    routes["GET /v1/user-service/my/tasks"] = tasksReply([task()]);
    await runTimers();
    expect(listPrintJobs(t.db)).toHaveLength(1);
    expect(listPrintJobs(t.db)[0]).toMatchObject({ status: "booked", observedFromStart: true });
    expect(getSpool(t.db, rfid.id)!.remainingG).toBe(987.5);
    expect(usageOf(rfid.id).filter((e) => e.printTaskId)).toHaveLength(1);
  });

  it("a manual remaining edit or an accepted AMS value after the start wins like a weigh-in", async () => {
    const { rfid, lilac } = loadedSetup();
    feed(printPrepare());
    setRemainingManually(t.db, { spoolId: lilac.id, remainingG: 900 }, new Date(clock));
    clock += 1000;
    feed(printFinish());
    routes["GET /v1/user-service/my/tasks"] = tasksReply([task()]);
    await runTimers();
    expect(getSpool(t.db, lilac.id)!.remainingG).toBe(900);
    expect(getSpool(t.db, rfid.id)!.remainingG).toBe(987.5);
    const rows = listPrintUsage(t.db, listPrintJobs(t.db)[0].id);
    expect(rows.find((r) => r.trayIndex === 3)).toMatchObject({ status: "skipped" });
  });

  it("an RFID slot whose spool wasn't linked to that tag yet is left for Robin, not booked to another spool", async () => {
    const { jade } = bambuProducts();
    const printer = setUpPrinter();
    const [a] = createSpools(t.db, { productId: jade.id, status: "open" });
    // Spool A was moved to the RFID slot on its spool page (a plain move, the tag never confirmed).
    moveSpool(t.db, a.id, slot(printer.id, 0, 0).id, new Date(clock));
    feed(printPrepare());
    feed(printFinish());
    routes["GET /v1/user-service/my/tasks"] = tasksReply([task({ amsDetailMapping: [{ ams: 0, weight: 12.5, filamentType: "PLA" }] })]);
    await runTimers();
    const job = listPrintJobs(t.db)[0];
    expect(listPrintUsage(t.db, job.id)[0]).toMatchObject({ status: "unbooked" });
    expect(listPrintUsage(t.db, job.id)[0].reason).toMatch(/RFID spool that wasn.t linked/);
    expect(getSpool(t.db, a.id)!.remainingG).toBe(1000);
  });

  it(`matches cloud tasks by task or subtask id and parses lenient numbers`, () => {
    const hits = [{ id: "123", status: "2", weight: "9.5", amsDetailMapping: [{ ams: "1", weight: "9.5" }, { bogus: true }] }];
    expect(matchCloudTask(hits, { taskId: "999", subtaskId: "123" })).toMatchObject({ id: "123", status: 2, weightG: 9.5, amsDetailMapping: [{ ams: 1, weightG: 9.5 }] });
    expect(matchCloudTask(hits, { taskId: null, subtaskId: null })).toBeNull();
    expect(parseCloudTask({ title: "no id" })).toBeNull();
  });
});

describe("catalog tag color codes", () => {
  it("the BambuStudio parser keeps color_code and the store normalizes zero padding", async () => {
    const { parseBambuStudio } = await import("@/lib/catalog/sources/bambustudio");
    const { normalizeTagColorCode } = await import("@/lib/catalog/store");
    const fixture = (await import("@/lib/catalog/sources/__fixtures__/bambustudio.sample.json")).default;
    const { records } = parseBambuStudio(fixture);
    expect(records.find((r) => r.sourceRef === "99001")?.tagColorCode).toBe("Z0");
    expect(normalizeTagColorCode("w01")).toBe("W1");
    expect(normalizeTagColorCode("K10")).toBe("K10");
    expect(normalizeTagColorCode("10100")).toBeNull();
  });
});

describe("AMS: RFID spools take the AMS reading and follow it", () => {
  const job = (grams: number, id = 700001) => ({ id, deviceId: P1S_SERIAL, status: 2, title: "Cable clip", weight: grams, amsDetailMapping: [{ ams: 0, weight: grams, filamentType: "PLA" }] });

  /** A Bambu spool claimed in slot 0 (the AMS reads `remain` %). */
  function claimed(remain = 80) {
    const { jade } = bambuProducts();
    const [spool] = createSpools(t.db, { productId: jade.id, status: "sealed" });
    const printer = setUpPrinter();
    if (remain !== 80) feed(remainDrop(remain));
    confirmClaim(t.db, { promptId: listOpenPrompts(t.db, { kind: "claim" })[0].id, spoolId: spool.id }, clock);
    clock += 1000;
    return { spool, printer, jade };
  }

  const syncs = (spoolId: number) => usageOf(spoolId).filter((e) => e.kind === "ams_sync");

  it("a tag linked by assigning the slot takes the AMS reading too; a weigh-in from before the link wins", () => {
    const { jade } = bambuProducts();
    const [a, b] = createSpools(t.db, { productId: jade.id, status: "sealed", quantity: 2 });
    recordWeighIn(t.db, { spoolId: b.id, grossG: 1200 }, new Date(clock)); // 950 g
    clock += 1000;
    const printer = setUpPrinter();
    assignSpoolToSlot(t.db, { locationId: slot(printer.id, 0, 0).id, spoolId: a.id }, clock);
    expect(getSpool(t.db, a.id)).toMatchObject({ bambuTrayUuid: RFID_A.uuid, remainingG: 800, remainingSource: "ams" });
    expect(syncs(a.id)).toMatchObject([{ remainingG: 800, amsPercent: 80, byPrinter: true, createdByMemberId: null }]);

    // Spool B was weighed: linking keeps the 950 g, and the gap shows as a badge (nothing written).
    clearSlot(t.db, slot(printer.id, 0, 0).id, clock);
    t.db.update(spools).set({ bambuTrayUuid: null }).where(eq(spools.id, a.id)).run();
    t.db.delete(printerSyncRfidTags).run();
    assignSpoolToSlot(t.db, { locationId: slot(printer.id, 0, 0).id, spoolId: b.id }, clock);
    expect(getSpool(t.db, b.id)).toMatchObject({ bambuTrayUuid: RFID_A.uuid, remainingG: 950, remainingSource: "weigh_in" });
    expect(syncs(b.id)).toEqual([]);
    expect(getAmsCrossCheck(t.db, b.id, clock)).toMatchObject({ mode: "anchored", amsG: 800, driftG: -150, drifting: true });
    feed(p1sFull());
    expect(syncs(b.id)).toEqual([]);
  });

  it("follows a settled AMS change beyond ±5 % (min 10 g) by the printer; within it nothing is written; remain_g wins", () => {
    const { spool } = claimed();
    expect(getSpool(t.db, spool.id)!.remainingG).toBe(800);
    feed(remainDrop(70));
    expect(getSpool(t.db, spool.id)).toMatchObject({ remainingG: 700, remainingSource: "ams" });
    expect(syncs(spool.id).at(-1)).toMatchObject({ remainingG: 700, gramsDelta: -100, amsPercent: 70, byPrinter: true, createdByMemberId: null, note: "Followed the AMS reading (70%)" });
    // 67 % = 670 g vs 700 g: 30 g is within 50 g.
    feed(remainDrop(67));
    expect(getSpool(t.db, spool.id)!.remainingG).toBe(700);
    expect(getAmsCrossCheck(t.db, spool.id, clock)).toMatchObject({ mode: "follow", amsG: 670, drifting: false });
    feed(delta({ ams: { ams: [{ id: "0", tray: [{ ...RFID_A_TRAY(0, 67), remain_g: 600 }] }] } }));
    expect(getSpool(t.db, spool.id)!.remainingG).toBe(600);
    expect(syncs(spool.id)).toHaveLength(3);
    expect(listAmsDrift(t.db, clock)).toEqual([]);
  });

  it("waits while a print runs or waits for its grams; a booked print and the AMS drop don't count twice", async () => {
    const { spool } = claimed(100);
    expect(getSpool(t.db, spool.id)!.remainingG).toBe(1000);
    feed(printPrepare());
    feed(printRunning(50, 60, "0"));
    feed(remainDrop(98));
    // A wildly different reading during the print still waits.
    feed(remainDrop(60));
    expect(getAmsCrossCheck(t.db, spool.id, clock)).toMatchObject({ suppressed: "print_pending", drifting: false });
    expect(listAmsDrift(t.db, clock)).toEqual([]);
    expect(() => acceptAmsValue(t.db, spool.id, clock)).toThrow(/print/i);
    feed(remainDrop(98));
    feed(printFinish());
    expect(syncs(spool.id)).toEqual([]);
    routes["GET /v1/user-service/my/tasks"] = tasksReply([job(20)]);
    await runTimers();
    expect(listPrintJobs(t.db)[0].status).toBe("booked");
    // Booked 20 g (980 g) and the AMS says 98 % (980 g): nothing more.
    expect(getSpool(t.db, spool.id)).toMatchObject({ remainingG: 980, remainingSource: "estimate" });
    feed(remainDrop(97));
    expect(syncs(spool.id)).toEqual([]);
    expect(usageOf(spool.id).map((e) => [e.kind, e.remainingG])).toEqual([
      ["initial", 1000],
      ["manual", 980],
    ]);
  });

  it("after a booking the reading is checked again, so drift the print didn't explain is followed", async () => {
    const { spool } = claimed(100);
    feed(printPrepare());
    feed(remainDrop(70));
    feed(printFinish());
    routes["GET /v1/user-service/my/tasks"] = tasksReply([job(20)]);
    await runTimers();
    // 1000 - 20 = 980 g booked, but the AMS says 700 g: followed right after the booking.
    expect(usageOf(spool.id).map((e) => [e.kind, e.remainingG, e.byPrinter])).toEqual([
      ["initial", 1000, null],
      ["manual", 980, true],
      ["ams_sync", 700, true],
    ]);
  });

  it("a frame that starts a print and moves the remain at once doesn't follow (the print books first)", () => {
    const { spool } = claimed();
    feed(delta({ gcode_state: "PREPARE", task_id: "700001", subtask_id: "700002", subtask_name: "Cable clip", mc_percent: 0, ams: { ams: [{ id: "0", tray: [RFID_A_TRAY(0, 60)] }] } }));
    expect(listPrintJobs(t.db)[0].status).toBe("running");
    expect(syncs(spool.id)).toHaveLength(1); // only the one from the link
    expect(getSpool(t.db, spool.id)!.remainingG).toBe(800);
  });

  it("a weigh-in wins: badge and 'Use AMS value', never an overwrite; AMS movement counts from it; using the AMS value follows again", () => {
    const { spool } = claimed();
    recordWeighIn(t.db, { spoolId: spool.id, grossG: 1200 }, new Date(clock)); // 950 g
    clock += 1000;
    // The AMS hasn't moved since: their number stands, no badge.
    expect(getAmsCrossCheck(t.db, spool.id, clock)).toMatchObject({ mode: "anchored", suppressed: "anchored", drifting: false });
    feed(p1sFull());
    // 2 % less: counted from the weigh-in (950 - 20 = 930), nothing written.
    feed(remainDrop(78));
    expect(getAmsCrossCheck(t.db, spool.id, clock)).toMatchObject({ mode: "anchored", suppressed: null, amsG: 930, rawAmsG: 780, drifting: false });
    // 10 % since the weigh-in is real drift: a badge, still not overwritten.
    feed(remainDrop(70));
    expect(getAmsCrossCheck(t.db, spool.id, clock)).toMatchObject({ amsG: 850, driftG: -100, drifting: true });
    expect(listAmsDrift(t.db, clock).map((c) => [c.spoolId, c.mode])).toEqual([[spool.id, "anchored"]]);
    expect(getSpool(t.db, spool.id)).toMatchObject({ remainingG: 950, remainingSource: "weigh_in" });
    expect(syncs(spool.id)).toHaveLength(1); // only the one from the link

    // "Use AMS value": 850 g by the person; from then on the spool follows the AMS (offset kept).
    acceptAmsValue(t.db, spool.id, clock, MEMBER);
    expect(syncs(spool.id).at(-1)).toMatchObject({ remainingG: 850, createdByMemberId: MEMBER, byPrinter: null });
    feed(remainDrop(69));
    expect(getSpool(t.db, spool.id)!.remainingG).toBe(850);
    feed(remainDrop(60));
    expect(getSpool(t.db, spool.id)!.remainingG).toBe(750);
    expect(syncs(spool.id).at(-1)).toMatchObject({ remainingG: 750, byPrinter: true });

    // A remaining set by hand wins the same way.
    setRemainingManually(t.db, { spoolId: spool.id, remainingG: 500 }, new Date(clock));
    clock += 1000;
    feed(remainDrop(40));
    expect(getSpool(t.db, spool.id)).toMatchObject({ remainingG: 500, remainingSource: "manual" });
  });

  it("third-party spools (remain -1) and RFID trays that report no remain are never touched", () => {
    const { pla, petg } = thirdParty();
    const [lilac] = createSpools(t.db, { productId: pla.id, status: "open" });
    const [blue] = createSpools(t.db, { productId: petg.id, status: "open" });
    const printer = setUpPrinter();
    assignSpoolToSlot(t.db, { locationId: slot(printer.id, 0, 3).id, spoolId: lilac.id }, clock);
    assignSpoolToSlot(t.db, { locationId: slot(printer.id, 0, 1).id, spoolId: blue.id }, clock);
    domain.stop();
    domain = makeDomain();
    feed(p1sFull());
    feed(delta({ nozzle_temper: 31 }));
    for (const s of [lilac, blue]) {
      expect(getAmsCrossCheck(t.db, s.id)).toBeNull();
      expect(usageOf(s.id).map((e) => e.kind)).toEqual(["initial"]);
      expect(getSpool(t.db, s.id)!.remainingG).toBe(1000);
    }
    // An RFID spool whose AMS doesn't estimate remain (-1) keeps its starting weight.
    const { jade } = bambuProducts();
    const [rfid] = createSpools(t.db, { productId: jade.id, status: "sealed" });
    feed(remainDrop(-1));
    confirmClaim(t.db, { promptId: listOpenPrompts(t.db, { kind: "claim" })[0].id, spoolId: rfid.id }, clock);
    feed(remainDrop(-1));
    expect(getSpool(t.db, rfid.id)).toMatchObject({ remainingG: 1000, remainingSource: "estimate" });
    expect(getAmsCrossCheck(t.db, rfid.id)).toBeNull();
  });

  /**
   * The owner's live state on 2026-12-12: a spool added from the claim prompt before this fix (1000 g,
   * only its "initial" event), the AMS reading 12 %, and a baseline row tied to the initial event.
   */
  function franksSpool() {
    const { jade } = bambuProducts();
    const printer = setUpPrinter();
    feed(remainDrop(13));
    feed(remainDrop(12));
    const [spool] = createSpools(t.db, { productId: jade.id, status: "open" }, new Date(clock));
    clock += 1000;
    t.db.update(spools).set({ bambuTrayUuid: RFID_A.uuid }).where(eq(spools.id, spool.id)).run();
    moveSpool(t.db, spool.id, slot(printer.id, 0, 0).id, new Date(clock));
    const initial = usageOf(spool.id)[0];
    t.db.insert(printerSyncAmsBaselines).values({ spoolId: spool.id, anchorEventId: initial.id, amsG: 130, remainingG: 1000, setAt: clock }).run();
    expect(usageOf(spool.id).map((e) => [e.kind, e.remainingG])).toEqual([["initial", 1000]]);
    expect(getSpool(t.db, spool.id)).toMatchObject({ remainingG: 1000, status: "loaded" });
    return { spool, printer };
  }

  it("Robin's spools: the card shows the gap, and the first report after the deploy brings them to the AMS value", () => {
    const { spool, printer } = franksSpool();
    // Before anything is written the cross-check tells the truth (the old code said "agrees").
    expect(getAmsCrossCheck(t.db, spool.id, clock)).toMatchObject({ mode: "follow", amsG: 120, driftG: -880, suppressed: null, drifting: true });
    expect(listAmsDrift(t.db, clock).map((c) => c.spoolId)).toEqual([spool.id]);

    // The deploy restarts the server; the printer's next report (nothing changed in the AMS) follows it.
    domain.stop();
    domain = makeDomain();
    const out = feed(delta({ nozzle_temper: 30 }));
    expect(out.amsFollowed).toEqual([spool.id]);
    expect(getSpool(t.db, spool.id)).toMatchObject({ remainingG: 120, remainingSource: "ams" });
    expect(usageOf(spool.id).at(-1)).toMatchObject({ kind: "ams_sync", remainingG: 120, gramsDelta: -880, amsPercent: 12, byPrinter: true, createdByMemberId: null, note: "Followed the AMS reading (12%)" });
    expect(listAmsDrift(t.db, clock)).toEqual([]);

    // The slot tile: "120 g · 12%", source AMS estimate; the detail card agrees.
    const tile = listPrinterCards(t.db)[0].units[0].slots[0];
    expect(tile.spool).toMatchObject({ code: spool.code, remainingG: 120, percent: 12, remainingSource: "ams" });
    expect(tile.drift).toMatchObject({ amsG: 120, amsPercent: 12, drifting: false, mode: "follow" });
    expect(getSpoolPrinterSyncView(t.db, spool.id)!.drift).toMatchObject({ amsG: 120, drifting: false, mode: "follow" });
    // Once only: more reports change nothing.
    feed(delta({ nozzle_temper: 31 }));
    clock += 61_000;
    feed(delta({ nozzle_temper: 32 }));
    expect(usageOf(spool.id).filter((e) => e.kind === "ams_sync")).toHaveLength(1);
    expect(printer.id).toBeGreaterThan(0);
  });

  it("Robin's spools: a settled AMS change brings them to the AMS value through the normal rule", () => {
    feed(delta({ nozzle_temper: 29 })); // this domain already did its first-report check
    const { spool } = franksSpool();
    feed(remainDrop(11));
    expect(getSpool(t.db, spool.id)).toMatchObject({ remainingG: 110, remainingSource: "ams" });
    expect(usageOf(spool.id).map((e) => [e.kind, e.remainingG, e.byPrinter])).toEqual([
      ["initial", 1000, null],
      ["ams_sync", 110, true],
    ]);
  });

  it("Robin's spools with a print running wait until it is booked", async () => {
    feed(delta({ nozzle_temper: 29 }));
    const { spool } = franksSpool();
    feed(printPrepare());
    feed(remainDrop(10));
    expect(usageOf(spool.id).map((e) => e.kind)).toEqual(["initial"]);
    expect(getAmsCrossCheck(t.db, spool.id, clock)).toMatchObject({ suppressed: "print_pending", drifting: false });
    feed(printFinish());
    routes["GET /v1/user-service/my/tasks"] = tasksReply([job(20)]);
    await runTimers();
    // The print's 20 g are booked first (980 g), then the AMS value (100 g) is taken.
    expect(usageOf(spool.id).map((e) => [e.kind, e.remainingG])).toEqual([
      ["initial", 1000],
      ["manual", 980],
      ["ams_sync", 100],
    ]);
  });
});

describe("AMS follow waits only for the slots a print uses (Robin's decision 2026-12-12)", () => {
  /** A finished cloud task with these per-slot grams (flat slot index -> grams). */
  const cloudJob = (slots: [number, number][], id = 700001) => ({
    id,
    deviceId: P1S_SERIAL,
    status: 2,
    title: "Cable clip",
    weight: slots.reduce((sum, [, g]) => sum + g, 0),
    amsDetailMapping: slots.map(([ams, weight]) => ({ ams, weight, filamentType: "PLA" })),
  });
  const trail = (spoolId: number) => usageOf(spoolId).map((e) => [e.kind, e.remainingG]);
  const sweep = () => {
    clock += 61_000;
    return feed(delta({ nozzle_temper: 30 }));
  };

  /**
   * The owner's P1S on 2026-12-12: four Bambu RFID spools claimed before the grams fix, still at 1000 g
   * (only their "initial" event), while the AMS says 27 / 12 / 41 / 8 %.
   */
  function franksP1s() {
    const { jade } = bambuProducts();
    const printer = setUpPrinter();
    feed(fourRfidTrays([27, 12, 41, 8]));
    const list = createSpools(t.db, { productId: jade.id, status: "open", quantity: 4 }, new Date(clock));
    clock += 1000;
    [RFID_A.uuid, RFID_B.uuid, RFID_C.uuid, RFID_D.uuid].forEach((uuid, i) => {
      t.db.update(spools).set({ bambuTrayUuid: uuid }).where(eq(spools.id, list[i].id)).run();
      moveSpool(t.db, list[i].id, slot(printer.id, 0, i).id, new Date(clock));
    });
    for (const s of list) expect(trail(s.id)).toEqual([["initial", 1000]]);
    return { printer, jade, a1: list[0], a2: list[1], a3: list[2], a4: list[3] };
  }

  it("Robin's state: P1S printing from A1 only; A2-A4 follow on the next report, A1 waits until the print is booked", async () => {
    const { a1, a2, a3, a4 } = franksP1s();
    feed(printPrepare());
    feed(printRunning(30, 40, "0"));
    // The live job was written by the release before this change: no activeFrom marks, only its timeline.
    const [running] = listPrintJobs(t.db);
    const legacy = running.snapshot.map((s) => ({ ...s, activeFrom: undefined, mapped: undefined }));
    t.db.update(printerSyncPrintJobs).set({ snapshot: legacy }).where(eq(printerSyncPrintJobs.id, running.id)).run();

    // The deploy restarts the server; the printer's next report follows every slot the print isn't using.
    domain.stop();
    domain = makeDomain();
    const out = feed(delta({ nozzle_temper: 30 }));
    expect([...out.amsFollowed].sort()).toEqual([a2.id, a3.id, a4.id].sort());
    expect([a1, a2, a3, a4].map((s) => getSpool(t.db, s.id)!.remainingG)).toEqual([1000, 120, 410, 80]);
    expect(usageOf(a2.id).at(-1)).toMatchObject({ kind: "ams_sync", remainingG: 120, byPrinter: true, note: "Followed the AMS reading (12%)" });
    expect(getAmsCrossCheck(t.db, a1.id, clock)).toMatchObject({ suppressed: "print_pending", drifting: false });
    expect(getAmsCrossCheck(t.db, a3.id, clock)).toMatchObject({ suppressed: null, drifting: false, amsG: 410 });
    expect(listAmsDrift(t.db, clock)).toEqual([]);
    expect(() => acceptAmsValue(t.db, a1.id, clock)).toThrow(/print using this slot/i);

    // A1 keeps printing: its AMS drop still waits; the other slots keep following.
    feed(fourRfidTrays([25, 12, 30, 8]));
    expect(getSpool(t.db, a1.id)!.remainingG).toBe(1000);
    expect(getSpool(t.db, a3.id)!.remainingG).toBe(300);
    feed(printFinish());
    expect(getSpool(t.db, a1.id)!.remainingG).toBe(1000); // waiting for its grams
    routes["GET /v1/user-service/my/tasks"] = tasksReply([cloudJob([[0, 20]])]);
    await runTimers();
    expect(listPrintJobs(t.db)[0].status).toBe("booked");
    // The print's 20 g are booked first (980 g), then the AMS value (25 % = 250 g) is taken.
    expect(trail(a1.id)).toEqual([
      ["initial", 1000],
      ["manual", 980],
      ["ams_sync", 250],
    ]);
    expect(trail(a2.id)).toEqual([
      ["initial", 1000],
      ["ams_sync", 120],
    ]);
  });

  it("a multi-color print switching from A1 to A3: A3 waits from when it becomes active, and a follow from before that is neither lost nor counted twice", async () => {
    const { a1, a3 } = franksP1s();
    feed(printPrepare());
    const started = clock;
    feed(printRunning(10, 5, "0"));
    // A3 isn't printing yet: it follows its AMS reading (410 g) after the print started.
    sweep();
    expect(trail(a3.id)).toEqual([
      ["initial", 1000],
      ["ams_sync", 410],
    ]);
    const followedAt = usageOf(a3.id).at(-1)!.occurredAt.getTime();
    expect(followedAt).toBeGreaterThan(started);
    expect(getSpool(t.db, a1.id)!.remainingG).toBe(1000);

    // The AMS switches to A3 at 50 %: from this report on A3 waits for the booking too.
    const switchedAt = clock;
    feed(printRunning(50, 60, "2"));
    const job = listPrintJobs(t.db)[0];
    expect(job.snapshot.find((s) => s.unit === 0 && s.tray === 2)).toMatchObject({ spoolId: a3.id, activeFrom: switchedAt });
    expect(job.snapshot.find((s) => s.unit === 0 && s.tray === 0)).toMatchObject({ spoolId: a1.id, activeFrom: started });
    feed(fourRfidTrays([25, 12, 30, 8])); // far beyond the tolerance: still waits
    sweep();
    expect(getSpool(t.db, a3.id)!.remainingG).toBe(410);
    expect(getAmsCrossCheck(t.db, a3.id, clock)).toMatchObject({ suppressed: "print_pending", drifting: false });
    feed(fourRfidTrays([25, 12, 38, 8]));
    feed(printFinish());

    routes["GET /v1/user-service/my/tasks"] = tasksReply([cloudJob([[0, 20], [2, 30]])]);
    await runTimers();
    const booked = listPrintJobs(t.db)[0];
    expect(booked.status).toBe("booked");
    expect(listPrintUsage(t.db, booked.id).map((u) => [u.trayIndex, u.grams, u.status])).toEqual([
      [0, 20, "booked"],
      [2, 30, "booked"],
    ]);
    // A3: the follow at 41 % held none of this print's A3 grams, so the 30 g are booked on top of it
    // (380 g), and the AMS now says 38 % (380 g): nothing more. Not 410 (share lost), not 350 (twice).
    expect(trail(a3.id)).toEqual([
      ["initial", 1000],
      ["ams_sync", 410],
      ["manual", 380],
    ]);
    expect(trail(a1.id)).toEqual([
      ["initial", 1000],
      ["manual", 980],
      ["ams_sync", 250],
    ]);
  });

  it("a weigh-in after the slot joined the print still wins (its share is skipped)", async () => {
    const { a3 } = franksP1s();
    feed(printPrepare());
    feed(printRunning(10, 5, "0"));
    feed(printRunning(50, 60, "2"));
    recordWeighIn(t.db, { spoolId: a3.id, grossG: 900 }, new Date(clock)); // 650 g
    clock += 1000;
    feed(printFinish());
    routes["GET /v1/user-service/my/tasks"] = tasksReply([cloudJob([[0, 20], [2, 30]])]);
    await runTimers();
    const rows = listPrintUsage(t.db, listPrintJobs(t.db)[0].id);
    expect(rows.find((r) => r.trayIndex === 2)).toMatchObject({ status: "skipped" });
    expect(getSpool(t.db, a3.id)).toMatchObject({ remainingG: 650, remainingSource: "weigh_in" });
  });

  it("a print with no tray information holds the whole printer; once a tray is active only that slot waits", () => {
    const { a1, a2, a3, a4 } = franksP1s();
    // SPOOLROOM joins a print already under way (40 %) and the printer reports no active tray yet.
    feed(delta({ gcode_state: "RUNNING", task_id: "700001", subtask_id: "700002", subtask_name: "Cable clip", mc_percent: 40, layer_num: 50, total_layer_num: 120 }));
    const [job] = listPrintJobs(t.db);
    expect(job).toMatchObject({ status: "running", observedFromStart: false, timeline: [] });
    expect(sweep().amsFollowed).toEqual([]);
    for (const s of [a1, a2, a3, a4]) expect(getAmsCrossCheck(t.db, s.id, clock)).toMatchObject({ suppressed: "print_pending" });

    // The printer reports A1 as the active tray: from then on only A1 waits.
    feed(delta({ ams: { tray_now: "0" } }));
    expect([...sweep().amsFollowed].sort()).toEqual([a2.id, a3.id, a4.id].sort());
    expect(getSpool(t.db, a1.id)!.remainingG).toBe(1000);
    expect(getAmsCrossCheck(t.db, a1.id, clock)).toMatchObject({ suppressed: "print_pending" });
  });

  it("the tray the AMS is switching to waits already (the live target tray)", () => {
    const { a2 } = franksP1s();
    feed(printPrepare());
    feed(printRunning(10, 5, "0"));
    // tray_tar = A2 while A1 is still in the toolhead: A2 is about to feed this print.
    feed(delta({ ams: { tray_tar: "1" } }));
    sweep();
    expect(getSpool(t.db, a2.id)!.remainingG).toBe(1000);
  });

  it("the external spool holder is a slot of its own", async () => {
    const { a1, a2, printer, jade } = franksP1s();
    feed(externalRfid(50));
    const ext = slot(printer.id, 254, 0);
    expect(ext).toBeTruthy();
    const [e] = createSpools(t.db, { productId: jade.id, status: "open" }, new Date(clock));
    t.db.update(spools).set({ bambuTrayUuid: RFID_E.uuid }).where(eq(spools.id, e.id)).run();
    moveSpool(t.db, e.id, ext.id, new Date(clock));
    clock += 1000;

    // Printing from the external holder: every AMS slot follows, the external spool waits.
    feed(printPrepare());
    feed(printRunning(10, 5, "254"));
    expect(listPrintJobs(t.db)[0].timeline.at(-1)).toMatchObject({ unit: 254, tray: 0 });
    sweep();
    expect([a1, a2].map((s) => getSpool(t.db, s.id)!.remainingG)).toEqual([270, 120]);
    expect(getSpool(t.db, e.id)!.remainingG).toBe(1000);
    expect(getAmsCrossCheck(t.db, e.id, clock)).toMatchObject({ suppressed: "print_pending" });
    feed(printFinish());
    routes["GET /v1/user-service/my/tasks"] = tasksReply([cloudJob([[254, 15]])]);
    await runTimers();
    expect(trail(e.id)).toEqual([
      ["initial", 1000],
      ["manual", 985],
      ["ams_sync", 500],
    ]);
  });

  it("after SPOOLROOM lost track of a running print (a restart), a later anchor wins again for every slot: skipped, never counted twice", async () => {
    const { a3 } = franksP1s();
    feed(printPrepare());
    feed(printRunning(10, 5, "0"));
    expect(listPrintJobs(t.db)[0].observedFromStart).toBe(true);
    // The server restarts mid-print: a tray may have been used while nobody listened.
    domain.stop();
    domain = makeDomain();
    feed(delta({ nozzle_temper: 30 }));
    expect(listPrintJobs(t.db)[0].observedFromStart).toBe(false);
    expect(getSpool(t.db, a3.id)!.remainingG).toBe(410); // A3 isn't printing: it follows
    feed(printRunning(50, 60, "2"));
    feed(fourRfidTrays([25, 12, 38, 8]));
    feed(printFinish());
    routes["GET /v1/user-service/my/tasks"] = tasksReply([cloudJob([[0, 20], [2, 30]])]);
    await runTimers();
    const rows = listPrintUsage(t.db, listPrintJobs(t.db)[0].id);
    expect(rows.find((r) => r.trayIndex === 2)).toMatchObject({ status: "skipped" });
    // SPOOLROOM can't tell whether the follow already held some of A3's grams, so the share is
    // skipped; the AMS (380 g) is within the tolerance of 410 g. At worst under, never twice.
    expect(trail(a3.id)).toEqual([
      ["initial", 1000],
      ["ams_sync", 410],
    ]);
  });

  it("a running print not heard from for 5 minutes, or a printer back online, no longer counts as seen from its start", () => {
    franksP1s();
    feed(printPrepare());
    feed(printRunning(10, 5, "0"));
    clock += 4 * 60_000;
    feed(printRunning(12, 6, "0"));
    expect(listPrintJobs(t.db)[0].observedFromStart).toBe(true);
    clock += TRACKING_GAP_MS + 1000;
    feed(printRunning(30, 20, "0"));
    expect(listPrintJobs(t.db)[0].observedFromStart).toBe(false);

    // A second print: the printer drops off Bambu Cloud and comes back.
    feed(printFinish());
    feed(delta({ gcode_state: "PREPARE", task_id: "800001", subtask_id: "800002", subtask_name: "Hook", mc_percent: 0 }));
    feed(printRunning(10, 5, "0"));
    expect(listPrintJobs(t.db)[0]).toMatchObject({ taskId: "800001", observedFromStart: true });
    feed({ event: { event: "client.disconnected" } });
    feed(printRunning(20, 10, "0"));
    expect(listPrintJobs(t.db)[0]).toMatchObject({ taskId: "800001", observedFromStart: false });
  });

  it("a print that goes to review no longer holds its slots; dismissing it, the next report follows", async () => {
    const { a1 } = franksP1s();
    feed(printPrepare());
    feed(printRunning(30, 40, "0"));
    feed(printFinish());
    sweep();
    expect(getSpool(t.db, a1.id)!.remainingG).toBe(1000); // waiting for its grams
    // Bambu Cloud never lists the task: after the bounded lookups it becomes a review item.
    for (let i = 0; i < MAX_TASK_LOOKUPS; i++) await runTimers();
    const job = listPrintJobs(t.db)[0];
    expect(job.status).toBe("needs_review");
    dismissPrintJob(t.db, job.id, clock);
    expect(sweep().amsFollowed).toContain(a1.id);
    expect(trail(a1.id)).toEqual([
      ["initial", 1000],
      ["ams_sync", 270],
    ]);
  });
});

// ---------------------------------------------------------------------------
// Merged with main (household accounts, bulk move)
// ---------------------------------------------------------------------------

/** A household member id (attribution columns have no foreign key). */
const MEMBER = 7;

describe("attribution (household accounts)", () => {
  it("a claim answered with a new spool is the person's spool", () => {
    const { jade } = bambuProducts();
    setUpPrinter();
    const [claim] = listOpenPrompts(t.db, { kind: "claim" });
    const spool = confirmClaimWithNewSpool(t.db, { promptId: claim.id, productId: jade.id }, clock, MEMBER);
    expect(spool.createdByMemberId).toBe(MEMBER);
    expect(usageOf(spool.id)).toMatchObject([{ kind: "initial", createdByMemberId: MEMBER, byPrinter: null }]);
  });

  it("putting an emptied spool in a slot by hand reopens it as the person; the printer doing it is the printer", () => {
    const { jade } = bambuProducts();
    const { pla } = thirdParty();
    const printer = setUpPrinter();
    // By hand: a third-party spool marked empty, then "This slot holds ..." it after all.
    const [lilac] = createSpools(t.db, { productId: pla.id, status: "open" });
    changeSpoolStatus(t.db, lilac.id, "empty", new Date(clock));
    assignSpoolToSlot(t.db, { locationId: slot(printer.id, 0, 3).id, spoolId: lilac.id }, clock, MEMBER);
    expect(usageOf(lilac.id).at(-1)).toMatchObject({ note: "Not empty after all", createdByMemberId: MEMBER, byPrinter: null });

    // By the printer: a linked RFID spool marked empty is read again in a slot.
    const [rfid] = createSpools(t.db, { productId: jade.id, status: "sealed" });
    confirmClaim(t.db, { promptId: listOpenPrompts(t.db, { kind: "claim" })[0].id, spoolId: rfid.id }, clock, MEMBER);
    feed(delta({ ams: { tray_exist_bits: "a", ams: [{ id: "0", tray: [{ id: "0" }] }] } }));
    changeSpoolStatus(t.db, rfid.id, "empty", new Date(clock));
    feed(delta({ ams: { tray_exist_bits: "e", tray_reading_bits: "4" } }));
    feed(delta({ ams: { ams: [{ id: "0", tray: [{ ...RFID_A_TRAY(2, 79), tag_uid: RFID_A.tagUidOtherSide }] }], tray_reading_bits: "0" } }));
    expect(getSpool(t.db, rfid.id)).toMatchObject({ status: "loaded", locationId: slot(printer.id, 0, 2).id });
    expect(usageOf(rfid.id).at(-1)).toMatchObject({ note: "Not empty after all", createdByMemberId: null, byPrinter: true });
  });

  it("'Use the AMS value' is the person's ams_sync event", () => {
    const { jade } = bambuProducts();
    const [spool] = createSpools(t.db, { productId: jade.id, status: "sealed" });
    setUpPrinter();
    confirmClaim(t.db, { promptId: listOpenPrompts(t.db, { kind: "claim" })[0].id, spoolId: spool.id }, clock);
    acceptAmsValue(t.db, spool.id, clock, MEMBER);
    expect(usageOf(spool.id).filter((e) => e.kind === "ams_sync").at(-1)).toMatchObject({ createdByMemberId: MEMBER, byPrinter: null });
  });
});

describe("bulk move and its undo with printer sync", () => {
  function linkedSetup() {
    const { jade } = bambuProducts();
    const { pla } = thirdParty();
    const [rfid] = createSpools(t.db, { productId: jade.id, status: "sealed" });
    const [lilac] = createSpools(t.db, { productId: pla.id, status: "open" });
    const printer = setUpPrinter();
    confirmClaim(t.db, { promptId: listOpenPrompts(t.db, { kind: "claim" })[0].id, spoolId: rfid.id }, clock);
    assignSpoolToSlot(t.db, { locationId: slot(printer.id, 0, 3).id, spoolId: lilac.id }, clock);
    const shelf = createLocation(t.db, { name: "Shelf", type: "shelf" });
    return { rfid, lilac, printer, shelf };
  }

  it("moving spools out of their slots keeps the RFID link and the sticky assignment; undo puts them back loaded", () => {
    const { rfid, lilac, printer, shelf } = linkedSetup();
    const { results } = moveSpools(t.db, [rfid.id, lilac.id], shelf.id, new Date(clock));
    expect(results.map((r) => r.outcome)).toEqual(["moved", "moved"]);
    expect(getSpool(t.db, rfid.id)).toMatchObject({ status: "open", locationId: shelf.id, bambuTrayUuid: RFID_A.uuid });
    expect(t.db.select().from(printerSyncSlotAssignments).all()).toMatchObject([{ locationId: slot(printer.id, 0, 3).id, spoolId: lilac.id }]);

    const undo = undoMoveSpools(
      t.db,
      results.flatMap((r) => (r.outcome === "moved" ? [{ spoolId: r.spoolId, fromLocationId: r.fromLocationId, toLocationId: r.toLocationId }] : [])),
      new Date(clock),
    );
    expect(undo.map((u) => u.outcome)).toEqual(["moved", "moved"]);
    expect(getSpool(t.db, rfid.id)).toMatchObject({ status: "loaded", locationId: slot(printer.id, 0, 0).id });
    expect(getSpool(t.db, lilac.id)).toMatchObject({ status: "loaded", locationId: slot(printer.id, 0, 3).id });
    // The next report of the same third-party tray keeps it (no question).
    feed(p1sFull());
    expect(getSpool(t.db, lilac.id)!.locationId).toBe(slot(printer.id, 0, 3).id);
    expect(listOpenPrompts(t.db, { kind: "assign" }).filter((p) => p.trayIndex === 3)).toHaveLength(0);
  });

  it("undo leaves a spool on the shelf when the printer now reports its slot empty or holding another RFID spool", () => {
    const { rfid, lilac, shelf } = linkedSetup();
    const { results } = moveSpools(t.db, [rfid.id, lilac.id], shelf.id, new Date(clock));
    const moves = results.flatMap((r) => (r.outcome === "moved" ? [{ spoolId: r.spoolId, fromLocationId: r.fromLocationId, toLocationId: r.toLocationId }] : []));
    // Meanwhile: spool B is read in slot 0, and slot 3 is emptied.
    domain.connectionReset(clock);
    const full = p1sFull();
    const trays = full.print.ams.ams[0].tray as unknown[];
    trays[0] = { ...RFID_A_TRAY(0, 50), tray_uuid: RFID_B.uuid, tag_uid: RFID_B.tagUid };
    trays[3] = { id: "3" };
    full.print.ams.tray_exist_bits = "3";
    feed(full);

    const undo = undoMoveSpools(t.db, moves, new Date(clock));
    expect(undo).toMatchObject([
      { outcome: "skipped", spoolId: rfid.id, reason: "printer_disagrees", message: expect.stringMatching(/another RFID spool/) },
      { outcome: "skipped", spoolId: lilac.id, reason: "printer_disagrees", message: expect.stringMatching(/empty/) },
    ]);
    expect(getSpool(t.db, rfid.id)!.locationId).toBe(shelf.id);
    expect(getSpool(t.db, lilac.id)!.locationId).toBe(shelf.id);
  });

  it("without a Bambu account the undo works exactly as before printer sync", () => {
    const { pla } = thirdParty();
    const p = createPrinter(t.db, { name: "A1 mini", model: "A1 mini" });
    const { slots } = addAmsUnit(t.db, { printerId: p.id, kind: "ams_lite" });
    const [s] = createSpools(t.db, { productId: pla.id, status: "open", locationId: slots[0].id });
    const shelf = createLocation(t.db, { name: "Shelf", type: "shelf" });
    const { results } = moveSpools(t.db, [s.id], shelf.id, new Date(clock));
    const r = results[0];
    if (r.outcome !== "moved") throw new Error("not moved");
    expect(undoMoveSpools(t.db, [{ spoolId: s.id, fromLocationId: r.fromLocationId, toLocationId: r.toLocationId }])[0]).toMatchObject({ outcome: "moved", status: "loaded" });
  });
});
