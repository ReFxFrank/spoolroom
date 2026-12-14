/**
 * Dashboard bodies for the off-device view tests and previews (test/brs-render.test.mjs,
 * scripts/preview.mjs): the mock server's dashboard plus variants for layouts the mock
 * doesn't show. All names, codes and hexes are fictional.
 */
import { buildDashboard } from "../mock/server.mjs";

const clone = (v) => JSON.parse(JSON.stringify(v));

function spool(code, brand, line, material, type, colorName, hex, remainingG, remainingPct, source = "estimate") {
  return { code, brand, line, material, type, colorName, hex, remainingG, remainingPct, source };
}

function spoolSlot(index, label, s, active = false) {
  return { index, label, state: "spool", active, spool: s };
}

/** What ApiTask does once it has downloaded the slot pictures: picture.localUri = tmp:/ file. */
function withDownloadedPictures(body) {
  for (const p of body.printers) {
    for (const s of [...p.amsUnits.flatMap((u) => u.slots), ...(p.externalSpool ? [p.externalSpool] : [])]) {
      if (s.picture) s.picture.localUri = `tmp:/spoolroom-pic-${s.picture.key}.jpg`;
    }
  }
  return body;
}

export function dashboardVariants(now = Date.now()) {
  // The mock's body as the server sends it: slot pictures not downloaded yet (no Poster).
  const base = buildDashboard({ startedAt: now, now, refreshMs: 15000 });

  // The owner's TV (2026-12-12): a CJK print name on the P1S, the P2S printing too, PLA Matte both
  // ways round, and a print name that is only emoji. Slot pictures downloaded from here on.
  const cjk = withDownloadedPictures(clone(base));
  const [p1s, p2s] = cjk.printers;
  p1s.jobName = "厨房手机支架";
  p2s.name = "Basement P2S";
  p2s.state = "printing";
  p2s.jobName = "\u{1F996} Dino 恐竜 x2 · 키링";
  p2s.progressPct = 63;
  p2s.remainingMin = 38;
  p2s.layer = 88;
  p2s.totalLayers = 140;
  p2s.amsUnits[0].slots[1].active = true;
  p2s.amsUnits[0].slots[2] = spoolSlot(2, "A3", spool("S-0080", "Bambu Lab", "", "PLA Matte", "PLA Matte", "桜ピンク", "#F4A6C0", 640, 64));
  p1s.amsUnits[0].slots[2] = spoolSlot(2, "A3", spool("S-0081", "Bambu Lab", "PLA Silk+", "PLA", "PLA Silk+", "Gold", "#D4AF37", 455, 46, "ams"));
  delete p1s.externalSpool;

  const emojiOnly = clone(cjk);
  emojiOnly.printers[0].jobName = "\u{1F996}\u{1F995}";

  // One printer: the whole width.
  const single = clone(cjk);
  single.printers = [single.printers[0]];

  // Many units: two AMS, an AMS HT and the external spool on one printer, next to another.
  const many = withDownloadedPictures(clone(base));
  const big = many.printers[0];
  big.amsUnits.push({
    id: "ams_p1s_1",
    label: "AMS B",
    model: "ams",
    humidityPct: 22,
    tempC: 26,
    slots: [
      spoolSlot(0, "B1", spool("S-0090", "Elegoo", "PLA Matte", "PLA", "PLA Matte", "Ivory", "#F2ECD9", 980, 98)),
      { index: 1, label: "B2", state: "empty", active: false },
      spoolSlot(2, "B3", spool("S-0091", "Bambu Lab", "PETG HF", "PETG", "PETG HF", "Black", "#000000", 120, 12, "ams")),
      { index: 3, label: "B4", state: "unknown", active: false },
    ],
  });
  big.amsUnits.push({
    id: "ams_p1s_128",
    label: "AMS HT A",
    model: "ams_ht",
    humidityPct: 9,
    tempC: 45,
    slots: [spoolSlot(0, "HT-A", spool("S-0092", "Bambu Lab", "PAHT-CF", "PAHT-CF", "PAHT-CF", "Black", "#1A1A1A", 600, 60))],
  });

  // Maintenance and stock (2026-12-12): many of each, long and CJK names; maintenance only; none.
  const upkeep = clone(cjk);
  upkeep.maintenance = [
    { title: "Clean and lubricate the carbon rods and the linear bearings", target: "Workshop P1S", state: "overdue", hoursOver: 12.4 },
    { title: "ノズル清掃", target: "Basement P2S", state: "overdue", hoursOver: 0 },
    { title: "Replace the hotend", target: "0.4 mm hardened steel hotend (spare)", state: "due_soon", hoursLeft: 4.4 },
    { title: "Check the belt tension", target: "Workshop P1S", state: "due_soon", hoursLeft: 0.3 },
    { title: "Clean the build plate", target: "Basement P2S", state: "due_soon", hoursLeft: 9 },
  ];
  upkeep.lowStock = [
    ...upkeep.lowStock,
    { productName: "PLA Matte Charcoal · any brand", material: "PLA", type: "PLA Matte", colorName: "Charcoal", hex: "#1F1F1F", spoolsLeft: 1, totalRemainingG: 240, anyBrand: true },
    { productName: "Polymaker PolyTerra PLA 桜ピンク", material: "PLA", type: "PLA", colorName: "桜ピンク", hex: "#F4A6C0", spoolsLeft: 0, totalRemainingG: 0 },
  ];
  upkeep.accessoryLowStock = [
    { kind: "hotend", title: "0.4 mm hardened steel hotend", inStock: 0, minInStock: 1 },
    { kind: "build_plate", title: "Textured PEI", inStock: 1, minInStock: 2 },
  ];

  // Few: one job, one filament, one plate (both sections, nothing hidden).
  const upkeepFew = clone(cjk);
  upkeepFew.maintenance = [upkeep.maintenance[0]];
  upkeepFew.lowStock = [upkeepFew.lowStock[0]];
  upkeepFew.accessoryLowStock = [upkeep.accessoryLowStock[1]];

  // Maintenance only, no low stock at all.
  const maintenanceOnly = clone(cjk);
  maintenanceOnly.maintenance = upkeep.maintenance.slice(0, 3);
  maintenanceOnly.lowStock = [];
  maintenanceOnly.accessoryLowStock = [];

  // Accessories only (filament fine, nothing due).
  const accessoriesOnly = clone(cjk);
  accessoriesOnly.maintenance = [];
  accessoriesOnly.lowStock = [];
  accessoriesOnly.accessoryLowStock = upkeep.accessoryLowStock;

  // Nothing due, nothing low: no strip.
  const upkeepNone = clone(cjk);
  upkeepNone.maintenance = [];
  upkeepNone.lowStock = [];
  upkeepNone.accessoryLowStock = [];

  // An any-brand staple alone in the strip (and a product staple beside it).
  const anyBrand = clone(cjk);
  anyBrand.maintenance = [];
  anyBrand.accessoryLowStock = [];
  anyBrand.lowStock = [upkeep.lowStock[0], upkeep.lowStock.find((i) => i.anyBrand)];

  // Run-out warning (2026-12-13): the P1S printing with a spool that may run out; the P2S without.
  const runout = clone(cjk);
  runout.printers[0].state = "printing";
  runout.printers[0].runout = { spoolCode: "S-0042", slotLabel: "A1", atPercent: 70, text: "S-0042 may run out around 70 %" };
  const runoutMany = clone(many);
  runoutMany.printers[0].runout = { spoolCode: "S-0091", slotLabel: "B3", atPercent: 100, text: "S-0091 may run out near the end" };
  // A warning on a printer that isn't printing is never drawn (the server never sends one).
  const runoutIdle = clone(runout);
  runoutIdle.printers[0].state = "idle";
  for (const p of runoutIdle.printers.slice(1)) delete p.runout;

  // An older server: no maintenance or accessoryLowStock keys at all.
  const oldServer = clone(base);
  for (const p of oldServer.printers) delete p.runout;
  delete oldServer.maintenance;
  delete oldServer.accessoryLowStock;

  return { base, cjk, emojiOnly, single, many, upkeep, upkeepFew, maintenanceOnly, accessoriesOnly, upkeepNone, anyBrand, runout, runoutMany, runoutIdle, oldServer };
}

/** Fixture(name) as string: each variant's JSON as a BrightScript string literal. */
export function fixtureBrs(variants) {
  const lines = ["function Fixture(name as string) as string"];
  for (const [name, body] of Object.entries(variants)) {
    lines.push(`    if name = "${name}" then return "${JSON.stringify(body).replace(/"/g, '""')}"`);
  }
  lines.push('    return ""', "end function", "");
  return lines.join("\n");
}
