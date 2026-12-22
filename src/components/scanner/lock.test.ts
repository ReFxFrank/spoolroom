import { describe, expect, it } from "vitest";
import { toCorners, toScanHit, type ScanCorners } from "@/lib/scanner/formats";
import { computeRoi, decodeSize } from "@/lib/scanner/frame";
import { aroundPath, closedFrame, codeGroups, cornersOf, digitsTop, frameAround, guideFrame, pointsInView, wholeCode } from "./lock";

const PHONE = { w: 390, h: 844 };
const box = (x: number, y: number, w: number, h: number): ScanCorners => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
];

/** Bars of uneven width between x0 and x1, from y0 to y1, on white paper. */
function bars(width: number, height: number, x0: number, x1: number, y0: number, y1: number, slant = 0) {
  const data = new Uint8ClampedArray(width * height * 4).fill(230);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const along = x - x0;
      if ((along * 7919) % 31 < 14) data[(Math.round(y + along * slant) * width + x) * 4 + 1] = 30;
    }
  }
  return { width, height, data };
}

describe("corner points of a hit", () => {
  it("come along when there are four of them", () => {
    expect(toScanHit("4006381333931", "EAN-13", box(1, 2, 30, 4)).corners).toEqual(box(1, 2, 30, 4));
    expect(toScanHit("4006381333931", "EAN-13")).toEqual({ text: "4006381333931", format: "EAN13", symbology: "ean13" });
    expect("corners" in toScanHit("1", "EAN8", [])).toBe(false);
    expect(toCorners([{ x: 1, y: 1 }, { x: Number.NaN, y: 1 }, { x: 2, y: 2 }, { x: 1, y: 2 }])).toBeUndefined();
    expect(toCorners(undefined)).toBeUndefined();
  });

  it("land on the screen where the video shows them", () => {
    // A phone held upright: 1080x1920 covers 390x844, so the sides are cut off.
    const crop = computeRoi("band", 1080, 1920, PHONE.w, PHONE.h);
    const decoded = decodeSize(crop, 2400);
    const middle = { x: decoded.width / 2, y: decoded.height / 2 };
    const [p] = pointsInView([middle, middle, middle, middle], crop, decoded, { w: 1080, h: 1920 }, PHONE);
    expect(p.x).toBeCloseTo(195, 0);
    expect(p.y).toBeCloseTo(422, 0);
    // The full view is scaled down before decoding: its corner is still the screen's corner.
    const all = computeRoi("full", 1080, 1920, PHONE.w, PHONE.h);
    const small = decodeSize(all, 1280);
    const [corner] = pointsInView(box(small.width, small.height, 0, 0), all, small, { w: 1080, h: 1920 }, PHONE);
    // Crops are whole, even pixels: up to one pixel off.
    expect(Math.abs(corner.x - 390)).toBeLessThan(1);
    expect(Math.abs(corner.y - 844)).toBeLessThan(1);
  });
});

