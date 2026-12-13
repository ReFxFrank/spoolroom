import { describe, expect, it } from "vitest";
import {
  displayBarcode,
  equivalentCodes,
  expandUpcE,
  foldFullwidthAscii,
  gtinCheckDigit,
  isValidGtin,
  normalizeRetailCode,
  normalizeScanFormat,
  toBarcodeSymbology,
} from "../gtin";

describe("gtinCheckDigit / isValidGtin", () => {
  it("matches GS1's worked example", () => {
    // GS1 "How to calculate a check digit manually": 629104150021 -> check digit 3.
    expect(gtinCheckDigit("629104150021")).toBe(3);
    expect(isValidGtin("6291041500213")).toBe(true);
  });

  it("matches well-known codes of every length", () => {
    // EAN-13 4006381333931 (Stabilo, the Wikipedia EAN-13 example).
    expect(isValidGtin("4006381333931")).toBe(true);
    // UPC-A 036000291452 (the Wikipedia UPC-A example).
    expect(gtinCheckDigit("03600029145")).toBe(2);
    expect(isValidGtin("036000291452")).toBe(true);
    // EAN-8 96385074 (the Wikipedia EAN-8 example).
    expect(gtinCheckDigit("9638507")).toBe(4);
    expect(isValidGtin("96385074")).toBe(true);
    // GTIN-14 indicator 1 over UPC 012345678905: 1001234567890 -> 2.
    expect(gtinCheckDigit("1001234567890")).toBe(2);
    expect(isValidGtin("10012345678902")).toBe(true);
    // Check digit 0 (sum already a multiple of 10).
    expect(gtinCheckDigit("000000000000")).toBe(0);
  });

  it("rejects wrong check digits, wrong lengths and non-digits", () => {
    expect(isValidGtin("4006381333932")).toBe(false);
    expect(isValidGtin("036000291451")).toBe(false);
    expect(isValidGtin("96385075")).toBe(false);
    expect(isValidGtin("40063813339")).toBe(false); // 11 digits
    expect(isValidGtin("4006381333931X")).toBe(false);
    expect(isValidGtin("")).toBe(false);
    expect(() => gtinCheckDigit("12a")).toThrow(RangeError);
  });
});

describe("expandUpcE", () => {
  it("expands each zero-suppression case", () => {
    // Last digit 0-2: ns d1 d2 d6 0 0 0 0 d3 d4 d5. 04252614 -> 042100005264 (common textbook example).
    expect(expandUpcE("04252614")).toBe("042100005264");
    expect(expandUpcE("01234505")).toBe("012000003455");
    // Last digit 3: ns d1 d2 d3 0 0 0 0 0 d4 d5.
    expect(expandUpcE("01234531")).toBe("012300000451");
    // Last digit 4: ns d1 d2 d3 d4 0 0 0 0 0 d5.
    expect(expandUpcE("01234446")).toBe("012340000046");
    // Last digit 5-9: ns d1 d2 d3 d4 d5 0 0 0 0 d6.
    expect(expandUpcE("01234565")).toBe("012345000065");
  });

  it("accepts 7 and 6 digit forms and number system 1, and checks the check digit", () => {
    expect(expandUpcE("0425261")).toBe("042100005264");
    expect(expandUpcE("425261")).toBe("042100005264");
    const ns1 = expandUpcE("1425261")!;
    expect(ns1.startsWith("1421000052")).toBe(true);
    expect(isValidGtin(ns1)).toBe(true);
    expect(expandUpcE("04252615")).toBeNull(); // wrong check digit
    expect(expandUpcE("24252614")).toBeNull(); // number system 2 isn't UPC-E
    expect(expandUpcE("12345")).toBeNull();
  });
});

