/** The preview household: sample data only, for building and looking at the Studio screens. */
import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { householdMembers, owner } from "@/db/schema/auth";
import { purchases, spools, usageEvents, type SpoolStatus } from "@/db/schema/inventory";
import { printerSyncPrintJobs, printerSyncPrintUsage } from "@/db/schema/printer-sync";
import { salePriceHistory, saleWatches } from "@/db/schema/sale-watch";
import type { Db } from "@/db/client";
import { formatSpoolCode } from "@/db/ids";
import { createAccessories, installAccessory, setStockRule } from "@/lib/accessories/service";
import { saveOwnerDisplayName } from "@/lib/auth/household";
import { hashPassword } from "@/lib/auth/password";
import { createSession } from "@/lib/auth/session-store";
import { finishDrying, startDrying } from "@/lib/drying/service";
import { createBrand } from "@/lib/inventory/brands";
import { createLocation, findSlotLocation } from "@/lib/inventory/locations";
import { createProduct, setStaple } from "@/lib/inventory/products";
import { createTask } from "@/lib/maintenance/service";
import { assignSpoolToSlot, confirmPrinterSetup, listOpenPrompts } from "@/lib/printer-sync/claims";
import { encryptSecret, TOKEN_AAD } from "@/lib/printer-sync/crypto";
import { PrinterSyncDomain } from "@/lib/printer-sync/domain";
import { replaceDevices, saveAccount } from "@/lib/printer-sync/store";
import { delta, p1sFull } from "@/lib/printer-sync/__fixtures__/p1s-scenario";
import p2sFixture from "@/lib/printer-sync/__fixtures__/p2s-full.json";
import { addToQueue } from "@/lib/print-queue/service";
import { createProject, setPrintsProject } from "@/lib/projects/service";
import { learnBarcode } from "@/lib/scan/barcodes";
import { modelKey } from "@/lib/prints/models";
import { addManualItem } from "@/lib/shopping/service";

export const P1S_SERIAL = "01P00A391800123";
export const P2S_SERIAL = "22E00A000000001";
/** A valid-looking SPOOLROOM_SECRETS_KEY for the throwaway database. Not a secret. */
export const PREVIEW_SECRETS_KEY = "5eed".repeat(16);
/** Sign-in for the throwaway database on this machine (owner, and "sam"). Not a secret. */
export const PREVIEW_PASSWORD = "studio-preview-only";
type Report = { print: Record<string, unknown> };
const DAY = 86_400_000, HOUR = 3_600_000;

