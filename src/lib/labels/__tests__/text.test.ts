import { PDFDocument, StandardFonts, type PDFFont } from "pdf-lib";
import { beforeAll, describe, expect, it } from "vitest";
import { ELLIPSIS, ellipsize, fitFontSize, isWinAnsiCodePoint, toWinAnsi } from "../text";

let helvetica: PDFFont;
let bold: PDFFont;
beforeAll(async () => {
  const doc = await PDFDocument.create();
  helvetica = await doc.embedFont(StandardFonts.Helvetica);
  bold = await doc.embedFont(StandardFonts.HelveticaBold);
});

describe("toWinAnsi", () => {
  it("keeps Windows-1252 text as-is", () => {
    for (const s of ["Gr\u00fcn", "Caf\u00e9 Ros\u00e9", "Jalape\u00f1o", "Sm\u00f8rrebr\u00f8d", "\u0152uvre", "Matte \u00b7 Silk", "\u201cQuoted\u201d \u2013 ok\u2026", "1.75 mm \u00d8", "Brand\u00ae Name\u2122 \u00a9", "\u20ac25 \u00b7 210\u00b0C"]) {
      expect(toWinAnsi(s)).toBe(s);
    }
  });

  it("transliterates accents outside WinAnsi and maps common symbols", () => {
    expect(toWinAnsi("Dvo\u0159\u00e1k \u0141\u00f3d\u017a Gda\u0144sk \u0151r")).toBe("Dvor\u00e1k L\u00f3dz Gdansk or");
    expect(toWinAnsi("\u22125 \u2264 x \u2265 3 \u2192 ok")).toBe("-5 <= x >= 3 -> ok");
    expect(toWinAnsi("\u215d in")).toBe("5/8 in");
    expect(toWinAnsi("1 \u00d7 2\u215d in")).toBe("1 \u00d7 2-5/8 in");
    expect(toWinAnsi("2\u00bd in")).toBe("2\u00bd in");
    expect(toWinAnsi("\ufb01ne \uff30\uff2c\uff21")).toBe("fine PLA");
    expect(toWinAnsi("\u23001.75")).toBe("\u00d81.75");
  });

  it("composes decomposed accents first", () => {
    expect(toWinAnsi("Cafe\u0301")).toBe("Caf\u00e9");
  });

  it("strips emoji, joiners, variation selectors and control characters", () => {
    expect(toWinAnsi("Galaxy \u{1f30c} Black")).toBe("Galaxy Black");
    expect(toWinAnsi("\u{1f469}\u200d\u{1f52c} Lab")).toBe("Lab");
    expect(toWinAnsi("\u{1f1fa}\u{1f1f8} Flag")).toBe("Flag");
    expect(toWinAnsi("Red\u2764\ufe0f")).toBe("Red");
    expect(toWinAnsi("a\u0000b\u0007c\u200bd\ufeff")).toBe("abcd");
    expect(toWinAnsi("soft\u00adhyphen")).toBe("softhyphen");
  });

  it("replaces other scripts with one ? per run and folds whitespace", () => {
    expect(toWinAnsi("PLA \u6771\u4eac Blue")).toBe("PLA ? Blue");
    expect(toWinAnsi("\u0391\u03bb\u03c6\u03b1")).toBe("?");
    expect(toWinAnsi("  two\t\nlines\u00a0here  ")).toBe("two lines here");
    expect(toWinAnsi(null)).toBe("");
    expect(toWinAnsi(undefined)).toBe("");
  });

  it("always returns text Helvetica can encode", () => {
    const samples: string[] = [];
    for (let cp = 0; cp < 0x3000; cp += 7) samples.push(String.fromCodePoint(cp));
    samples.push("\u{1f389}\u{1f680}\u{1f44d}\u{1f3fd} mixed \u4e2d\u6587 \u03b5\u03bb\u03bb\u03b7\u03bd\u03b9\u03ba\u03ac \u0440\u0443\u0441\u0441\u043a\u0438\u0439 \u05e2\u05d1\u05e8\u05d9\u05ea \u0627\u0644\u0639\u0631\u0628\u064a\u0629");
    for (const s of samples) {
      const safe = toWinAnsi(s);
      for (const ch of safe) expect(isWinAnsiCodePoint(ch.codePointAt(0)!)).toBe(true);
      expect(() => helvetica.encodeText(safe)).not.toThrow();
      expect(() => bold.widthOfTextAtSize(safe, 8)).not.toThrow();
    }
  });
});

describe("ellipsize", () => {
  it("returns text that fits unchanged", () => {
    expect(ellipsize("PLA Basic", helvetica, 8, 200)).toBe("PLA Basic");
  });

  it("shortens with an ellipsis to fit the width", () => {
    const text = "Bambu Lab PLA Silk+ Dual Color Gradient Edition";
    const out = ellipsize(text, helvetica, 8, 80);
    expect(out.endsWith(ELLIPSIS)).toBe(true);
    expect(out.length).toBeLessThan(text.length);
    expect(helvetica.widthOfTextAtSize(out, 8)).toBeLessThanOrEqual(80);
    // One more character would not fit.
    const prefix = out.slice(0, -1);
    const longer = text.slice(0, prefix.length + 1).trimEnd() + ELLIPSIS;
    expect(helvetica.widthOfTextAtSize(longer, 8)).toBeGreaterThan(80);
  });

  it("drops trailing spaces before the ellipsis and gives up when nothing fits", () => {
    const out = ellipsize("Jade White extra words", helvetica, 8, helvetica.widthOfTextAtSize("Jade White ", 8) + 2);
    expect(out.endsWith(' ' + ELLIPSIS)).toBe(false);
    expect(helvetica.widthOfTextAtSize(out, 8)).toBeLessThanOrEqual(helvetica.widthOfTextAtSize('Jade White ', 8) + 2);
    expect(ellipsize("Anything", helvetica, 8, 1)).toBe("");
    expect(ellipsize("", helvetica, 8, 100)).toBe("");
  });
});

describe("fitFontSize", () => {
  it("shrinks until the text fits, down to the minimum", () => {
    const size = fitFontSize("S-0042", bold, 14, 7, 40);
    expect(size).toBeLessThan(14);
    expect(bold.widthOfTextAtSize("S-0042", size)).toBeLessThanOrEqual(40);
    expect(fitFontSize("S-0042", bold, 14, 7, 1000)).toBe(14);
    expect(fitFontSize("S-0042", bold, 14, 7, 1)).toBe(7);
  });
});