describe("format names", () => {
  it("maps BarcodeDetector, ZXing and zxing-cpp spellings", () => {
    expect(normalizeScanFormat("ean_13")).toBe("ean13");
    expect(normalizeScanFormat("EAN_13")).toBe("ean13");
    expect(normalizeScanFormat("EAN-13")).toBe("ean13");
    expect(normalizeScanFormat("upc_a")).toBe("upca");
    expect(normalizeScanFormat("UPC-E")).toBe("upce");
    expect(normalizeScanFormat("ean_8")).toBe("ean8");
    expect(normalizeScanFormat("qr_code")).toBe("qr");
    expect(normalizeScanFormat("QRCode")).toBe("qr");
    expect(normalizeScanFormat("code_128")).toBe("code128");
    expect(normalizeScanFormat("Code128")).toBe("code128");
    expect(normalizeScanFormat("data_matrix")).toBe("datamatrix");
    expect(normalizeScanFormat("itf")).toBe("itf");
    expect(normalizeScanFormat("code_39")).toBe("code39");
    expect(normalizeScanFormat("pdf417")).toBe("other");
    expect(normalizeScanFormat("unknown")).toBeNull();
    expect(normalizeScanFormat("")).toBeNull();
    expect(normalizeScanFormat(undefined)).toBeNull();
  });

  it("maps to the barcodes.symbology enum", () => {
    expect(toBarcodeSymbology("ean_13")).toBe("ean13");
    expect(toBarcodeSymbology("upc_a")).toBe("upca");
    expect(toBarcodeSymbology("upc_e")).toBe("upca");
    expect(toBarcodeSymbology("qr_code")).toBe("qr");
    expect(toBarcodeSymbology("code_128")).toBe("code128");
    expect(toBarcodeSymbology("data_matrix")).toBe("datamatrix");
    expect(toBarcodeSymbology("ean_8")).toBe("other");
    expect(toBarcodeSymbology("itf")).toBe("other");
    expect(toBarcodeSymbology("code_39")).toBe("other");
    expect(toBarcodeSymbology(null)).toBe("other");
  });
});

describe("normalizeRetailCode", () => {
  it("stores UPC-A and EAN-13-with-leading-0 as the same 13-digit code, both directions", () => {
    const asUpc = normalizeRetailCode("036000291452", "upc_a");
    const asEan = normalizeRetailCode("0036000291452", "ean_13");
    for (const n of [asUpc, asEan]) {
      expect(n).toMatchObject({
        kind: "gtin",
        gtin13: "0036000291452",
        gtin14: "00036000291452",
        display: "036000291452",
        symbology: "upca",
        code: "0036000291452",
        storedSymbology: "upca",
      });
    }
    // Decoders sometimes report the other format for the same bars.
    expect(normalizeRetailCode("036000291452", "ean_13")).toEqual(asUpc);
    expect(normalizeRetailCode("0036000291452", "upc_a")).toEqual(asUpc);
    expect(normalizeRetailCode("036000291452")).toEqual(asUpc);
  });

  it("keeps a real EAN-13 as itself", () => {
    expect(normalizeRetailCode("4006381333931", "ean_13")).toMatchObject({
      kind: "gtin",
      gtin13: "4006381333931",
      display: "4006381333931",
      symbology: "ean13",
      code: "4006381333931",
      storedSymbology: "ean13",
    });
  });

  it("strips spaces, dashes and a trailing newline", () => {
    expect(normalizeRetailCode(" 0 36000-29145 2\r\n")).toMatchObject({ kind: "gtin", code: "0036000291452" });
    expect(normalizeRetailCode("4 006381 333931", "EAN_13")).toMatchObject({ code: "4006381333931" });
  });

  it("expands UPC-E to the UPC-A's 13-digit form", () => {
    expect(normalizeRetailCode("04252614", "upc_e")).toMatchObject({
      kind: "gtin",
      code: "0042100005264",
      display: "042100005264",
      symbology: "upca",
    });
    // The same product printed as UPC-A matches.
    expect(normalizeRetailCode("042100005264", "upc_a").code).toBe("0042100005264");
    // A UPC-E reported under a UPC-A label with its 8-digit payload.
    expect(normalizeRetailCode("04252614", "upc_a").code).toBe("0042100005264");
  });

  it("keeps EAN-8 at 8 digits", () => {
    expect(normalizeRetailCode("96385074", "ean_8")).toMatchObject({
      kind: "gtin",
      gtin13: null,
      gtin14: "00000096385074",
      display: "96385074",
      symbology: "ean8",
      code: "96385074",
      storedSymbology: "other",
    });
    expect(normalizeRetailCode("96385074").code).toBe("96385074");
  });

  it("collapses GTIN-14 with indicator 0 and keeps other indicators", () => {
    expect(normalizeRetailCode("00036000291452", "itf")).toMatchObject({ kind: "gtin", code: "0036000291452", symbology: "upca" });
    expect(normalizeRetailCode("00036000291452").code).toBe("0036000291452");
    expect(normalizeRetailCode("10012345678902", "itf")).toMatchObject({
      kind: "gtin",
      gtin13: null,
      gtin14: "10012345678902",
      symbology: "gtin14",
      code: "10012345678902",
      storedSymbology: "other",
    });
  });

  it("reads GS1 element strings with AI (01) in Code 128 / Data Matrix", () => {
    expect(normalizeRetailCode("(01)00036000291452(10)ABC", "code_128").code).toBe("0036000291452");
    expect(normalizeRetailCode("010003600029145210ABC", "data_matrix").code).toBe("0036000291452");
    expect(normalizeRetailCode("]d2010003600029145210ABC", "data_matrix").code).toBe("0036000291452");
  });

  it("flags a bad check digit from GTIN formats and typed input, but stays learnable", () => {
    expect(normalizeRetailCode("4006381333932", "ean_13")).toEqual({
      kind: "other",
      code: "4006381333932",
      symbology: "other",
      storedSymbology: "other",
      invalidCheckDigit: true,
    });
    expect(normalizeRetailCode("036000291451")).toMatchObject({ kind: "other", invalidCheckDigit: true });
    expect(normalizeRetailCode("96385075", "ean_8")).toMatchObject({ kind: "other", invalidCheckDigit: true });
    expect(normalizeRetailCode("10012345678903", "itf")).toMatchObject({ kind: "other", invalidCheckDigit: true });
  });

  it("leaves free-form codes raw and unflagged", () => {
    // A Code 128 of digits that isn't a valid GTIN is just a Code 128.
    expect(normalizeRetailCode("036000291451", "code_128")).toEqual({
      kind: "other",
      code: "036000291451",
      symbology: "code128",
      storedSymbology: "code128",
    });
    // A Code 128 carrying exactly a valid UPC is that UPC (third-party boxes do this).
    expect(normalizeRetailCode("036000291452", "code_128")).toMatchObject({ kind: "gtin", code: "0036000291452" });
    expect(normalizeRetailCode("PM-PLA-TEAL-1KG", "code_128")).toMatchObject({ kind: "other", code: "PM-PLA-TEAL-1KG", symbology: "code128" });
    expect(normalizeRetailCode("ABC123", "qr_code")).toMatchObject({ kind: "other", code: "ABC123", symbology: "qr" });
    expect(normalizeRetailCode("SKU 77", "code_39")).toMatchObject({ kind: "other", code: "SKU 77", symbology: "other" });
    expect(normalizeRetailCode("12345")).toMatchObject({ kind: "other", code: "12345", symbology: "other" });
    expect(normalizeRetailCode("ABCDEFGH", "ean_13")).toMatchObject({ kind: "other", code: "ABCDEFGH" });
  });

  it("refuses blank input", () => {
    expect(() => normalizeRetailCode("   ")).toThrow(RangeError);
  });
});