type P = [key: string, brand: string, line: string | null, material: string, color: string, hex: string | string[] | null, cents: number, extra?: { modifiers?: string[]; format?: "spool" | "refill"; net?: number; code?: string }];
const PRODUCTS: P[] = [
  ["scarlet", "Bambu Lab", "PLA Matte", "PLA", "Scarlet Red", "#DE4343", 1999, { modifiers: ["matte"] }],
  ["cotton", "Bambu Lab", "PLA Basic Gradient", "PLA", "Cotton Candy Cloud", ["#E7C1D5", "#8EC9E9"], 2999],
  ["charcoal", "Bambu Lab", "PLA Matte", "PLA", "Charcoal", "#000000", 1999, { modifiers: ["matte"] }],
  ["marine", "Bambu Lab", "PLA Matte", "PLA", "Marine Blue", "#0078BF", 1999, { modifiers: ["matte"] }],
  ["ivory", "Bambu Lab", "PLA Matte", "PLA", "Ivory White", "#FFFFFF", 1999, { modifiers: ["matte"] }],
  ["ice", "Bambu Lab", "PLA Matte", "PLA", "Ice Blue", "#A3D8E1", 1999, { modifiers: ["matte"] }],
  ["lilac", "Bambu Lab", "PLA Matte", "PLA", "Lilac Purple", "#AE96D4", 1999, { modifiers: ["matte"] }],
  ["lemon", "Bambu Lab", "PLA Matte", "PLA", "Lemon Yellow", "#F7D959", 1999, { modifiers: ["matte"] }],
  ["grass", "Bambu Lab", "PLA Matte", "PLA", "Grass Green", "#61C680", 1999, { modifiers: ["matte"] }],
  ["dark", "Bambu Lab", "PLA Matte", "PLA", "Dark Green", "#68724D", 1999, { modifiers: ["matte"] }],
  ["gold", "Bambu Lab", "PLA Silk+", "PLA", "Gold", "#F4A925", 2499, { modifiers: ["silk"] }],
  ["lake", "Bambu Lab", "PETG HF", "PETG", "Lake Blue", "#1F79E5", 2199],
  ["mandarin", "Bambu Lab", "PLA Matte", "PLA", "Mandarin Orange", "#F99963", 1999, { modifiers: ["matte"] }],
  ["sakura", "Bambu Lab", "PLA Matte", "PLA", "Sakura Pink", "#E8AFCF", 1999, { modifiers: ["matte"] }],
  ["jade", "Bambu Lab", "PLA Basic", "PLA", "Jade White", "#FFFFFF", 1999],
  ["green", "Bambu Lab", "PLA Basic", "PLA", "Bambu Green", "#00AE42", 1699, { format: "refill" }],
  ["abs", "Bambu Lab", "ABS", "ABS", "Black", "#000000", 1999],
  ["copper", "Demo Plastics", "Silk PLA", "PLA", "Demo Copper", "#B87333", 2299, { modifiers: ["silk"] }],
  ["clear", "Demo Plastics", "TPU 95A", "TPU", "Demo Clear", null, 2799, { net: 750 }],
  ["grey", "Example Filament Co", "ASA", "ASA", "Example Light Grey", "#BDC0C4", 2399],
  ["sky", "Sample Filaments", "PETG", "PETG", "Sample Sky", "#5BA8D9", 1799],
  ["rainbow", "Sample Filaments", "Silk Tri-Color", "PLA", "Sample Sunset Over The Harbour", ["#D9345B", "#F2A03D", "#3C5AA6"], 2899, { modifiers: ["silk"] }],
];
/** product, grams left, status, place, days since it was opened (or bought), code */
type S = [product: string, grams: number, status: SpoolStatus, place: string | null, days: number, code: number];
const SPOOLS: S[] = [
  ["scarlet", 412, "open", "a", 34, 64], ["cotton", 905, "open", "a", 9, 63], ["charcoal", 640, "open", "a", 21, 62], ["marine", 780, "open", "a", 18, 58],
  ["ivory", 38, "open", "a", 61, 66], ["ice", 610, "open", "a", 40, 49], ["copper", 590, "open", "a", 52, 38],
  ["lilac", 702, "open", "a", 70, 24], ["lemon", 265, "open", "a", 88, 51], ["grass", 530, "open", "a", 44, 47], ["dark", 470, "open", "a", 97, 55],
  ["gold", 455, "open", "dry", 58, 53], ["lake", 820, "open", "dry", 26, 44], ["grey", 215, "open", "dry", 120, 29], ["clear", 310, "open", "dry", 140, 30], ["rainbow", 690, "open", "a", 30, 42],
  ["mandarin", 1000, "sealed", "b", 12, 67], ["sakura", 1000, "sealed", "b", 12, 68], ["jade", 1000, "sealed", "b", 12, 69], ["jade", 1000, "sealed", "b", 12, 70], ["sky", 1000, "sealed", "b", 33, 41],
  ["charcoal", 1000, "sealed", "b", 33, 71], ["green", 1000, "sealed", "b", 5, 72], ["green", 1000, "sealed", "b", 5, 73], ["abs", 1000, "sealed", "b", 75, 36], ["lake", 1000, "sealed", "b", 75, 37],
  ["ivory", 1000, "ordered", null, 3, 74], ["ivory", 1000, "ordered", null, 3, 75], ["gold", 1000, "ordered", null, 3, 76],
  ["charcoal", 0, "empty", "a", 130, 20], ["ivory", 0, "empty", "a", 110, 21], ["jade", 0, "empty", null, 160, 18],
  ["scarlet", 0, "archived", null, 210, 12], ["charcoal", 0, "archived", null, 240, 9], ["ivory", 0, "archived", null, 260, 8], ["jade", 0, "archived", null, 280, 7], ["marine", 0, "archived", null, 300, 5], ["lake", 0, "archived", null, 330, 3],
];
const MODELS: [name: string, grams: number][] = [["Cable clip, 6 pack", 18], ["Planter, spiral", 164], ["Headphone hook", 42], ["Dry box holder", 228], ["龙猫 摆件", 74], ["Drawer divider 60 mm", 96], ["Benchy", 13], ["Gridfinity bin 2x2x6", 71], ["Lamp shade, faceted", 187], ["Raspberry Pi 5 case", 58], ["Wall bracket v3", 34], ["Dice tower with a very long name that keeps going", 142]];

