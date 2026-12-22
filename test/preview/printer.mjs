// Changes what a printer of the running preview (test/preview/server.ts) reports, within 5 seconds:
//   node test/preview/printer.mjs <p1s|p2s> run [percent] [layer] [minutes left]
//   node test/preview/printer.mjs <p1s|p2s> idle | pause | finish | fail | reset
// PORT as for the preview (default 3160).
import fs from "node:fs";
import path from "node:path";

const SERIALS = { p1s: "01P00A391800123", p2s: "22E00A000000001" };
const [, , printer, what = "reset", percent = "62", layer = "148", minutes = "84"] = process.argv;
const SAYS = {
  run: { gcode_state: "RUNNING", mc_percent: Number(percent), layer_num: Number(layer), mc_remaining_time: Number(minutes) },
  idle: { gcode_state: "IDLE", mc_percent: 0, layer_num: 0, mc_remaining_time: 0 },
  pause: { gcode_state: "PAUSE", mc_percent: 40, layer_num: 90, mc_remaining_time: 120 },
  finish: { gcode_state: "FINISH", mc_percent: 100, mc_remaining_time: 0 },
  fail: { gcode_state: "FAILED", mc_percent: 0, mc_remaining_time: 0 },
};
const serial = SERIALS[printer];
if (!serial || (what !== "reset" && !SAYS[what])) {
  console.error("usage: node test/preview/printer.mjs <p1s|p2s> <run|idle|pause|finish|fail|reset>");
  process.exit(1);
}
const file = path.join("playwright", ".auth", `preview-printers-${process.env.PORT ?? 3160}.json`);
const told = JSON.parse(fs.readFileSync(file, "utf8"));
if (what === "reset") delete told[serial];
else told[serial] = { print: { command: "push_status", msg: 1, ...SAYS[what] } };
fs.writeFileSync(file, JSON.stringify(told));
console.log(`${printer}: ${what}`);
