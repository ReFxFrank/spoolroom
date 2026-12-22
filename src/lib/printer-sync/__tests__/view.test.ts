// The Printers screen read model (view.ts) on a real migrated database: the saved printer picture
// after a restart, slots joined to spools, claim/assign questions, the Home strip counts, spool
// detail, picker options and the third-party path. Reports come from the P1S fixture, never a printer.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { createBrand } from "@/lib/inventory/brands";
import { findSlotLocation } from "@/lib/inventory/locations";
import { createProduct } from "@/lib/inventory/products";
import { changeSpoolStatus, createSpools, getSpool, listSpools } from "@/lib/inventory/spools";
import { assignSpoolToSlot, confirmPrinterSetup, listOpenPrompts } from "../claims";
import { PrinterSyncDomain } from "../domain";
import { replaceDevices } from "../store";
import { getHomeStripView, getPrintersView, getSpoolPrinterSyncView, listPrinterCards, slotDrawing, spoolOptions } from "../view";
import { itemPictures } from "@/db/schema/pictures";
import { p1sFull } from "../__fixtures__/p1s-scenario";

// A bound device needs a real-looking serial (the fixture's dashed one is refused by the devices table).
const P1S_SERIAL = "01P00A391800123";

const T0 = 1_800_000_000_000;

let t: TestDb;
let clock: number;
let domain: PrinterSyncDomain;

beforeEach(() => {
  t = openTestDb();
  clock = T0;
  domain = new PrinterSyncDomain({ getDb: () => t.db, now: () => clock, setTimer: () => ({}), clearTimer: () => {} });
  replaceDevices(t.db, [{ serial: P1S_SERIAL, name: "Garage P1S", modelCode: "C12", productName: "P1S", online: true }]);
});
afterEach(() => {
  domain.stop();
  t.close();
});

function feed(payload: unknown) {
  domain.handleReport(P1S_SERIAL, payload, clock);
  clock += 1000;
}

function setUp() {
  feed(p1sFull());
  const [setup] = listOpenPrompts(t.db, { kind: "printer_setup" });
  return confirmPrinterSetup(t.db, { promptId: setup.id, printerId: null, name: "Garage P1S" }, clock);
}