const uuid = (n: number) => createHash("md5").update(`preview-${n}`).digest("hex").toUpperCase();
/** A tray as the AMS reports it; `rfid` only for Bambu spools. */
function tray(id: number, rfid: number | null, type: string, sub: string, hexes: string[], remain: number) {
  const cols = hexes.map((h) => `${h.slice(1)}FF`);
  return { id: String(id), remain: rfid ? remain : -1, k: 0.02, n: 1, cali_idx: -1, state: 11, ctype: 0, tag_uid: rfid ? uuid(rfid).slice(0, 16) : "0000000000000000", tray_uuid: rfid ? uuid(rfid) : "0".repeat(32), tray_id_name: rfid ? "A01-R1" : "", tray_info_idx: rfid ? "GFA01" : "GFL99", tray_type: type, tray_sub_brands: rfid ? sub : "", tray_color: cols[0], cols, tray_weight: rfid ? "1000" : "0", tray_diameter: "1.75", tray_temp: "55", tray_time: "8", bed_temp_type: "1", bed_temp: "35", nozzle_temp_max: "230", nozzle_temp_min: "190", xcam_info: "000000000000000000000000" };
}
/** Everything each printer knows, as sent once per connection: before its print, or with the print under way. */
export function fullReports(when: "idle" | "printing") {
  const a = p1sFull(); const now = a.print as Record<string, unknown>;
  Object.assign(now.ams as object, { ams: [{ id: "0", humidity: "4", temp: "24.1", tray: [tray(0, 64, "PLA", "PLA Matte", ["#DE4343"], 41), tray(1, 62, "PLA", "PLA Matte", ["#000000"], 64), tray(2, 58, "PLA", "PLA Matte", ["#0078BF"], 78), { id: "3" }] }], tray_exist_bits: "7", tray_is_bbl_bits: "7", tray_read_done_bits: "7" });
  const fx = structuredClone(p2sFixture) as unknown as { version: unknown; report: { print: Record<string, unknown> } };
  const unit = (fx.report.print.ams as { ams: Record<string, unknown>[] }).ams[0];
  unit.tray = [tray(0, 63, "PLA", "PLA Basic Gradient", ["#E7C1D5", "#8EC9E9"], 90), tray(1, 66, "PLA", "PLA Matte", ["#FFFFFF"], 4), tray(2, 49, "PLA", "PLA Matte", ["#A3D8E1"], 61), tray(3, null, "PLA", "", ["#B87333"], -1)];
  Object.assign(fx.report.print.ams as object, { tray_exist_bits: "f", tray_is_bbl_bits: "7", tray_read_done_bits: "f" });
  const says = (serial: string) => (when === "idle" ? { gcode_state: "IDLE", task_id: "0", subtask_id: "0", subtask_name: "", mc_percent: 0, layer_num: 0, mc_remaining_time: 0, mapping: [] } : { ...(PREPARE[serial] as Report).print, ...(RUNNING[serial] as Report).print, ams: undefined, mapping: undefined });
  const keep = (serial: string, print: Record<string, unknown>) => Object.assign(print, Object.fromEntries(Object.entries(says(serial)).filter(([k, v]) => v !== undefined && k !== "command" && k !== "msg")));
  keep(P1S_SERIAL, now);
  keep(P2S_SERIAL, fx.report.print);
  delete fx.report.print.mapping;
  // The P2S names its active slot on the extruder, not in tray_now.
  const extruder = (fx.report.print.device as { extruder: { info: Record<string, unknown>[] } }).extruder.info[0];
  Object.assign(extruder, { snow: 1, spre: 1, star: 1 });
  Object.assign(now.ams as object, { tray_now: when === "idle" ? "255" : "0" });
  Object.assign(fx.report.print.ams as object, { tray_now: when === "idle" ? "255" : "1" });
  return { p1s: a, p2sVersion: fx.version, p2s: fx.report };
}
/** The two prints under way. */
export const PREPARE: Record<string, unknown> = { [P1S_SERIAL]: delta({ gcode_state: "PREPARE", task_id: "810001", subtask_id: "810002", subtask_name: "Planter, spiral", mc_percent: 0, layer_num: 0, total_layer_num: 239 }), [P2S_SERIAL]: delta({ gcode_state: "PREPARE", task_id: "820001", subtask_id: "820002", subtask_name: "Lamp shade, faceted", mc_percent: 0, layer_num: 0, total_layer_num: 412 }) };
export const RUNNING: Record<string, unknown> = { [P1S_SERIAL]: delta({ gcode_state: "RUNNING", mc_percent: 62, layer_num: 148, total_layer_num: 239, mc_remaining_time: 84, nozzle_temper: 219.8, bed_temper: 54.9, ams: { tray_now: "0" } }), [P2S_SERIAL]: delta({ gcode_state: "RUNNING", mc_percent: 18, layer_num: 74, total_layer_num: 412, mc_remaining_time: 316, nozzle_temper: 220.1, bed_temper: 60, ams: { tray_now: "1" } }) };