describe("the frame", () => {
  it("starts in the middle, inside the screen, on a phone and on a wide one", () => {
    const phone = guideFrame(PHONE);
    expect([phone.cx, phone.cy]).toEqual([195, 422]);
    expect(phone.w).toBeCloseTo(321.75);
    expect(phone.h).toBeCloseTo(315.9);
    const wide = guideFrame({ w: 1280, h: 900 });
    expect(wide.h).toBe(450);
    expect(wide.w).toBeLessThan(600);
    expect(closedFrame(phone).w).toBeLessThan(phone.w);
  });

  it("closes around a code with some air, turned as the code is", () => {
    expect(frameAround(box(100, 300, 200, 80), PHONE)).toEqual({ cx: 200, cy: 340, w: 222, h: 102, deg: 0 });
    const tilted = frameAround([{ x: 100, y: 300 }, { x: 300, y: 340 }, { x: 284, y: 420 }, { x: 84, y: 380 }], PHONE)!;
    expect(tilted.deg).toBeCloseTo(11.3, 1);
  });

  it("takes the short way to a code that lies on its side or upside down", () => {
    // Read from the bottom up: its top left corner is at the bottom left.
    const side = frameAround([{ x: 150, y: 500 }, { x: 150, y: 300 }, { x: 230, y: 300 }, { x: 230, y: 500 }], PHONE)!;
    expect(side).toMatchObject({ cx: 190, cy: 400, w: 102, h: 222 });
    expect(Math.abs(side.deg)).toBe(0);
    const over = frameAround([{ x: 300, y: 380 }, { x: 100, y: 380 }, { x: 100, y: 300 }, { x: 300, y: 300 }], PHONE)!;
    expect(over).toMatchObject({ w: 222, h: 102 });
    expect(Math.abs(over.deg) % 180).toBe(0);
  });

  it("never leaves the screen, and refuses an outline of nothing", () => {
    const big = frameAround(box(-40, 10, 600, 200), PHONE)!;
    expect(cornersOf(big).every((p) => p.x >= 9.9 && p.x <= 380.1 && p.y >= 9.9)).toBe(true);
    expect(frameAround(box(5, 5, 0, 0), PHONE)).toBeNull();
  });

  it("darkens what is around it, and keeps the digits off it", () => {
    const code = frameAround(box(100, 300, 200, 80), PHONE)!;
    expect(aroundPath(code, PHONE)).toBe("M0 0H390V844H0ZM97.0 297.0L303.0 297.0L303.0 383.0L97.0 383.0Z");
    const guide = guideFrame(PHONE);
    const row = digitsTop(guide, code, PHONE);
    expect(row).toBeCloseTo(608, 0);
    expect(digitsTop(guide, frameAround(box(100, 540, 200, 70), PHONE)!, PHONE)).toBeGreaterThan(row);
    expect(digitsTop(guide, frameAround(box(100, 640, 200, 180), PHONE)!, PHONE)).toBe(row);
  });
});

describe("the height of the bars", () => {
  it("is followed up and down from the one line that was read", () => {
    const image = bars(400, 300, 60, 340, 80, 200);
    const [a, , c] = wholeCode(box(60, 120, 280, 1), image);
    expect(a.y).toBeGreaterThan(76);
    expect(a.y).toBeLessThan(84);
    expect(c.y).toBeGreaterThan(195);
    expect(c.y).toBeLessThan(204);
  });

  it("follows a code that is held at an angle", () => {
    const image = bars(400, 320, 60, 340, 80, 180, 0.1);
    const [a, , , d] = wholeCode([{ x: 60, y: 120 }, { x: 340, y: 148 }, { x: 340, y: 149 }, { x: 60, y: 121 }], image);
    expect(d.y - a.y).toBeGreaterThan(85);
    expect(d.y - a.y).toBeLessThan(122);
  });

  it("falls back to a usual label, and leaves a square code alone", () => {
    const blank = { width: 400, height: 300, data: new Uint8ClampedArray(400 * 300 * 4).fill(200) };
    const [a, , c] = wholeCode(box(100, 150, 200, 1), blank);
    expect(c.y - a.y).toBeCloseTo(84, 0);
    expect(wholeCode(box(100, 100, 120, 120), blank)).toEqual(box(100, 100, 120, 120));
  });
});

describe("the digits under the picture", () => {
  it("are grouped as printed", () => {
    expect(codeGroups({ text: "2012345678903" })).toEqual(["2", "012345", "678903"]);
    expect(codeGroups({ text: "0036000291452" })).toEqual(["0", "36000", "29145", "2"]);
    expect(codeGroups({ text: "036000291452" })).toEqual(["0", "36000", "29145", "2"]);
    expect(codeGroups({ text: "96385074" })).toEqual(["9638", "5074"]);
  });

  it("show a label's spool code, short codes as they are and nothing for the rest", () => {
    expect(codeGroups({ text: "https://spoolroom.example.com/s/S-0042" })).toEqual(["S-0042"]);
    expect(codeGroups({ text: "s-0042" })).toEqual(["s-0042"]);
    expect(codeGroups({ text: "BL-PLA-10101" })).toEqual(["BL-PLA-10101"]);
    expect(codeGroups({ text: "https://example.com/a/long/address" })).toBeNull();
    expect(codeGroups({ text: "two words" })).toBeNull();
  });
});
