import { describe, expect, it } from "vitest";
import { classifyScan, MAX_SCAN_LENGTH, spoolCodeFromPath, spoolLabelUrl } from "../payload";

const opts = { appOrigin: "https://spoolroom.my.test" };

describe("classifyScan: spool labels", () => {
  it("accepts the app's own label URLs in every spelling", () => {
    const cases = [
      "https://spoolroom.my.test/s/S-0042",
      "http://spoolroom.my.test/s/S-0042",
      "https://spoolroom.my.test/s/S-0042/",
      "https://spoolroom.my.test/s/S-0042?from=label",
      "https://spoolroom.my.test/s/S-0042#x",
      "https://spoolroom.my.test/s/s-0042",
      "https://spoolroom.my.test/s/s42",
      "https://SpoolRoom.my.test/S/S-0042",
      // QR alphanumeric mode upper-cases the whole URL.
      "HTTPS://SPOOLROOM.MY.TEST/S/S-0042",
      "https://spoolroom.my.test:443/s/S-0042",
      "spoolroom.my.test/s/S-0042",
      "  https://spoolroom.my.test/s/S-0042\r\n",
    ];
    for (const raw of cases) expect(classifyScan(raw, "qr_code", opts), raw).toEqual({ type: "spool_label", code: "S-0042" });
  });

  it("accepts a bare spool code", () => {
    expect(classifyScan("S-0042", undefined, opts)).toEqual({ type: "spool_label", code: "S-0042" });
    expect(classifyScan("s42", "qr_code", opts)).toEqual({ type: "spool_label", code: "S-0042" });
    expect(classifyScan("S-10000", undefined, opts)).toEqual({ type: "spool_label", code: "S-10000" });
    // A linear barcode only counts when spelled like a label; "S12345" is a vendor SKU.
    expect(classifyScan("S-0042", "code_128", opts)).toEqual({ type: "spool_label", code: "S-0042" });
    expect(classifyScan("S12345", "code_128", opts)).toMatchObject({ type: "retail", kind: "other", code: "S12345" });
  });

  it("takes only the strict spelling from keyboard-wedge input (strictSpoolCodes)", () => {
    const wedge = { ...opts, strictSpoolCodes: true };
    expect(classifyScan("S12345", undefined, wedge)).toMatchObject({ type: "retail", kind: "other", code: "S12345" });
    expect(classifyScan("s42", undefined, wedge)).toMatchObject({ type: "retail", code: "s42" });
    expect(classifyScan("S-0042", undefined, wedge)).toEqual({ type: "spool_label", code: "S-0042" });
    expect(classifyScan("https://spoolroom.my.test/s/s42", undefined, wedge)).toEqual({ type: "spool_label", code: "S-0042" });
    // Typed input stays lenient.
    expect(classifyScan("S12345", undefined, opts)).toEqual({ type: "spool_label", code: "S-12345" });
  });

  it("treats foreign hosts and other paths as plain URLs", () => {
    expect(classifyScan("https://evil.example/s/S-0042", "qr_code", opts)).toEqual({
      type: "url",
      url: "https://evil.example/s/S-0042",
    });
    expect(classifyScan("https://spoolroom.my.test.evil.example/s/S-0042", "qr_code", opts).type).toBe("url");
    expect(classifyScan("https://spoolroom.my.test:8443/s/S-0042", "qr_code", opts).type).toBe("url");
    expect(classifyScan("https://spoolroom.my.test/inventory", "qr_code", opts).type).toBe("url");
    expect(classifyScan("https://spoolroom.my.test/s/S-0042/extra", "qr_code", opts).type).toBe("url");
    expect(classifyScan("https://spoolroom.my.test/s/not-a-code", "qr_code", opts).type).toBe("url");
    expect(classifyScan("https://polymaker.com/product/123", "qr_code", opts).type).toBe("url");
    expect(classifyScan("evil.example/s/S-0042", undefined, opts).type).not.toBe("spool_label");
  });

  it("honors an explicit app port (local dev)", () => {
    const dev = { appOrigin: "http://localhost:3000" };
    expect(classifyScan("http://localhost:3000/s/S-0007", "qr_code", dev)).toEqual({ type: "spool_label", code: "S-0007" });
    expect(classifyScan("http://localhost/s/S-0007", "qr_code", dev).type).toBe("url");
    expect(classifyScan("http://localhost:3001/s/S-0007", "qr_code", dev).type).toBe("url");
  });

  it("builds and parses label URLs", () => {
    expect(spoolLabelUrl("https://spoolroom.my.test/", "s42")).toBe("https://spoolroom.my.test/s/S-0042");
    expect(spoolCodeFromPath("/s/S-0042")).toBe("S-0042");
    expect(spoolCodeFromPath("/s/S%2D0042")).toBe("S-0042");
    expect(spoolCodeFromPath("/x/S-0042")).toBeNull();
    expect(() => spoolLabelUrl("https://spoolroom.my.test", "nope")).toThrow(RangeError);
  });
});

