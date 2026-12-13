// Fictional P1S + AMS report frames for the Phase 5 e2e specs, written for SPOOLROOM (not copied
// from anywhere). Shapes follow the documented P1-series push_status report: msg 0 = full frame,
// msg 1 = delta carrying only what changed, no per-tray `state`, `vt_tray` for the external spool.
// Serials, tray UUIDs and tag UIDs are invented. The RFID spools use the fictional catalog colors
// in e2e/fixtures/catalog/bambustudio.json (GFA00 + color code Z0 = 99001 "E2E Test Lagoon",
// Z1 = 99002 "E2E Test Ember").

import { FAKE_P1S_SERIAL, FAKE_P2S_SERIAL } from "../../support/fake-bambu-constants.mjs";

/** Match the fake Bambu Cloud's bind answer (e2e/support/fake-bambu.mjs). */
export const P1S_SERIAL = FAKE_P1S_SERIAL;
export const P2S_SERIAL = FAKE_P2S_SERIAL;

export const RFID_LAGOON = { uuid: "E2E0A1A1B2B2C3C3D4D4E5E5F6F60001", tagUid: "E2E0111122223333", tagUidOtherSide: "E2E0444455556666" };
export const RFID_EMBER = { uuid: "E2E0A1A1B2B2C3C3D4D4E5E5F6F60002", tagUid: "E2E0777788889999" };

type Rfid = { uuid: string; tagUid: string };

function rfidTray(id: number, rfid: Rfid, o: { idName: string; color: string; remain: number }) {
  return {
    id: String(id),
    remain: o.remain,
    k: 0.02,
    n: 1,
    cali_idx: -1,
    tag_uid: rfid.tagUid,
    tray_id_name: o.idName,
    tray_info_idx: "GFA00",
    tray_type: "PLA",
    tray_sub_brands: "PLA Basic",
    tray_color: o.color,
    tray_weight: "1000",
    tray_diameter: "1.75",
    tray_temp: "55",
    tray_time: "8",
    bed_temp_type: "1",
    bed_temp: "35",
    nozzle_temp_max: "230",
    nozzle_temp_min: "190",
    xcam_info: "000000000000000000000000",
    tray_uuid: rfid.uuid,
    ctype: 0,
    cols: [o.color],
  };
}

/** A spool without RFID: the owner set the material and color in Handy. */
function plainTray(id: number, o: { idx: string; type: string; color: string }) {
  return {
    id: String(id),
    remain: -1,
    k: 0.02,
    n: 1,
    cali_idx: -1,
    tag_uid: "0000000000000000",
    tray_id_name: "",
    tray_info_idx: o.idx,
    tray_type: o.type,
    tray_sub_brands: "",
    tray_color: o.color,
    tray_weight: "0",
    tray_diameter: "0.00",
    tray_temp: "0",
    tray_time: "0",
    bed_temp_type: "0",
    bed_temp: "0",
    nozzle_temp_max: "240",
    nozzle_temp_min: "190",
    xcam_info: "000000000000000000000000",
    tray_uuid: "00000000000000000000000000000000",
    ctype: 0,
    cols: [o.color],
  };
}

export const lagoonTray = (id: number, remain: number, tagUid = RFID_LAGOON.tagUid) =>
  rfidTray(id, { uuid: RFID_LAGOON.uuid, tagUid }, { idName: "A00-Z0", color: "2A6F97FF", remain });
export const emberTray = (id: number, remain: number) => rfidTray(id, RFID_EMBER, { idName: "A00-Z1", color: "C8553DFF", remain });
/** Third-party grey PETG (matches the e2e product "eSUN PETG Test Grey", #8A8D8F). */
export const greyPetgTray = (id: number) => plainTray(id, { idx: "GFG99", type: "PETG", color: "8A8D8FFF" });

let seq = 2000;
const nextSeq = () => String(++seq);

/**
 * Full frame (what a pushall answer or the periodic full report looks like): slot 1 holds the
 * third-party grey PETG, slots 0, 2 and 3 are empty, nothing printing.
 */
