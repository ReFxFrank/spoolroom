import { describe, expect, it } from "vitest";
import { BARCODE_SYMBOLOGIES } from "@/db/schema/inventory";
import { toBarcodeSymbology } from "@/lib/scan/gtin";
import {
  canonicalZxingFormat,
  DEFAULT_SCAN_FORMATS,
  formatToSymbology,
  includesLinearFormat,
  includesMatrixFormat,
  toNativeFormats,
  toScanHit,
  UNKNOWN_FORMAT,
  untypedHit,
} from "./formats";

describe("formatToSymbology", () => {
  it.each([
    ["EAN13", "ean13"],
    ["UPCA", "upca"],
    ["UPCE", "upca"],
    ["QRCode", "qr"],
    ["MicroQRCode", "qr"],
    ["RMQRCode", "qr"],
    ["Code128", "code128"],
    ["DataMatrix", "datamatrix"],
    ["EAN8", "other"],
    ["ITF", "other"],
    ["PDF417", "other"],
  ])("%s -> %s", (format, symbology) => {
    expect(formatToSymbology(format)).toBe(symbology);
  });

  it("accepts v2 HRI labels and native BarcodeDetector names", () => {
    expect(formatToSymbology("EAN-13")).toBe("ean13");
    expect(formatToSymbology("UPC-A")).toBe("upca");
    expect(formatToSymbology("ean_13")).toBe("ean13");
    expect(formatToSymbology("qr_code")).toBe("qr");
    expect(formatToSymbology("data_matrix")).toBe("datamatrix");
    expect(formatToSymbology("code_128")).toBe("code128");
  });

  it("maps unknown or missing formats to other", () => {
    expect(formatToSymbology(undefined)).toBe("other");
    expect(formatToSymbology("")).toBe("other");
    expect(formatToSymbology(UNKNOWN_FORMAT)).toBe("other");
  });

  it("only ever returns values of the schema enum", () => {
    for (const f of ["EAN13", "UPCA", "QRCode", "Code128", "DataMatrix", "Aztec", "x"]) {
      expect(BARCODE_SYMBOLOGIES).toContain(formatToSymbology(f));
    }
  });

  it("agrees with the server-side mapping in src/lib/scan/gtin.ts", () => {
    for (const f of ["EAN13", "UPCA", "UPCE", "EAN8", "QRCode", "Code128", "DataMatrix", "ITF", "ean_13", "qr_code", "Unknown"]) {
      expect(formatToSymbology(f)).toBe(toBarcodeSymbology(f));
    }
  });
});

describe("canonicalZxingFormat", () => {
  it("normalizes spellings to zxing v3 names", () => {
    expect(canonicalZxingFormat("EAN-13")).toBe("EAN13");
    expect(canonicalZxingFormat("ean_13")).toBe("EAN13");
    expect(canonicalZxingFormat("QR Code")).toBe("QRCode");
    expect(canonicalZxingFormat("Data Matrix")).toBe("DataMatrix");
    expect(canonicalZxingFormat("unknown")).toBeNull();
    expect(canonicalZxingFormat("Telepen")).toBe("Telepen");
  });
});

describe("format groups", () => {
  it("expands EANUPC to the native retail formats", () => {
    expect(toNativeFormats(DEFAULT_SCAN_FORMATS).sort()).toEqual(
      ["code_128", "data_matrix", "ean_13", "ean_8", "qr_code", "upc_a", "upc_e"].sort(),
    );
  });

  it("tells 1D and 2D lists apart", () => {
    expect(includesLinearFormat(DEFAULT_SCAN_FORMATS)).toBe(true);
    expect(includesMatrixFormat(DEFAULT_SCAN_FORMATS)).toBe(true);
    expect(includesLinearFormat(["QRCode"])).toBe(false);
    expect(includesMatrixFormat(["EANUPC", "Code128"])).toBe(false);
  });
});

describe("hits", () => {
  it("builds camera hits with canonical format and symbology", () => {
    expect(toScanHit("4006381333931", "EAN-13")).toEqual({ text: "4006381333931", format: "EAN13", symbology: "ean13" });
    expect(toScanHit("https://spoolroom.my.test/s/S-0042", "qr_code")).toEqual({
      text: "https://spoolroom.my.test/s/S-0042",
      format: "QRCode",
      symbology: "qr",
    });
  });

  it("marks typed and wedge codes as unknown format", () => {
    expect(untypedHit("S-0042")).toEqual({ text: "S-0042", format: UNKNOWN_FORMAT, symbology: "other" });
  });
});
