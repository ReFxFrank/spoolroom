import { describe, expect, it } from "vitest";
import {
  amsColorRgb,
  bitIsSet,
  decodeAmsStatus,
  decodeFlatSlot,
  decodeTrayNow,
  decodeUnitTray,
  EXTERNAL_UNIT_INDEX,
  flatSlotIndex,
  normalizeAmsColor,
  normalizeTagId,
  parseHexBits,
  remainEstimateVersionFromInfo,
  slotBitIndex,
  splitTrayIdName,
  trayCountFor,
  trayStatePresent,
  trayStateSteady,
  unitExtruderFromInfo,
  unitFromModuleName,
  unitKindFromInfo,
} from "../ams-model";

describe("unit kinds", () => {
  it("reads the type from info bits 0-3", () => {
    expect(unitKindFromInfo(0x1001)).toBe("ams");
    expect(unitKindFromInfo(0x1003)).toBe("ams2_pro"); // P2S AMS 2 Pro
    expect(unitKindFromInfo(0x2004)).toBe("ams_ht");
    expect(unitKindFromInfo(0x2)).toBe("ams_lite");
    expect(unitKindFromInfo(0x5)).toBe("ams_lite");
    expect(unitKindFromInfo(0x0)).toBeNull();
    expect(unitKindFromInfo(0x6)).toBeNull();
    expect(unitKindFromInfo(null)).toBeNull();
  });
  it("reads the extruder and the remain estimate generation", () => {
    expect(unitExtruderFromInfo(0x2103)).toBe(1);
    expect(unitExtruderFromInfo(0x1003)).toBe(0);
    expect(remainEstimateVersionFromInfo(0x1003)).toBe("legacy");
    expect(remainEstimateVersionFromInfo(0x40001003)).toBe("accurate");
  });
  it("maps get_version module names", () => {
    expect(unitFromModuleName("ams/0")).toEqual({ unit: 0, kind: "ams" });
    expect(unitFromModuleName("n3f/1")).toEqual({ unit: 1, kind: "ams2_pro" });
    expect(unitFromModuleName("n3s/128")).toEqual({ unit: 128, kind: "ams_ht" });
    expect(unitFromModuleName("ams_f1/0")).toEqual({ unit: 0, kind: "ams_lite" });
    expect(unitFromModuleName("ota")).toBeNull();
    expect(unitFromModuleName("ahb")).toBeNull();
  });
  it("counts trays", () => {
    expect(trayCountFor("ams", 0)).toBe(4);
    expect(trayCountFor("ams2_pro", 1)).toBe(4);
    expect(trayCountFor("ams_ht", 128)).toBe(1);
    expect(trayCountFor("ams", 129)).toBe(1);
  });
});

describe("bitfields", () => {
  it("puts AMS slots at unit*4+tray and AMS HT at 16+(id-128)", () => {
    expect(slotBitIndex({ unit: 0, tray: 0 })).toBe(0);
    expect(slotBitIndex({ unit: 2, tray: 3 })).toBe(11);
    expect(slotBitIndex({ unit: 128, tray: 0 })).toBe(16);
    expect(slotBitIndex({ unit: 130, tray: 0 })).toBe(18);
    expect(slotBitIndex({ unit: 128, tray: 1 })).toBeNull();
    expect(slotBitIndex({ unit: EXTERNAL_UNIT_INDEX, tray: 0 })).toBeNull();
    expect(slotBitIndex({ unit: 32, tray: 0 })).toBeNull(); // rack AMS: layout not modelled
  });
  it("parses hex strings and tests bits", () => {
    const bits = parseHexBits("10eff");
    expect(bitIsSet(bits, 8)).toBe(false);
    expect(bitIsSet(bits, 9)).toBe(true);
    expect(bitIsSet(bits, 16)).toBe(true);
    expect(bitIsSet(bits, 17)).toBe(false);
    expect(parseHexBits("zz")).toBeNull();
    expect(parseHexBits(15)).toBe(BigInt(15));
    expect(bitIsSet(null, 1)).toBeNull();
  });
});