describe("equivalentCodes / displayBarcode", () => {
  it("lists every spelling an older row might use", () => {
    expect(equivalentCodes(normalizeRetailCode("036000291452"))).toEqual([
      "0036000291452",
      "036000291452",
      "00036000291452",
    ]);
    expect(equivalentCodes(normalizeRetailCode("4006381333931"))).toEqual(["4006381333931", "04006381333931"]);
    expect(equivalentCodes(normalizeRetailCode("96385074"))).toEqual(["96385074", "0000096385074", "00000096385074"]);
    expect(equivalentCodes(normalizeRetailCode("ABC123", "qr_code"))).toEqual(["ABC123"]);
  });

  it("shows a stored UPC-A as 12 digits", () => {
    expect(displayBarcode("0036000291452")).toBe("036000291452");
    expect(displayBarcode("4006381333931")).toBe("4006381333931");
    expect(displayBarcode("PM-PLA")).toBe("PM-PLA");
  });
});

describe("foldFullwidthAscii", () => {
  it("folds only fullwidth digits, letters and the hyphen", () => {
    expect(foldFullwidthAscii("０１２３４５６７８９")).toBe("0123456789");
    expect(foldFullwidthAscii("ＡＺａｚ－")).toBe("AZaz-");
    expect(foldFullwidthAscii("٠١٢／：．　")).toBe("٠١٢／：．　");
    expect(foldFullwidthAscii("abc-123")).toBe("abc-123");
  });

  it("lets normalizeRetailCode read a fullwidth GTIN in any format", () => {
    for (const fmt of [null, "ean_13", "upc_a", "code_128", "qr_code"]) {
      expect(normalizeRetailCode("０３６０００２９１４５２", fmt), String(fmt)).toMatchObject({ kind: "gtin", code: "0036000291452" });
    }
  });
});
