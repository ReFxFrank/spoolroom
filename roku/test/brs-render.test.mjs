/**
 * Renders the channel's SceneGraph views in the off-device BrightScript
 * interpreter (@rokucommunity/brs) with the mock dashboard and checks what text
 * and fills end up in the node tree. Catches runtime errors in the view code
 * (wrong field names, type mismatches, bad indexes) without a Roku.
 * The address screen is driven with remote keys (the interpreter's triggerKeyEvent).
 * Not covered: real rendering, fonts, the Task thread, networking,
 * ChoiceDialog (the interpreter has no LabelList) and MainScene.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { dashboardVariants, fixtureBrs } from "./fixtures.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let dir;
const scenarios = new Map();

before(() => {
  dir = mkdtempSync(path.join(tmpdir(), "spoolroom-roku-"));
  const now = Date.now();
  // generatedAt as epoch ms is above 2^31; brs and the device both parse it (LongInteger / Double).
  const fixture = path.join(dir, "fixture.brs");
  writeFileSync(fixture, fixtureBrs(dashboardVariants(now)));

  const cli = path.join(ROOT, "node_modules", "@rokucommunity", "brs", "bin", "cli.js");
  const run = spawnSync(process.execPath, [cli, "--no-color", "-r", "src", fixture, "test/brs/render_probe.brs"], { cwd: ROOT, encoding: "utf8" });
  const output = `${run.stdout}${run.stderr}`;
  assert.equal(run.status, 0, output);
  // The interpreter has no Task node; ApiTask is never built in this test, so that one warning is expected.
  const problems = output.replace(/^Warning: XML component 'ApiTask' extends unknown component 'Task'\. Ignoring extension\.$/m, "");
  assert.doesNotMatch(problems, /BRIGHTSCRIPT: ERROR|Invalid value|not a function|Type Mismatch|Uninitialized|unknown component|Warning/i, output);
  let current = null;
  for (const line of run.stdout.split(/\r?\n/)) {
    if (line.startsWith("== ")) {
      current = { text: [], cjk: [], colors: [], posters: [], submit: null, raw: [] };
      scenarios.set(line.slice(3).trim(), current);
    } else if (current && line.startsWith("T ")) current.text.push(line.slice(2));
    else if (current && line.startsWith("F ")) current.cjk.push(line.slice(2));
    else if (current && line.startsWith("C ")) current.colors.push(line.slice(2).trim());
    else if (current && line.startsWith("P ")) current.posters.push(line.slice(2).trim());
    else if (current && line.startsWith("S ")) current.submit = line.slice(2);
    if (current) current.raw.push(line);
  }
});

after(() => rmSync(dir, { recursive: true, force: true }));


const text = (name) => {
  const s = scenarios.get(name);
  assert.ok(s, `scenario ${name} ran`);
  return s.text;
};
const has = (name, wanted) => assert.ok(text(name).some((t) => t.includes(wanted)), `${name}: expected "${wanted}" in\n${text(name).join("\n")}`);
const lacks = (name, unwanted) => assert.ok(!text(name).some((t) => t.includes(unwanted)), `${name}: did not expect "${unwanted}"`);

test("before any data: connecting placeholder, no printers", () => {
  has("dashboard-empty", "Connecting to SPOOLROOM...");
  has("dashboard-empty", "Loading your printers and spools...");
});

test("compact view: both printers, job progress, slots, low stock and alerts", () => {
  const n = "dashboard-compact";
  for (const t of ["Workshop P1S", "Office P2S", "Printing", "Idle", "Benchy fleet x4 - PETG", "42 %", "Layer 130 / 310", "Updated just now"]) has(n, t);
  has(n, "min left");
  has(n, "Humidity 18 %");
  has(n, "AMS 2 Pro");
  // Every spool shows its color name and hex (or "No hex") next to the swatch.
  for (const t of ["Jade White", "#FFFFFF", "Lake Blue", "#1F79E5", "Galaxy Purple", "No hex", "#F2A7C3 / #F6D365 / #8FD3F4", "Charcoal Black", "#2B2B2D"]) has(n, t);
  has(n, "IN USE");
  has(n, "Empty");
  // A tray the AMS read that isn't in SPOOLROOM: its material, color name and hex, said so.
  has(n, "Not in SPOOLROOM");
  has(n, "Forest Green");
  has(n, "#3A7D44");
  // The P2S holder hasn't been read: compact view hides an external holder without a spool.
  lacks(n, "not read yet");
  has(n, "Low stock");
  has(n, "1 spool left, 72 g");
  // "none left": the third item, shown when maintenance doesn't share the strip (an older server).
  has("dashboard-old-server", "none left");
  has(n, "Reorder?");
  has(n, "OK: detailed view");
  lacks(n, "Left / Right");
});

test("swatch fills are the exact hex, fully opaque; an unknown hex gets the neutral checker", () => {
  const colors = scenarios.get("dashboard-compact").colors;
  for (const c of ["0xFFFFFFFF", "0x1F79E5FF", "0x2B2B2DFF", "0xF2A7C3FF", "0xF6D365FF", "0x8FD3F4FF", "0x000000FF", "0xC8102EFF", "0x3A7D44FF"]) {
    assert.ok(colors.includes(c), `fill ${c} present`);
  }
  assert.ok(colors.includes("0x7A7A82FF"), "neutral swatch ring");
  assert.ok(colors.includes("0x2C2C31FF") && colors.includes("0x3F3F46FF"), "unknown-color checker");
  for (const c of colors) assert.match(c, /^0x[0-9A-F]{6}FF$/, `every rectangle is opaque (${c})`);
});

test("detailed view: one printer per page, Left/Right pages through them", () => {
  has("dashboard-detailed-1", "Workshop P1S");
  lacks("dashboard-detailed-1", "Office P2S");
  has("dashboard-detailed-1", "Printer 1 of 2");
  has("dashboard-detailed-1", "Left / Right: more printers");
  has("dashboard-detailed-1", "S-0042");
  has("dashboard-detailed-1", "weighed");
  has("dashboard-detailed-1", "812 g");
  has("dashboard-detailed-1", "External spool");
  lacks("dashboard-detailed-1", "Low stock");
  has("dashboard-detailed-2", "Office P2S");
  has("dashboard-detailed-2", "Printer 2 of 2");
  has("dashboard-detailed-2", "from AMS");
  has("dashboard-detailed-2", "Not in SPOOLROOM");
  has("dashboard-detailed-2", "Add it to track it");
  has("dashboard-detailed-2", "PETG");
  // The external holder nothing was read for yet: plain unknown.
  has("dashboard-detailed-2", "Unknown");
  has("dashboard-detailed-2", "not read yet");
});

const cjk = (name) => scenarios.get(name).cjk;

test("slot tiles name the filament type (PLA Matte apart from PLA) in full", () => {
  const n = "dashboard-cjk";
  // Catalog-style (material PLA + line PLA Matte) and hand-entered (material PLA Matte) both read "PLA Matte".
  assert.equal(text(n).filter((t) => t === "PLA Matte").length, 2, text(n).join("\n"));
  for (const t of ["PETG HF", "PLA Silk+", "PLA Silk Multi-Color"]) assert.ok(text(n).includes(t), `tile type "${t}" in full`);
  lacks(n, "...");
  // An older server without `type`: the material.
  has("dashboard-compact", "PLA");
});

test("CJK print, printer and color names use the bundled font; undrawable characters are left out", () => {
  const n = "dashboard-cjk";
  has(n, "厨房手机支架");
  has(n, "Basement P2S");
  has(n, "桜ピンク");
  // The dinosaur emoji can't be drawn: left out, the rest (Japanese, Korean) kept.
  has(n, "Dino 恐竜 x2 · 키링");
  lacks(n, "\u{1F996}");
  for (const t of ["厨房手机支架", "Dino 恐竜 x2 · 키링", "桜ピンク"]) assert.ok(cjk(n).includes(t), `${t} drawn with the CJK font`);
  // Latin-only text keeps the system font.
  assert.ok(!cjk(n).some((t) => /^[\x20-\x7e]*$/.test(t)), cjk(n).join("\n"));
  // A print name with nothing drawable still says there is a print.
  has("dashboard-emoji-only", "Print (name not shown)");
});

test("run-out warning: drawn in amber while a print runs, never otherwise or on an older server", () => {
  has("dashboard-runout", "S-0042 may run out around 70 %");
  has("dashboard-runout-many", "S-0091 may run out near the end");
  lacks("dashboard-runout-idle", "may run out");
  has("dashboard-cjk", "S-0057 may run out around 80 %"); // the mock's printing printer carries one
  lacks("dashboard-old-server", "may run out");
  // The slot tiles still show with the extra line.
  has("dashboard-runout", "A1");
});

test("one printer, and a printer with two AMS, an AMS HT and the external spool", () => {
  has("dashboard-single", "厨房手机支架");
  lacks("dashboard-single", "Basement P2S");
  lacks("dashboard-single", "Left / Right");
  const n = "dashboard-many";
  // Compact, two printers side by side: what doesn't fit is counted, as before.
  for (const t of ["Workshop P1S", "Office P2S", "AMS A"]) has(n, t);
  has(n, "+3 more (OK: detailed view)");
  for (const t of ["AMS B", "AMS HT", "External"]) has("dashboard-many-detailed", t);
  has("dashboard-many-detailed", "PAHT-CF");
  has("dashboard-many-detailed", "Ivory");
});

test("maintenance and low stock share one strip: overdue red, due soon amber, hotends and plates beside filament", () => {
  // The mock: one overdue job, one due soon, three filament items and a hotend (two jobs, one stock chip).
  const n = "dashboard-compact";
  for (const t of ["Maintenance", "Clean the carbon rods", "Overdue by 12 h", "Workshop P1S", "Replace the hotend", "Due in 5 h", "Low stock", "+3 more"]) has(n, t);
  // Both sections: three wider chips, two for maintenance, one for low stock, the rest counted.
  const u = "dashboard-upkeep";
  for (const t of ["Maintenance", "Overdue by 12 h", "Overdue now", "ノズル清掃", "+3 more", "Low stock", "Charcoal", "+6 more"]) has(u, t);
  lacks(u, "Check the belt tension");
  assert.ok(scenarios.get(u).colors.includes("0xF87171FF"), "red edge for overdue");
  assert.ok(scenarios.get(u).colors.includes("0x3A1717FF"), "red tint for overdue");
  assert.ok(cjk(u).includes("ノズル清掃"), "a CJK job title uses the bundled font");
  // One of each: everything shown, an accessory chip says what it is and how many spares.
  const f = "dashboard-upkeep-few";
  for (const t of ["Maintenance", "Low stock", "Textured PEI", "Build plate", "1 spare, keep 2"]) has(f, t);
  lacks(f, "more");
  // Maintenance only: up to four jobs, amber for due soon, no low-stock title.
  const mo = "dashboard-maintenance-only";
  for (const t of ["Maintenance", "Due in 4 h", "0.4 mm hardened steel hotend (spare)"]) has(mo, t);
  lacks(mo, "Low stock");
  assert.ok(scenarios.get(mo).colors.includes("0xFBBF24FF"), "amber edge for due soon");
  // Accessories only: the low-stock strip with a hotend and a plate.
  const ao = "dashboard-accessories-only";
  for (const t of ["Low stock", "0.4 mm hardened steel hotend", "No spares, keep 1", "Textured PEI", "Build plate"]) has(ao, t);
  lacks(ao, "Maintenance");
  // Nothing due, nothing low: no strip at all.
  // An any-brand staple draws like any low-stock row: its label (with "any brand"), color and swatch hex.
  for (const t of ["Low stock", "Charcoal", "PLA Matte Charcoal \u00b7 any brand", "#1F1F1F"]) has("dashboard-any-brand", t);
  lacks("dashboard-upkeep-none", "Maintenance");
  lacks("dashboard-upkeep-none", "Low stock");
  // The detailed view keeps the strip hidden, as before.
  lacks("dashboard-upkeep-detailed", "Maintenance");
  // An older server without the new arrays: low stock as before, no maintenance.
  has("dashboard-old-server", "Low stock");
  has("dashboard-old-server", "1 spool left, 72 g");
  lacks("dashboard-old-server", "Maintenance");
  lacks("dashboard-old-server", "Hotend");
});

test("slot pictures: a Poster on the downloaded tmp: file beside the swatch, which keeps its hex and name", () => {
  const pics = (n) => scenarios.get(n).posters.filter((u) => u.startsWith("tmp:/spoolroom-pic-"));
  // Not downloaded yet (the server's body as is): no picture, the tile as before.
  assert.deepEqual(pics("dashboard-compact"), []);
  // Downloaded: the P1S A1 (Jade White) and the P2S A1 (multi-color) tiles show their pictures.
  assert.deepEqual(pics("dashboard-cjk").sort(), ["tmp:/spoolroom-pic-5e1f0a2b3c4d5e6f708192a3b4c5d6e7.jpg", "tmp:/spoolroom-pic-9c8b7a6f5e4d3c2b1a0f9e8d7c6b5a49.jpg"]);
  for (const t of ["Jade White", "#FFFFFF", "#F2A7C3 / #F6D365 / #8FD3F4"]) has("dashboard-cjk", t);
  assert.ok(scenarios.get("dashboard-cjk").colors.includes("0xFFFFFFFF"), "the Jade White swatch is still drawn");
  // Short tiles (the P1S with four units on its card) keep the swatch only.
  assert.ok(!pics("dashboard-many").some((u) => u.includes("5e1f0a2b3c4d5e6f708192a3b4c5d6e7")), pics("dashboard-many").join("\n"));
});

test("offline: banner over the last data", () => {
  has("dashboard-offline", "Can't reach SPOOLROOM (timed out). Showing data from");
  has("dashboard-offline", "Retrying in");
  has("dashboard-offline", "Office P2S");
});

test("no printers yet: friendly empty state", () => {
  has("dashboard-no-printers", "No printers yet.");
  lacks("dashboard-no-printers", "Can't reach SPOOLROOM");
});

test("pairing: big spaced code, where to enter it, countdown, problems", () => {
  has("pairing-getting-code", "Getting a code...");
  has("pairing-code", "ACD 479");
  has("pairing-code", "Settings > People > TVs");
  has("pairing-code", "Code expires in 10:00");
  has("pairing-code", "Waiting for approval...");
  has("pairing-code", "Server: spoolroom.example.com");
  has("pairing-code", "Back: exit");
  lacks("pairing-code", "change address");
  has("pairing-trouble", "Trying again in 10 s.");
});

test("pairing: an address typed on the TV can be changed with *; no server yet shows no Server line", () => {
  has("pairing-typed-address", "Server: spoolroom.example.com");
  has("pairing-typed-address", "*: change address");
  lacks("pairing-no-server", "Server:");
});

const submitted = (name) => {
  const s = scenarios.get(name);
  assert.ok(s, `scenario ${name} ran`);
  return s.submit;
};

test("address screen: title, example, https:// prefilled, the keyboard, nothing sent yet", () => {
  const n = "address-start";
  has(n, "Your SPOOLROOM address");
  has(n, "spoolroom.example.com");
  assert.ok(text(n).includes("https://|"), text(n).join("\n"));
  for (const k of ["a", "m", "n", "z", "0", ".", "-", ":", "https://", "http://", ".com", ".net", ".org", "Delete", "Clear", "Connect"]) {
    assert.ok(text(n).includes(k), `key "${k}"`);
  }
  has(n, "Back: exit");
  assert.equal(submitted(n), "");
  // The focused key ("a") is the accent; every fill is opaque.
  assert.ok(scenarios.get(n).colors.includes("0xCC4A12FF"), "a focused key");
});

test("address screen: arrows + OK, Replay deletes, remote keyboard letters type; Connect sends the text", () => {
  assert.ok(text("address-typed").includes("https://spool.my-house.net|"), text("address-typed").join("\n"));
  assert.equal(submitted("address-typed"), "");
  assert.equal(submitted("address-submitted"), "https://spool.my-house.net");
});

test("address screen: checking blocks a second Connect; errors and the old address show", () => {
  has("address-checking", "Checking spool.my-house.net...");
  assert.equal(submitted("address-checking"), "", "Play while checking sends nothing");
  has("address-error", "isn't a SPOOLROOM server");
  assert.ok(scenarios.get("address-error").colors.length > 0);
  assert.ok(text("address-prefilled").includes("https://spool.my-house.net|"));
  // Up from Connect is .net; two to the left is http://, which swaps the scheme.
  assert.ok(text("address-http").includes("http://spool.my-house.net|"), text("address-http").join("\n"));
  // Down from http:// is Clear: back to the prefill.
  assert.ok(text("address-cleared").includes("https://|"), text("address-cleared").join("\n"));
  // A long address shows its end.
  assert.ok(text("address-long").some((t) => t.startsWith("...") && t.endsWith("dyn-dns.net|")), text("address-long").join("\n"));
});