describe("classifyScan: retail codes, text and limits", () => {
  it("returns normalized retail codes", () => {
    expect(classifyScan("036000291452", "upc_a", opts)).toMatchObject({ type: "retail", kind: "gtin", code: "0036000291452" });
    expect(classifyScan("4006381333932", "ean_13", opts)).toMatchObject({ type: "retail", kind: "other", invalidCheckDigit: true });
    expect(classifyScan("PM-PLA-TEAL", "code_128", opts)).toMatchObject({ type: "retail", kind: "other", symbology: "code128" });
    expect(classifyScan("ABC123", "qr_code", opts)).toMatchObject({ type: "retail", kind: "other", symbology: "qr" });
    expect(classifyScan("ABC123", undefined, opts)).toMatchObject({ type: "retail", kind: "other", symbology: "other" });
  });

  it("returns text for prose and non-web URIs", () => {
    expect(classifyScan("Thanks for your order!", "qr_code", opts)).toEqual({ type: "text", text: "Thanks for your order!" });
    expect(classifyScan("WIFI:S:shop;T:WPA;P:secret;;", "qr_code", opts).type).toBe("text");
    expect(classifyScan("mailto:someone@example.com", "qr_code", opts).type).toBe("text");
    expect(classifyScan("BEGIN:VCARD\nEND:VCARD", "qr_code", opts).type).toBe("text");
    expect(classifyScan("x".repeat(200), "qr_code", opts).type).toBe("text");
  });

  it("rejects blank and absurdly long input", () => {
    expect(classifyScan("  \r\n", undefined, opts)).toEqual({ type: "invalid", reason: "empty" });
    expect(classifyScan("1".repeat(MAX_SCAN_LENGTH + 1), undefined, opts)).toEqual({ type: "invalid", reason: "too_long" });
    expect(classifyScan("A".repeat(MAX_SCAN_LENGTH), "code_128", opts).type).toBe("retail");
  });

  it("survives a malformed app origin", () => {
    expect(classifyScan("https://spoolroom.my.test/s/S-0042", "qr_code", { appOrigin: "" }).type).toBe("url");
    expect(classifyScan("S-0042", undefined, { appOrigin: "not a url" })).toEqual({ type: "spool_label", code: "S-0042" });
  });
});

describe("classifyScan: schemeless web addresses", () => {
  it("a QR code, Data Matrix or typed web address without a scheme is a URL, never learnable", () => {
    for (const raw of [
      "www.vendor.com/product",
      "esun3d.com/x",
      "www.polymaker.com",
      "WWW.POLYMAKER.COM/PRODUCTS/PANCHROMA",
      "shop.example.co.uk:8080/p?id=1",
      "sunlu.com/?ref=box",
      "elegoo.com#pla",
      "spoolroom.my.test/inventory",
      "evil.example/s/S-0042",
    ]) {
      for (const fmt of ["qr_code", "data_matrix", undefined, "unknown"]) {
        expect(classifyScan(raw, fmt, opts), `${raw} ${fmt}`).toEqual({ type: "url", url: raw });
      }
    }
  });

  it("our own schemeless label URL still opens the spool", () => {
    expect(classifyScan("spoolroom.my.test/s/S-0042", "qr_code", opts)).toEqual({ type: "spool_label", code: "S-0042" });
    expect(classifyScan("spoolroom.my.test/s/S-0042", undefined, opts)).toEqual({ type: "spool_label", code: "S-0042" });
  });

  it("vendor tokens and linear barcodes stay learnable codes", () => {
    // Linear symbologies always carry a product code, whatever it looks like.
    expect(classifyScan("LOT/s/ABC", "code_128", opts)).toMatchObject({ type: "retail", kind: "other", code: "LOT/s/ABC" });
    expect(classifyScan("esun3d.com/x", "code_128", opts)).toMatchObject({ type: "retail", code: "esun3d.com/x" });
    expect(classifyScan("www.vendor.com/product", "code_39", opts)).toMatchObject({ type: "retail" });
    // Numeric / alphanumeric tokens from QR or typed input.
    for (const raw of ["PM70123", "ABC123", "A1.PLA", "PLA-1.75/BLK", "1.75mm/PLA", "LOT/s/ABC", "BATCH-2024.11", "localhost:3000/x"]) {
      expect(classifyScan(raw, "qr_code", opts).type, raw).toBe("retail");
      expect(classifyScan(raw, undefined, opts).type, raw).toBe("retail");
    }
    // A GTIN typed with dots isn't a host.
    expect(classifyScan("6975337.12345", undefined, opts).type).toBe("retail");
  });
});

describe("classifyScan: fullwidth ASCII", () => {
  it("folds fullwidth digits, letters and hyphen (IME input) before classifying", () => {
    // 4006381333931 is a valid EAN-13.
    expect(classifyScan("４００６３８１３３３９３１", undefined, opts)).toMatchObject({
      type: "retail",
      kind: "gtin",
      code: "4006381333931",
    });
    expect(classifyScan("Ｓ－００４２", undefined, opts)).toEqual({ type: "spool_label", code: "S-0042" });
    expect(classifyScan("S-００４２", "qr_code", opts)).toEqual({ type: "spool_label", code: "S-0042" });
    expect(classifyScan("ＰＭ－ＰＬＡ－ｔｅａｌ", "qr_code", opts)).toMatchObject({ type: "retail", kind: "other", code: "PM-PLA-teal" });
  });

  it("leaves other scripts and fullwidth punctuation as typed", () => {
    // Arabic-Indic digits are not GTIN digits.
    expect(classifyScan("٤٠٠٦٣٨١٣٣٣٩٣١", undefined, opts)).not.toMatchObject({ kind: "gtin" });
    // Fullwidth slash / colon / dot are not folded, so this is never a web address or a label.
    expect(classifyScan("ｈｔｔｐｓ：／／spoolroom.my.test／s／S-0042", "qr_code", opts).type).not.toBe("spool_label");
    expect(classifyScan("ｅｓｕｎ３ｄ．ｃｏｍ／ｘ", "qr_code", opts).type).not.toBe("url");
  });
});