describe("tray state bits", () => {
  it("treats legacy 3 as loaded and newer values by their flags", () => {
    expect(trayStateSteady(3)).toBe(true);
    expect(trayStateSteady(1)).toBe(false);
    expect(trayStateSteady(11)).toBe(true); // spool + metadata + steady
    expect(trayStateSteady(0x01 | 0x04 | 0x08)).toBe(false); // moving
    expect(trayStatePresent(0)).toBe(false);
    expect(trayStatePresent(11)).toBe(true);
  });
  it("decodes ams_status", () => {
    expect(decodeAmsStatus(768)).toMatchObject({ main: 3, sub: 0, busy: true, rfidIdentifying: false });
    expect(decodeAmsStatus(0x0201)).toMatchObject({ main: 2, sub: 1, rfidIdentifying: true });
    expect(decodeAmsStatus(0)).toMatchObject({ busy: false });
  });
});

describe("active tray and mappings", () => {
  it("decodes legacy tray_now", () => {
    expect(decodeTrayNow(255)).toBeNull();
    expect(decodeTrayNow(254)).toEqual({ unit: EXTERNAL_UNIT_INDEX, tray: 0 });
    expect(decodeTrayNow(0)).toEqual({ unit: 0, tray: 0 });
    expect(decodeTrayNow(7)).toEqual({ unit: 1, tray: 3 });
    expect(decodeTrayNow(128)).toEqual({ unit: 128, tray: 0 });
    expect(decodeTrayNow(135)).toEqual({ unit: 135, tray: 0 });
    expect(decodeTrayNow(200)).toBeNull();
  });
  it("decodes extruder snow (unit << 8 | tray)", () => {
    expect(decodeUnitTray(3)).toEqual({ unit: 0, tray: 3 });
    expect(decodeUnitTray(259)).toEqual({ unit: 1, tray: 3 });
    expect(decodeUnitTray(0xffff)).toBeNull();
    expect(decodeUnitTray(0xff)).toBeNull();
    expect(decodeUnitTray(0xff00)).toEqual({ unit: EXTERNAL_UNIT_INDEX, tray: 0 });
    expect(decodeUnitTray(0xfeff)).toEqual({ unit: EXTERNAL_UNIT_INDEX, tray: 1 });
    expect(decodeUnitTray(0x8000)).toEqual({ unit: 128, tray: 0 });
  });
  it("decodes flat slots (ams_mapping, cloud amsDetailMapping)", () => {
    expect(decodeFlatSlot(5)).toEqual({ unit: 1, tray: 1 });
    expect(decodeFlatSlot(16)).toEqual({ unit: 128, tray: 0 });
    expect(decodeFlatSlot(23)).toEqual({ unit: 135, tray: 0 });
    expect(decodeFlatSlot(516)).toEqual({ unit: 129, tray: 0 }); // touchscreen HT quirk
    expect(decodeFlatSlot(254)).toEqual({ unit: EXTERNAL_UNIT_INDEX, tray: 0 });
    expect(decodeFlatSlot(-1)).toBeNull();
    expect(flatSlotIndex({ unit: 1, tray: 1 })).toBe(5);
    expect(flatSlotIndex({ unit: 129, tray: 0 })).toBe(17);
    expect(flatSlotIndex({ unit: EXTERNAL_UNIT_INDEX, tray: 0 })).toBe(254);
  });
});

describe("identity values", () => {
  it("turns all-zero tag ids into null and uppercases the rest", () => {
    expect(normalizeTagId("0000000000000000")).toBeNull();
    expect(normalizeTagId("00000000000000000000000000000000")).toBeNull();
    expect(normalizeTagId("")).toBeNull();
    expect(normalizeTagId("8a41a5a600000100")).toBe("8A41A5A600000100");
    expect(normalizeTagId("not-hex")).toBeNull();
  });
  it("keeps the AMS alpha exactly", () => {
    expect(normalizeAmsColor("ffffffff")).toBe("#FFFFFFFF");
    expect(normalizeAmsColor("D357FE")).toBe("#D357FEFF");
    expect(normalizeAmsColor("#7EB4E180")).toBe("#7EB4E180");
    expect(normalizeAmsColor("nope")).toBeNull();
    expect(amsColorRgb("#7EB4E180")).toBe("#7EB4E1");
  });
  it("splits tray_id_name and drops zero padding", () => {
    expect(splitTrayIdName("A00-W1")).toEqual({ filamentSuffix: "A00", colorCode: "W1" });
    expect(splitTrayIdName("A00-W01")).toEqual({ filamentSuffix: "A00", colorCode: "W1" });
    expect(splitTrayIdName("A50-K0")).toEqual({ filamentSuffix: "A50", colorCode: "K0" });
    expect(splitTrayIdName("")).toBeNull();
    expect(splitTrayIdName("garbage")).toBeNull();
  });
});
