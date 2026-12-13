// Adversarial and property-style tests for the pure scan code: GTIN math over thousands of random
// codes (seeded, so failures reproduce), UPC-E against an independent GS1 compression table, and
// hostile payloads for the label classifier (spoofed hosts, userinfo, encoded slashes, traversal,
// unicode digits, huge input).
import { describe, expect, it } from "vitest";
import { formatSpoolCode } from "@/db/ids";
import {
  displayBarcode,
  equivalentCodes,
  expandUpcE,
  gtinCheckDigit,
  isValidGtin,
  normalizeRetailCode,
  type GtinCode,
} from "../gtin";
import { classifyScan, MAX_SCAN_LENGTH, spoolLabelUrl } from "../payload";

/** mulberry32: tiny deterministic PRNG so a failing case can be replayed. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function digits(r: () => number, n: number): string {
  let s = "";
  for (let i = 0; i < n; i++) s += String(Math.floor(r() * 10));
  return s;
}

function withCheck(body: string): string {
  return body + gtinCheckDigit(body);
}

/** Reference check digit straight from the GS1 definition (weights from the left, by length parity). */
function referenceCheck(body: string): number {
  const full = body + "0";
  let sum = 0;
  for (let i = 0; i < body.length; i++) {
    // Position from the right in the full code (check digit is position 1): even positions weigh 3.
    const posFromRight = full.length - i;
    sum += Number(body[i]) * (posFromRight % 2 === 0 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10;
}

function asGtin(n: ReturnType<typeof normalizeRetailCode>): GtinCode {
  expect(n.kind).toBe("gtin");
  return n as GtinCode;
}

const N = 2000;

describe("property: GS1 check digits", () => {
  it("agrees with an independent implementation for every GTIN length", () => {
    const r = rng(1);
    for (let i = 0; i < N; i++) {
      for (const len of [7, 11, 12, 13]) {
        const body = digits(r, len);
        expect(gtinCheckDigit(body), body).toBe(referenceCheck(body));
        expect(isValidGtin(withCheck(body))).toBe(true);
      }
    }
  });

  it("catches every single-digit error (the mod-10 guarantee), and flags it as a misread", () => {
    const r = rng(2);
    for (let i = 0; i < N; i++) {
      const code = withCheck(digits(r, 12));
      const pos = Math.floor(r() * 13);
      const wrong = String((Number(code[pos]) + 1 + Math.floor(r() * 9)) % 10);
      const bad = code.slice(0, pos) + wrong + code.slice(pos + 1);
      expect(isValidGtin(bad), bad).toBe(false);
      const n = normalizeRetailCode(bad, "ean_13");
      expect(n).toMatchObject({ kind: "other", code: bad, invalidCheckDigit: true, storedSymbology: "other" });
    }
  });
});

describe("property: UPC-A <-> EAN-13", () => {
  it("a UPC-A and its 0-prefixed EAN-13 normalize to the same canonical code from every decoder", () => {
    const r = rng(3);
    for (let i = 0; i < N; i++) {
      const upca = withCheck(digits(r, 11));
      const ean = `0${upca}`;
      const gtin14 = `00${upca}`;
      const forms = [
        normalizeRetailCode(upca, "upc_a"),
        normalizeRetailCode(upca, "UPC_A"),
        normalizeRetailCode(upca, null),
        normalizeRetailCode(ean, "ean_13"),
        normalizeRetailCode(ean, "EAN-13"),
        normalizeRetailCode(ean, null),
        normalizeRetailCode(ean, "code_128"),
        normalizeRetailCode(gtin14, "itf"),
        normalizeRetailCode(`(01)${gtin14}`, "qr_code"),
        normalizeRetailCode(`${upca.slice(0, 1)} ${upca.slice(1, 6)} ${upca.slice(6, 11)} ${upca.slice(11)}`, null),
      ].map(asGtin);
      for (const f of forms) {
        expect(f.code, upca).toBe(ean);
        expect(f.storedSymbology).toBe("upca");
        expect(f.display).toBe(upca);
        expect(f.gtin14).toBe(gtin14);
      }
      expect(equivalentCodes(forms[0])).toEqual([ean, upca, gtin14]);
      expect(displayBarcode(ean)).toBe(upca);
    }
  });

  it("an EAN-13 that doesn't start with 0 stays itself, never collapses to 12 digits", () => {
    const r = rng(4);
    for (let i = 0; i < N; i++) {
      const ean = withCheck(String(1 + Math.floor(r() * 9)) + digits(r, 11));
      const n = asGtin(normalizeRetailCode(ean, "ean_13"));
      expect(n).toMatchObject({ code: ean, display: ean, storedSymbology: "ean13", gtin14: `0${ean}` });
      expect(displayBarcode(ean)).toBe(ean);
      expect(equivalentCodes(n)).toEqual([ean, `0${ean}`]);
    }
  });

  it("a GTIN-14 with a packaging indicator stays 14 digits and never matches the item", () => {
    const r = rng(5);
    for (let i = 0; i < 500; i++) {
      const ind = String(1 + Math.floor(r() * 9));
      const g14 = withCheck(ind + digits(r, 12));
      const n = asGtin(normalizeRetailCode(g14, "itf"));
      expect(n).toMatchObject({ code: g14, gtin13: null, symbology: "gtin14" });
      expect(equivalentCodes(n)).toEqual([g14]);
    }
  });
});

/**
 * Independent UPC-A -> UPC-E compression from the GS1 table (manufacturer M1..M5, product P1..P5).
 * Null when the UPC-A isn't zero-suppressible.
 */
function compressUpcA(upca: string): string | null {
  const ns = upca[0];
  if (ns !== "0" && ns !== "1") return null;
  const m = upca.slice(1, 6);
  const p = upca.slice(6, 11);
  let data: string | null = null;
  if (m.slice(3) === "00" && "012".includes(m[2]) && p.startsWith("00")) data = m.slice(0, 2) + p.slice(2) + m[2];
  else if (m.slice(3) === "00" && p.startsWith("000")) data = m.slice(0, 3) + p.slice(3) + "3";
  else if (m[4] === "0" && p.startsWith("0000")) data = m.slice(0, 4) + p[4] + "4";
  else if (p.startsWith("0000") && Number(p[4]) >= 5) data = m + p[4];
  return data ? ns + data + upca[11] : null;
}

describe("property: UPC-E expansion against the GS1 table", () => {
  it("every compressible UPC-A survives compress -> expand, in 8, 7 and 6 digit spellings", () => {
    const r = rng(6);
    let checked = 0;
    for (let i = 0; i < 20000 && checked < N; i++) {
      // Build UPC-As that are likely compressible: mostly zeros in the middle.
      const ns = r() < 0.5 ? "0" : "1";
      const shape = Math.floor(r() * 4);
      const m = digits(r, 5).split("");
      const p = digits(r, 5).split("");
      if (shape === 0) [m[3], m[4], m[2], p[0], p[1]] = ["0", "0", String(Math.floor(r() * 3)), "0", "0"];
      if (shape === 1) [m[3], m[4], p[0], p[1], p[2]] = ["0", "0", "0", "0", "0"];
      if (shape === 2) [m[4], p[0], p[1], p[2], p[3]] = ["0", "0", "0", "0", "0"];
      if (shape === 3) [p[0], p[1], p[2], p[3], p[4]] = ["0", "0", "0", "0", String(5 + Math.floor(r() * 5))];
      const upca = withCheck(ns + m.join("") + p.join(""));
      const upce = compressUpcA(upca);
      if (!upce) continue;
      checked++;
      expect(expandUpcE(upce), upce).toBe(upca);
      expect(expandUpcE(upce.slice(0, 7))).toBe(upca);
      if (ns === "0") expect(expandUpcE(upce.slice(1, 7))).toBe(upca);
      // And through the normalizer, as a UPC-E decoder would report it.
      expect(asGtin(normalizeRetailCode(upce, "upc_e")).code).toBe(`0${upca}`);
      // A wrong UPC-E check digit is refused.
      const badCheck = upce.slice(0, 7) + String((Number(upce[7]) + 1) % 10);
      expect(expandUpcE(badCheck)).toBeNull();
    }
    expect(checked).toBe(N);
  });

  it("every 6-digit UPC-E body expands to a valid UPC-A that compresses back to an equivalent UPC-E", () => {
    const r = rng(7);
    for (let i = 0; i < N; i++) {
      const ns = r() < 0.5 ? "0" : "1";
      const upca = expandUpcE(ns + digits(r, 6));
      expect(upca).not.toBeNull();
      expect(isValidGtin(upca!)).toBe(true);
      const again = compressUpcA(upca!);
      expect(again).not.toBeNull();
      expect(expandUpcE(again!)).toBe(upca);
    }
  });

  it("refuses number systems other than 0 and 1, and non-UPC-E lengths", () => {
    for (const ns of "23456789") expect(expandUpcE(`${ns}123456`)).toBeNull();
    expect(expandUpcE("12345")).toBeNull();
    expect(expandUpcE("123456789")).toBeNull();
  });

  it("a decoder reporting an 8-digit UPC-E as UPC-A is expanded even when the digits pass as an EAN-8", () => {
    const r = rng(8);
    let collisions = 0;
    for (let i = 0; i < N; i++) {
      const upca = expandUpcE(`0${digits(r, 6)}`)!;
      const upce = compressUpcA(upca)!;
      if (!isValidGtin(upce)) continue; // only the ones that also look like a valid EAN-8
      collisions++;
      expect(asGtin(normalizeRetailCode(upce, "upc_a")).code, upce).toBe(`0${upca}`);
    }
    expect(collisions).toBeGreaterThan(0);
  });
});

describe("fuzz: the normalizer and classifier never throw on non-blank input", () => {
  const formats = [null, undefined, "", "ean_13", "upc_a", "upc_e", "ean_8", "qr_code", "code_128", "data_matrix", "itf", "code_39", "pdf417", "unknown"];
  const alphabet = "0123456789 -/:.?#%@\\SsHhTtPp٠١０１ ​\x1d]()é😀";

  it("random strings of every length up to the limit", () => {
    const r = rng(9);
    for (let i = 0; i < N; i++) {
      const len = 1 + Math.floor(r() * (r() < 0.9 ? 40 : MAX_SCAN_LENGTH));
      let s = "";
      for (let j = 0; j < len; j++) s += [...alphabet][Math.floor(r() * [...alphabet].length)];
      const fmt = formats[Math.floor(r() * formats.length)];
      const c = classifyScan(s, fmt, { appOrigin: "https://spoolroom.my.test" });
      expect(["spool_label", "retail", "url", "text", "invalid"]).toContain(c.type);
      if (s.trim()) expect(() => normalizeRetailCode(s, fmt)).not.toThrow();
      if (c.type === "retail") expect(c.code.length).toBeGreaterThan(0);
    }
  });

  it("non-ASCII script digits are never read as a GTIN or a spool code", () => {
    const o = { appOrigin: "https://spoolroom.my.test" };
    // Arabic-Indic digits of a real EAN-13 (4006381333931) and of "S-0042". Only fullwidth ASCII
    // (what a CJK IME types) is folded; see "fullwidth ASCII" in payload.test.ts.
    const arabic = "٤٠٠٦٣٨١٣٣٣٩٣١";
    for (const fmt of [null, "ean_13", "qr_code"]) {
      expect(normalizeRetailCode(arabic, fmt).kind).toBe("other");
      expect(classifyScan(arabic, fmt, o).type).not.toBe("spool_label");
      expect(classifyScan("S-٠٠٤٢", fmt, o).type).not.toBe("spool_label");
      expect(classifyScan("https://spoolroom.my.test/s/S-٠٠٤٢", fmt, o).type).toBe("url");
    }
  });

  it("over-long input is refused in constant-ish time, even pathological shapes", () => {
    const o = { appOrigin: "https://spoolroom.my.test" };
    const start = Date.now();
    for (const s of ["1".repeat(100_000), "https://spoolroom.my.test/s/" + "S".repeat(100_000), "a/".repeat(50_000)]) {
      expect(classifyScan(s, "qr_code", o)).toEqual({ type: "invalid", reason: "too_long" });
    }
    // Exactly at the limit is still classified (and not as a label).
    const atLimit = `spoolroom.my.test/s/${"x".repeat(MAX_SCAN_LENGTH - 20)}`;
    expect(atLimit).toHaveLength(MAX_SCAN_LENGTH);
    expect(classifyScan(atLimit, "qr_code", o).type).not.toBe("spool_label");
    expect(classifyScan("/".repeat(MAX_SCAN_LENGTH), null, o).type).not.toBe("spool_label");
    expect(Date.now() - start).toBeLessThan(1000);
  });
});

describe("hostile label payloads", () => {
  const o = { appOrigin: "https://spoolroom.my.test" };
  const label = (s: string, fmt: string | null = "qr_code") => classifyScan(s, fmt, o);

  it("round-trips every label URL the app prints, in any QR case", () => {
    const r = rng(10);
    for (let i = 0; i < 500; i++) {
      const seq = 1 + Math.floor(r() * 99_999);
      const code = formatSpoolCode(seq);
      const url = spoolLabelUrl(o.appOrigin, code);
      expect(label(url)).toEqual({ type: "spool_label", code });
      expect(label(url.toUpperCase())).toEqual({ type: "spool_label", code });
      expect(label(url, null)).toEqual({ type: "spool_label", code });
    }
  });

  it.each([
    "https://spoolroom.my.test.evil.com/s/S-0001",
    "https://spoolroom.my.test@evil.com/s/S-0001",
    "https://spoolroom.my.test:@evil.com/s/S-0001",
    "https://spoolroom.my.test%40evil.com/s/S-0001",
    "https://evil.com\\@spoolroom.my.test/s/S-0001",
    "https://evil.com/s/S-0001#@spoolroom.my.test",
    "https://evil.com/spoolroom.my.test/s/S-0001",
    "https://evil.com?https://spoolroom.my.test/s/S-0001",
    "https://spoolroom.my.test./s/S-0001",
    "https://xn--spoolroom-my.test/s/S-0001",
    "https://spoolroom.my.test:8443/s/S-0001",
    "http://spoolroom.my.test:443/s/S-0001",
    "https://sp00lroom.my.test/s/S-0001",
    "https://ѕpoolroom.my.test/s/S-0001",
    "https://my.test/s/S-0001",
  ])("a foreign or look-alike host is a plain URL, never a label: %s", (s) => {
    expect(label(s).type).toBe("url");
  });

  it.each([
    "https://spoolroom.my.test/s/S-0001%2F..%2F..%2Fadmin",
    "https://spoolroom.my.test/s/..%2Fsettings",
    "https://spoolroom.my.test/s/S-0001/extra",
    "https://spoolroom.my.test/s/S-0001%00",
    "https://spoolroom.my.test/s/%",
    "https://spoolroom.my.test/s/S-0001%2F",
    "https://spoolroom.my.test/s//S-0001",
    "https://spoolroom.my.test/inventory/S-0001",
    "https://spoolroom.my.test/s/S-0000",
    "https://spoolroom.my.test/s/S-1234567890",
    "https://spoolroom.my.test/s/javascript:alert(1)",
    "https://spoolroom.my.test/s/S-0001;x",
  ])("an own-host URL that isn't exactly /s/<code> is not a label: %s", (s) => {
    expect(label(s).type).toBe("url");
  });

  it("dot segments are resolved by the URL parser before matching (still our host)", () => {
    expect(label("https://spoolroom.my.test/s/../s/S-0007")).toEqual({ type: "spool_label", code: "S-0007" });
    expect(label("https://spoolroom.my.test/s/../x").type).toBe("url");
    expect(label("https://spoolroom.my.test/s/%53-0007")).toEqual({ type: "spool_label", code: "S-0007" });
  });

  it.each([
    "spoolroom.my.test@evil.com/s/S-0001",
    "spoolroom.my.test.evil.com/s/S-0001",
    "evil.com/s/S-0001",
    "spoolroom.my.test:8443/s/S-0001",
  ])("a schemeless URL on another host is never a label: %s", (s) => {
    expect(label(s).type).not.toBe("spool_label");
    expect(label(s, null).type).not.toBe("spool_label");
  });

  it("other URI schemes are text and never offered as a link or a code", () => {
    for (const s of ["javascript:alert(1)", "data:text/html,<b>x</b>", "file:///etc/passwd", "intent://scan#Intent;end", "JAVASCRIPT:alert(1)"]) {
      expect(label(s).type, s).toBe("text");
    }
  });

  it("a malicious app origin can't make every URL a label", () => {
    for (const appOrigin of ["", "not a url", "javascript:alert(1)", "https://"]) {
      expect(classifyScan("https://evil.com/s/S-0001", "qr_code", { appOrigin }).type).toBe("url");
    }
  });
});