describe("printers view", () => {
  it("before any report: the bound printer waits for its first report", () => {
    const [card] = listPrinterCards(t.db);
    expect(card).toMatchObject({ serial: P1S_SERIAL, name: "Garage P1S", online: true, bound: true, source: "none", hasAmsData: false, linkedPrinter: null });
    expect(card.units).toEqual([]);
    expect(getHomeStripView(t.db)).toMatchObject({ openCount: 0, driftCount: 0 });
  });

  it("shows the saved picture (no live domain in this process) with readings, humidity and the setup question", () => {
    feed(p1sFull());
    const [card] = listPrinterCards(t.db);
    expect(card.source).toBe("saved");
    expect(card.hasAmsData).toBe(true);
    expect(card.setupPromptId).not.toBeNull();
    const ams = card.units.find((u) => u.unit === 0)!;
    expect(ams.kind).toBe("ams");
    expect(ams.slots).toHaveLength(4);
    expect(ams.humidityLevel ?? ams.humidityPct).not.toBeNull();
    expect(ams.slots.map((s) => s.reading?.occupied ?? null)).toEqual([true, true, false, true]);
    // Not set up yet: no SPOOLROOM slots to link.
    expect(ams.slots.every((s) => s.locationId === null)).toBe(true);
    expect(getHomeStripView(t.db).openCount).toBe(1);
  });

  it("after setup: slots get locations, RFID claim and third-party assign questions; assigning links the slot", () => {
    const printer = setUp();
    const brand = createBrand(t.db, { name: "Polymaker", defaultEmptySpoolWeightG: 140 });
    const lilac = createProduct(t.db, { brandId: brand.id, material: "PLA", colorName: "Lilac", storeHex: "#D357FE", netWeightG: 1000 });
    const [spool] = createSpools(t.db, { productId: lilac.id, status: "open" });

    let view = getPrintersView(t.db, listSpools(t.db));
    expect(view.setup).toHaveLength(0);
    expect(view.claims.map((q) => q.slotLabel)).toHaveLength(1);
    expect(view.assigns.length).toBe(2);
    const card = view.printers[0];
    expect(card.linkedPrinter?.id).toBe(printer.id);
    const slot3 = card.units.find((u) => u.unit === 0)!.slots[3];
    expect(slot3.locationId).not.toBeNull();
    expect(slot3.promptKind).toBe("assign");

    assignSpoolToSlot(t.db, { locationId: findSlotLocation(t.db, printer.id, 0, 3)!.id, spoolId: spool.id }, clock);
    view = getPrintersView(t.db, listSpools(t.db));
    const linked = view.printers[0].units.find((u) => u.unit === 0)!.slots[3];
    expect(linked.spool).toMatchObject({ id: spool.id, code: spool.code, colorName: "Lilac" });
    expect(linked.spoolRfidLinked).toBe(false);
    expect(view.assigns.length).toBe(1);

    const detail = getSpoolPrinterSyncView(t.db, spool.id);
    expect(detail).toMatchObject({ rfidLinked: false, slot: { printerName: "Garage P1S" }, drift: null });
    expect(detail!.slot!.label).toMatch(/4/);
  });

  it("an RFID spool marked empty while the AMS still reads it: the slot names it, and putting it back relinks it", () => {
    const printer = setUp();
    const brand = createBrand(t.db, { name: "Bambu Lab" });
    const red = createProduct(t.db, { brandId: brand.id, material: "PLA", colorName: "Scarlet Red", storeHex: "#DE4343", netWeightG: 1000 });
    const [spool] = createSpools(t.db, { productId: red.id, status: "open" });
    const claimSlot = () => getPrintersView(t.db, listSpools(t.db)).printers[0].units.flatMap((u) => u.slots).find((x) => x.reading?.rfid)!;
    const rfid = claimSlot();
    const locationId = findSlotLocation(t.db, printer.id, rfid.unit, rfid.tray)!.id;
    assignSpoolToSlot(t.db, { locationId, spoolId: spool.id }, clock);
    expect(claimSlot()).toMatchObject({ spool: { id: spool.id }, markedEmpty: null });

    // "Mark empty": the spool leaves the slot, but the AMS still reads its tag there.
    changeSpoolStatus(t.db, spool.id, "empty", new Date(clock));
    const emptied = claimSlot();
    expect(emptied.spool).toBeNull();
    expect(emptied.markedEmpty).toMatchObject({ id: spool.id, code: spool.code, colorName: "Scarlet Red", swatchHex: "#DE4343" });

    // "Put back in use" (the same assign action): reopened with its grams, back in the slot.
    assignSpoolToSlot(t.db, { locationId, spoolId: spool.id }, clock + 1000);
    expect(claimSlot()).toMatchObject({ spool: { id: spool.id }, markedEmpty: null });
    expect(getSpool(t.db, spool.id)?.status).not.toBe("empty");
  });

  it("slot pictures: a known spool's product picture or its drawing, an unknown tray drawn in the AMS color, an empty slot none", () => {
    const printer = setUp();
    const brand = createBrand(t.db, { name: "Polymaker", defaultEmptySpoolWeightG: 140 });
    const lilac = createProduct(t.db, { brandId: brand.id, material: "PLA", colorName: "Lilac", storeHex: "#D357FE", netWeightG: 1000, format: "refill" });
    const [spool] = createSpools(t.db, { productId: lilac.id, status: "open" });
    assignSpoolToSlot(t.db, { locationId: findSlotLocation(t.db, printer.id, 0, 3)!.id, spoolId: spool.id }, clock);

    const slotsOf = () => getPrintersView(t.db, listSpools(t.db)).printers[0].units.find((u) => u.unit === 0)!.slots;
    let slots = slotsOf();
    // Third-party spool, no picture yet: the drawn refill in the product's hex.
    expect(slots[3]).toMatchObject({ picture: null, drawing: { kind: "filament", hexes: ["#D357FE"], format: "refill" } });
    // A tray SPOOLROOM doesn't know (PETG, not claimed): drawn in the color the AMS reports.
    expect(slots[1].spool).toBeNull();
    expect(slots[1]).toMatchObject({ picture: null, drawing: { kind: "filament", hexes: ["#1F6FD0"], format: "spool" } });
    // Empty slot: no picture at all.
    expect(slots[2]).toMatchObject({ picture: null, drawing: null });

    // An official picture, then the owner's own photo wins (same rule as the spool cards).
    t.db.insert(itemPictures).values({ productId: lilac.id, source: "official", status: "ready", fileKey: "b".repeat(32), width: 512, height: 512, pageUrl: "https://example.com/lilac" }).run();
    expect(slotsOf()[3].picture).toMatchObject({ key: "b".repeat(32), source: "official" });
    t.db.insert(itemPictures).values({ productId: lilac.id, source: "own", ownKind: "upload", status: "ready", fileKey: "c".repeat(32), width: 256, height: 256 }).run();
    slots = slotsOf();
    expect(slots[3].picture).toMatchObject({ key: "c".repeat(32), source: "own" });
    expect(slots[3].drawing).not.toBeNull();
    // The Home strip carries the same pictures.
    expect(getHomeStripView(t.db).printers[0].units[0].slots[3].picture).toMatchObject({ key: "c".repeat(32) });
  });

  it("slotDrawing: no hex from the AMS draws the neutral spool; unreported slots get none", () => {
    expect(slotDrawing(null, { occupied: true, hex: null })).toEqual({ kind: "filament", hexes: [], format: "spool" });
    expect(slotDrawing(null, { occupied: null, hex: null })).toBeNull();
    expect(slotDrawing(null, null)).toBeNull();
    // An RFID spool SPOOLROOM doesn't know yet: as full as the AMS says.
    expect(slotDrawing(null, { occupied: true, hex: "#DE4343", remainPct: 41 })).toEqual({ kind: "filament", hexes: ["#DE4343"], format: "spool", fill: 0.41 });
    expect(slotDrawing({ storeHex: null, colorHexes: ["#FF0000", "#0000FF"], format: "spool" }, { occupied: false, hex: null })).toEqual({
      kind: "filament",
      hexes: ["#FF0000", "#0000FF"],
      format: "spool",
    });
  });

  it("picker options keep sealed, open and loaded spools only, searchable by code without the dash", () => {
    const brand = createBrand(t.db, { name: "Sunlu" });
    const p = createProduct(t.db, { brandId: brand.id, material: "PETG", colorName: "Blue", storeHex: "#1F6FD0", netWeightG: 1000 });
    const [a] = createSpools(t.db, { productId: p.id, status: "open" });
    createSpools(t.db, { productId: p.id, status: "ordered" });
    const opts = spoolOptions(listSpools(t.db, { status: ["ordered", "sealed", "open", "loaded", "empty"] }));
    expect(opts.map((o) => o.id)).toEqual([a.id]);
    expect(opts[0].searchText).toContain(a.code.replace("-", "").toLowerCase());
    expect(opts[0]).toMatchObject({ material: "PETG", storeHex: "#1F6FD0", colorName: "Blue" });
  });
});
