// A P1S + AMS session written for SPOOLROOM's tests (not copied from anywhere). Field names and
// shapes follow the documented P1-series report: no per-tray `state`, no AMS `info`, `vt_tray` for
// the external spool, deltas that carry only what changed. Serial, UUIDs and tag UIDs are fictional.

export const P1S_SERIAL = "TEST-P1S-0001";

/** Fictional RFID identities (32 / 16 hex chars, like tray_uuid / tag_uid). */
export const RFID_A = { uuid: "A1A1A1A1B2B2B2B2C3C3C3C3D4D4D4D4", tagUid: "1111222233334444", tagUidOtherSide: "5555666677778888" };
export const RFID_B = { uuid: "0F0E0D0C0B0A09080706050403020100", tagUid: "99AA99AA99AA99AA" };

function rfidTray(id: number, rfid: { uuid: string; tagUid: string }, opts: { idx: string; idName: string; color: string; remain: number; sub: string; type?: string }) {
  return {
    id: String(id),
    remain: opts.remain,
    k: 0.02,
    n: 1,
    cali_idx: -1,
    tag_uid: rfid.tagUid,
    tray_id_name: opts.idName,
    tray_info_idx: opts.idx,
    tray_type: opts.type ?? "PLA",
    tray_sub_brands: opts.sub,
    tray_color: opts.color,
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
    cols: [opts.color],
  };
}

function plainTray(id: number, opts: { idx: string; type: string; color: string }) {
  return {
    id: String(id),
    remain: -1,
    k: 0.02,
    n: 1,
    cali_idx: -1,
    tag_uid: "0000000000000000",
    tray_id_name: "",
    tray_info_idx: opts.idx,
    tray_type: opts.type,
    tray_sub_brands: "",
    tray_color: opts.color,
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
    cols: [opts.color],
  };
}

export const RFID_A_TRAY = (id: number, remain: number) =>
  rfidTray(id, RFID_A, { idx: "GFA00", idName: "A00-W1", color: "FFFFFFFF", remain, sub: "PLA Basic" });
export const RFID_B_TRAY = (id: number, remain: number) =>
  rfidTray(id, RFID_B, { idx: "GFA01", idName: "A01-K01", color: "000000FF", remain, sub: "PLA Matte" });

/** Full frame (as a pushall answer would be): slots 0 RFID, 1 third-party PETG, 2 empty, 3 third-party PLA. */
export function p1sFull() {
  return {
    print: {
      command: "push_status",
      msg: 0,
      sequence_id: "1001",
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
      wifi_signal: "-50dBm",
      lights_report: [{ node: "chamber_light", mode: "off" }],
      ams: {
        ams: [
          {
            id: "0",
            humidity: "4",
            temp: "24.1",
            tray: [
              RFID_A_TRAY(0, 80),
              plainTray(1, { idx: "GFG99", type: "PETG", color: "1F6FD0FF" }),
              { id: "2" },
              plainTray(3, { idx: "GFL99", type: "PLA", color: "D357FEFF" }),
            ],
          },
        ],
        ams_exist_bits: "1",
        tray_exist_bits: "b",
        tray_is_bbl_bits: "1",
        tray_tar: "255",
        tray_now: "255",
        tray_pre: "255",
        tray_read_done_bits: "b",
        tray_reading_bits: "0",
        version: 12,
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

export const delta = (print: Record<string, unknown>) => ({ print: { command: "push_status", msg: 1, ...print } });

/** Spool B (RFID) goes into slot 2: the exist bit flips and the read starts... */
export const insertStart = () => delta({ ams_status: 0x0200, ams: { tray_exist_bits: "f", tray_reading_bits: "4" } });
/** ...then the tag is read and the tray data arrives. */
export const insertRead = () =>
  delta({
    ams_status: 0,
    ams: {
      ams: [{ id: "0", tray: [RFID_B_TRAY(2, 95)] }],
      tray_reading_bits: "0",
      tray_read_done_bits: "f",
      tray_is_bbl_bits: "5",
    },
  });
/** The third-party PETG in slot 1 is pulled out. */
export const removeSlot1 = () => delta({ ams: { tray_exist_bits: "9", ams: [{ id: "0", tray: [{ id: "1" }] }] } });

export const printPrepare = () => delta({ gcode_state: "PREPARE", task_id: "700001", subtask_id: "700002", subtask_name: "Cable clip", mc_percent: 0, layer_num: 0, total_layer_num: 120 });
export const printRunning = (percent: number, layer: number, trayNow = "0") =>
  delta({ gcode_state: "RUNNING", mc_percent: percent, layer_num: layer, ams: { tray_now: trayNow } });
export const remainDrop = (remain: number) => delta({ ams: { ams: [{ id: "0", tray: [{ ...RFID_A_TRAY(0, remain) }] }] } });
export const printFailedResetPercent = () => delta({ gcode_state: "FAILED", mc_percent: 0 });
export const printFinish = () => delta({ gcode_state: "FINISH", mc_percent: 100, layer_num: 120 });

/** Two more fictional RFID spools, for a P1S whose four slots all hold Bambu spools. */
export const RFID_C = { uuid: "C0C1C2C3C4C5C6C7C8C9CACBCCCDCECF", tagUid: "CCCC0000CCCC0000" };
export const RFID_D = { uuid: "D0D1D2D3D4D5D6D7D8D9DADBDCDDDEDF", tagUid: "DDDD0000DDDD0000" };
/** A fictional RFID spool on the external holder (vt_tray carries the same tray fields). */
export const RFID_E = { uuid: "E0E1E2E3E4E5E6E7E8E9EAEBECEDEEEF", tagUid: "EEEE0000EEEE0000" };

export const RFID_C_TRAY = (id: number, remain: number) =>
  rfidTray(id, RFID_C, { idx: "GFA00", idName: "A00-Y0", color: "F4EE2AFF", remain, sub: "PLA Basic" });
export const RFID_D_TRAY = (id: number, remain: number) =>
  rfidTray(id, RFID_D, { idx: "GFA00", idName: "A00-W1", color: "FFFFFFFF", remain, sub: "PLA Basic" });

/** All four AMS slots hold read RFID spools (A1..A4 = RFID_A, RFID_B, RFID_C, RFID_D) at these remain %. */
export const fourRfidTrays = (remains: readonly [number, number, number, number]) =>
  delta({
    ams: {
      ams: [{ id: "0", tray: [RFID_A_TRAY(0, remains[0]), RFID_B_TRAY(1, remains[1]), RFID_C_TRAY(2, remains[2]), RFID_D_TRAY(3, remains[3])] }],
      tray_exist_bits: "f",
      tray_is_bbl_bits: "f",
      tray_reading_bits: "0",
      tray_read_done_bits: "f",
    },
  });

/** The external holder reports an RFID spool (RFID_E) at this remain %. */
export const externalRfid = (remain: number) =>
  delta({ vt_tray: rfidTray(254, RFID_E, { idx: "GFA00", idName: "A00-W1", color: "FFFFFFFF", remain, sub: "PLA Basic" }) });