export async function seedPreview(db: Db, opts: { uid: string; token: string; now: number }): Promise<{ owner: string; member: string }> {
  const { now } = opts; const at = (days: number) => new Date(now - days * DAY);
  let r = 7; const rand = () => ((r = (r * 16807) % 2147483647) / 2147483647);
  db.insert(owner).values({ id: 1, passwordHash: await hashPassword(PREVIEW_PASSWORD), webauthnUserId: "preview-owner", createdAt: at(400), updatedAt: at(400) } as typeof owner.$inferInsert).run();
  saveOwnerDisplayName(db, "Alex", at(400));
  const member = db.insert(householdMembers).values({ displayName: "Sam", loginName: "sam", passwordHash: await hashPassword(PREVIEW_PASSWORD), webauthnUserId: "preview-sam", createdAt: at(60), lastSeenAt: at(1) }).returning().get();

  const brand = new Map(["Bambu Lab", "Demo Plastics", "Example Filament Co", "Sample Filaments"].map((name, i) => [name, createBrand(db, { name, defaultEmptySpoolWeightG: [250, 180, 220, 200][i] }).id]));
  const product = new Map(PRODUCTS.map(([key, b, line, material, colorName, hex, cents, x]) => [key, createProduct(db, { brandId: brand.get(b)!, line: line ?? undefined, material, colorName, modifiers: x?.modifiers, format: x?.format, storeHex: typeof hex === "string" ? hex : undefined, colorHexes: Array.isArray(hex) ? hex : undefined, netWeightG: x?.net ?? 1000, defaultPriceCents: cents })]));
  const id = (key: string) => product.get(key)!.id;
  const a = createLocation(db, { name: "Shelf A", type: "shelf" }), b = createLocation(db, { name: "Shelf B", type: "shelf" }), dry = createLocation(db, { name: "Dry box", type: "dry_box" });
  createLocation(db, { name: "Top", type: "shelf", parentId: b.id });
  const place: Record<string, number> = { a: a.id, b: b.id, dry: dry.id };

  // Orders over the last year; every spool belongs to the one before it was opened.
  const orders = [340, 268, 224, 171, 126, 80, 38, 14, 3].map((d, i) => {
    const vendor = ["Bambu Lab US", "Amazon", "Bambu Lab US", "Example Filament Co"][i % 4];
    return { days: d, id: db.insert(purchases).values({ vendor, orderNumber: `${vendor === "Amazon" ? "112" : "US"}-${48120 + i * 377}`, orderedAt: at(d + 4), receivedAt: d > 3 ? at(d) : null, subtotalCents: 0, shippingCents: i % 3 ? 0 : 599, taxCents: 410, totalCents: 0, createdAt: at(d + 4), updatedAt: at(d) }).returning({ id: purchases.id }).get().id, cents: 0 };
  });
  const bySeq = new Map<number, number>();
  const jobs: { id: number; name: string; at: number }[] = [];
  let task = 500000;
  for (const [key, grams, status, where, days, seq] of [...SPOOLS].sort((x, y) => x[5] - y[5])) {
    const p = product.get(key)!; const net = p.netWeightG; const used = status !== "sealed" && status !== "ordered"; const order = [...orders].reverse().find((o) => o.days >= days) ?? orders[0]; const cents = p.defaultPriceCents ?? 1999; order.cents += cents;
    const gone = status === "empty" || status === "archived"; const end = gone ? days - 55 : 0;
    const row = db.insert(spools).values({ seq, code: formatSpoolCode(seq), productId: p.id, status, purchaseId: order.id, pricePaidCents: cents, orderedAt: at(order.days + 4), receivedAt: status === "ordered" ? null : at(order.days), openedAt: used ? at(days) : null, emptiedAt: gone ? at(end) : null, archivedAt: status === "archived" ? at(end - 1) : null, initialNetG: net, remainingG: grams, remainingSource: used ? (seq % 3 ? "estimate" : "weigh_in") : "estimate", remainingUpdatedAt: used ? at(Math.max(0.3, end)) : null, locationId: where ? place[where] : null, driedAt: where === "dry" ? at(20) : null, batchNumber: seq % 4 ? null : `B${seq}24K`, notes: seq === 38 ? "Strings a little above 215 °C." : null, createdByMemberId: seq % 7 === 0 ? member.id : null, createdAt: at(order.days), updatedAt: at(0.4) }).returning({ id: spools.id }).get();
    bySeq.set(seq, row.id);
    db.insert(usageEvents).values({ spoolId: row.id, occurredAt: at(order.days), kind: "initial", remainingG: net, createdAt: at(order.days) }).run();
    let left = net; let t = days;
    while (used && left - grams > 0.5) {
      const [name, g] = MODELS[Math.floor(rand() * MODELS.length)]; const grams1 = Math.min(left - grams, Math.round(g * (0.94 + rand() * 0.12))); left -= grams1; t = Math.max(end + 0.2, t - (days - end) / Math.max(2, (net - grams) / 95));
      const failed = rand() < 0.07; const ended = now - Math.max(0.2, t - rand() * 0.5) * DAY; const serial = rand() < 0.55 ? P1S_SERIAL : P2S_SERIAL;
      const event = db.insert(usageEvents).values({ spoolId: row.id, occurredAt: new Date(ended), kind: "manual", byPrinter: true, printTaskId: String(task + 1), gramsDelta: -grams1, remainingG: left, note: `Print: ${name}`, createdAt: new Date(ended) } as typeof usageEvents.$inferInsert).returning({ id: usageEvents.id }).get();
      const job = db.insert(printerSyncPrintJobs).values({ serial, taskId: String(++task), subtaskName: name, status: "booked", result: failed ? "FAILED" : "FINISH", startedAt: ended - (0.35 + grams1 / 34) * HOUR, endedAt: ended, lastPercent: failed ? 20 + Math.floor(rand() * 60) : 100, notifiedAt: ended, bookedAt: ended, snapshot: [{ unit: 0, tray: 0, flat: 0, locationId: null, spoolId: row.id, trayUuid: null, filamentId: null, type: p.material, color: null, mapped: true }] } as typeof printerSyncPrintJobs.$inferInsert).returning({ id: printerSyncPrintJobs.id }).get();
      db.insert(printerSyncPrintUsage).values({ jobId: job.id, unitIndex: 0, trayIndex: 0, spoolId: row.id, grams: grams1, status: "booked", usageEventId: event.id, createdAt: ended }).run();
      jobs.push({ id: job.id, name, at: ended });
    }
  }
  for (const o of orders) db.update(purchases).set({ subtotalCents: o.cents, totalCents: o.cents + 410 }).where(eq(purchases.id, o.id)).run();

  // Printers: seen, set up, trays assigned, printing.
  let clock = now - 60_000; const domain = new PrinterSyncDomain({ getDb: () => db, now: () => clock, setTimer: () => ({}), clearTimer: () => {} } as never);
  replaceDevices(db, [{ serial: P1S_SERIAL, name: "P1S", modelCode: "C12", productName: "P1S", online: true }, { serial: P2S_SERIAL, name: "Basement P2S", modelCode: "N7", productName: "P2S", online: true }] as never);
  saveAccount(db, { email: "owner@example.com", uid: opts.uid, tokenCiphertext: encryptSecret(opts.token, Buffer.from(PREVIEW_SECRETS_KEY, "hex"), TOKEN_AAD), tokenObtainedAt: now - DAY, tokenExpiresAt: now + 60 * DAY, devicesFetchedAt: now - DAY } as never);
  const feed = (serial: string, payload: unknown) => { domain.handleReport(serial, payload as never, clock); clock += 400; };
  const reports = fullReports("idle");
  feed(P1S_SERIAL, reports.p1s); feed(P2S_SERIAL, reports.p2sVersion); feed(P2S_SERIAL, reports.p2s);
  const setUp = (serial: string, name: string) => confirmPrinterSetup(db, { promptId: listOpenPrompts(db, { kind: "printer_setup", serial })[0].id, printerId: null, name }, clock);
  const p1s = setUp(P1S_SERIAL, "P1S"), p2s = setUp(P2S_SERIAL, "Basement P2S");
  for (const [printer, slots] of [[p1s, [64, 62, 58]], [p2s, [63, 66, 49, 38]]] as const) slots.forEach((seq, i) => assignSpoolToSlot(db, { locationId: findSlotLocation(db, printer.id, 0, i)!.id, spoolId: bySeq.get(seq)! }, clock));
  for (const serial of [P1S_SERIAL, P2S_SERIAL]) { feed(serial, PREPARE[serial]); feed(serial, RUNNING[serial]); }
  domain.stop();
  db.update(printerSyncPrintJobs).set({ startedAt: now - 2.3 * HOUR }).where(sql`serial = ${P1S_SERIAL} and status = 'running'`).run();
  db.update(printerSyncPrintJobs).set({ startedAt: now - 1.15 * HOUR, planGramsJson: { state: "known", tries: 1, source: "cloud", slots: [{ unit: 0, tray: 1, grams: 57 }], warned: [], noted: [] } } as never).where(sql`serial = ${P2S_SERIAL} and status = 'running'`).run();
  db.update(printerSyncPrintJobs).set({ planGramsJson: { state: "known", tries: 1, source: "cloud", slots: [{ unit: 0, tray: 0, grams: 164 }], warned: [], noted: [] } } as never).where(sql`serial = ${P1S_SERIAL} and status = 'running'`).run();

  // Staples, shopping, sale.
  setStaple(db, id("charcoal"), true, { minSealed: 2 }); setStaple(db, id("ivory"), true, { minSealed: 1, minGrams: 500 }); setStaple(db, id("jade"), true, { minSealed: 1 }); setStaple(db, id("lemon"), true, { minSealed: 0, minGrams: 300 });
  // The e2e camera clip "known-ean13" (e2e/clips.mjs) shows this box; "unknown-ean13" stays unknown.
  learnBarcode(db, { raw: "2009876543213", format: "EAN13", productId: product.get("mandarin")!.id }, new Date(now - 60 * DAY));
  addManualItem(db, { title: "M3 heat-set inserts, 4 mm", quantity: 1 }, null, now - 2 * DAY); addManualItem(db, { title: "Desiccant packs", quantity: 2, note: "The 50 g ones" }, member.id, now - DAY);
  db.insert(saleWatches).values({ productId: id("charcoal"), pageUrl: "https://shop.example.com/pla-matte?variant=1", host: "shop.example.com", status: "ok", reader: "shopify", priceCents: 1599, currency: "USD", available: true, saleFromCents: 1999, saleAt: now - DAY, lowestCents: 1599, lowestAt: now - DAY, readAt: now - HOUR, checkedAt: now - HOUR, nextCheckAt: now + 20 * HOUR, createdAt: now - 90 * DAY, updatedAt: now - HOUR } as typeof saleWatches.$inferInsert).run();
  for (const [d, c] of [[90, 1999], [40, 1799], [30, 1999], [1, 1599]]) db.insert(salePriceHistory).values({ productId: id("charcoal"), priceCents: c, currency: "USD", available: true, at: now - d * DAY }).run();

  // Hotends, plates, upkeep.
  const add = (input: object) => createAccessories(db, input as never, null, now - 100 * DAY) as unknown as { ids: number[] };
  const parts = [add({ kind: "hotend", nozzleDiameterMm: 0.4, nozzleMaterial: "hardened_steel", startHours: 120 }), add({ kind: "hotend", nozzleDiameterMm: 0.4, nozzleMaterial: "stainless_steel" }), add({ kind: "build_plate", plateType: "textured_pei", startHours: 80 }), add({ kind: "build_plate", plateType: "textured_pei" })];
  [p1s, p2s, p1s, p2s].forEach((printer, i) => { try { installAccessory(db, { accessoryId: parts[i].ids[0], printerId: printer.id } as never, null, now - 90 * DAY); } catch (e) { console.warn("[seed] install:", (e as Error).message); } });
  add({ kind: "hotend", nozzleDiameterMm: 0.6, nozzleMaterial: "hardened_steel" }); add({ kind: "build_plate", plateType: "smooth_pei" });
  setStockRule(db, { kind: "hotend", nozzleDiameterMm: 0.4, nozzleMaterial: "hardened_steel", minInStock: 1 } as never, now);
  createTask(db, { printerId: p1s.id, title: "Clean the carbon rods", intervalHours: 50, hoursSinceDone: 62 } as never, null, now); createTask(db, { printerId: p1s.id, title: "Lubricate the Z screws", intervalHours: 100, hoursSinceDone: 95 } as never, null, now); createTask(db, { printerId: p2s.id, title: "Clean the build plate", intervalHours: 200, hoursSinceDone: 10 } as never, null, now);

  // Drying: three times before, one running.
  for (const [days, seqs, hours] of [[48, [53], 8], [20, [44, 29, 30], 12], [11, [24], 6]] as const) { const s = startDrying(db, { spoolIds: seqs.map((q) => bySeq.get(q)!), temperatureC: 55, plannedHours: hours, method: "AMS 2 Pro" } as never, null, now - days * DAY); finishDrying(db, s.session.key, null, now - days * DAY + hours * HOUR); }
  startDrying(db, { spoolIds: [bySeq.get(44)!], temperatureC: 65, plannedHours: 8, method: "Dryer box" } as never, null, now - 2.2 * HOUR);

  // Queue and projects.
  for (const [name, times, note] of [["Headphone hook", 4, null], ["Lamp shade, faceted", 1, "In Lemon Yellow"], ["Dry box holder", 2, null]] as const) { try { addToQueue(db, { key: modelKey(name), times, note } as never, null, now); } catch (e) { console.warn("[seed] queue:", (e as Error).message); } }
  jobs.sort((x, y) => y.at - x.at);
  setPrintsProject(db, jobs.slice(3, 12).map((j) => j.id), createProject(db, { name: "Desk setup", note: "Everything around the new desk" } as never, null, now - 40 * DAY).id, null, now);
  setPrintsProject(db, jobs.slice(20, 25).map((j) => j.id), createProject(db, { name: "Garden lights" } as never, null, now - 70 * DAY).id, null, now);

  const t1 = createSession(db, { userAgent: "studio-preview" }).token;
  const t2 = createSession(db, { userAgent: "studio-preview", actor: { kind: "member", memberId: member.id, displayName: "Sam" } as never }).token;
  return { owner: t1, member: t2 };
}