export function p1sFull(trays: { id: number; tray: Record<string, unknown> }[] = [{ id: 1, tray: greyPetgTray(1) }]) {
  const bySlot = new Map(trays.map((t) => [t.id, t.tray]));
  let bits = 0;
  for (const t of trays) bits |= 1 << t.id;
  return {
    print: {
      command: "push_status",
      msg: 0,
      sequence_id: nextSeq(),
      gcode_state: "IDLE",
      mc_percent: 0,
      mc_remaining_time: 0,
      layer_num: 0,
      total_layer_num: 0,
      task_id: "0",
      subtask_id: "0",
      subtask_name: "",
      print_type: "idle",
      ams_status: 0,
      ams_rfid_status: 0,
      hw_switch_state: 0,
      home_flag: 0x80 | 0x100,
      nozzle_temper: 24.5,
      bed_temper: 22.1,
      wifi_signal: "-48dBm",
      ams: {
        ams: [
          {
            id: "0",
            humidity: "4",
            temp: "23.6",
            tray: [0, 1, 2, 3].map((i) => bySlot.get(i) ?? { id: String(i) }),
          },
        ],
        ams_exist_bits: "1",
        tray_exist_bits: bits.toString(16),
        tray_is_bbl_bits: "0",
        tray_tar: "255",
        tray_now: "255",
        tray_pre: "255",
        tray_read_done_bits: bits.toString(16),
        tray_reading_bits: "0",
        version: 7,
        insert_flag: true,
        power_on_flag: false,
      },
      vt_tray: {
        id: "254",
        tag_uid: "0000000000000000",
        tray_id_name: "",
        tray_info_idx: "",
        tray_type: "",
        tray_sub_brands: "",
        tray_color: "00000000",
        tray_weight: "0",
        tray_diameter: "0.00",
        tray_uuid: "00000000000000000000000000000000",
        remain: 0,
      },
    },
  };
}

export const delta = (print: Record<string, unknown>) => ({ print: { command: "push_status", msg: 1, sequence_id: nextSeq(), ...print } });

/** A spool goes into `slot`: the exist bit flips and the RFID read starts (exist bits after the insert). */
export const insertStart = (slot: number, existBits: number) =>
  delta({ ams_status: 0x0200, ams: { tray_exist_bits: existBits.toString(16), tray_reading_bits: (1 << slot).toString(16) } });

/** ...then the tag is read and the tray data arrives. */
export const insertRead = (slot: number, tray: Record<string, unknown>, existBits: number) =>
  delta({
    ams_status: 0,
    ams: {
      ams: [{ id: "0", tray: [tray] }],
      tray_exist_bits: existBits.toString(16),
      tray_reading_bits: "0",
      tray_read_done_bits: existBits.toString(16),
    },
  });

/** The spool in `slot` is pulled out. */
export const removeTray = (slot: number, existBits: number) =>
  delta({ ams: { tray_exist_bits: existBits.toString(16), ams: [{ id: "0", tray: [{ id: String(slot) }] }] } });

export const printPrepare = (taskId: string, name: string) =>
  delta({ gcode_state: "PREPARE", task_id: taskId, subtask_id: String(Number(taskId) + 1), subtask_name: name, mc_percent: 0, layer_num: 0, total_layer_num: 100 });
export const printRunning = (percent: number, trayNow: number) =>
  delta({ gcode_state: "RUNNING", mc_percent: percent, layer_num: percent, ams: { tray_now: String(trayNow) } });
export const printFinish = () => delta({ gcode_state: "FINISH", mc_percent: 100, layer_num: 100 });
/** Cancelled from the printer: FAILED, and mc_percent resets to 0 (so the last progress must come from earlier frames). */
export const printCancelled = () => delta({ gcode_state: "FAILED", mc_percent: 0, print_error: 50348044 });
export const printIdle = () => delta({ gcode_state: "IDLE", mc_percent: 0, ams: { tray_now: "255" } });

/** A my/tasks hit as Bambu Cloud lists it (status 2 = finished, 3 = failed / cancelled, 4 = running). `ams` = flat AMS slot. */
export function cloudTask(o: { id: string; title: string; status: 2 | 3 | 4; slots: { ams: number; weight: number; type: string; filamentId?: string }[] }) {
  return {
    id: Number(o.id),
    designId: 0,
    designTitle: "",
    instanceId: 0,
    modelId: "",
    title: o.title,
    cover: "",
    status: o.status,
    feedbackStatus: 0,
    startTime: new Date().toISOString(),
    endTime: new Date().toISOString(),
    weight: o.slots.reduce((sum, s) => sum + s.weight, 0),
    length: 0,
    costTime: 600,
    profileId: 0,
    plateIndex: 1,
    plateName: "",
    deviceId: P1S_SERIAL,
    amsDetailMapping: o.slots.map((s) => ({
      ams: s.ams,
      sourceColor: "",
      targetColor: "",
      filamentId: s.filamentId ?? (s.type === "PETG" ? "GFG99" : "GFA00"),
      filamentType: s.type,
      targetFilamentType: "",
      weight: s.weight,
    })),
    mode: "cloud_file",
    isPublicProfile: false,
    isPrintable: true,
    deviceModel: "P1S",
    deviceName: "Workshop P1S",
    bedType: "textured_plate",
  };
}
