import { describe, expect, it } from "vitest";
import { chords, disc, ellipse, eyeOf, hull, nearEnd, rounded, scaleAt, spot, tube, windows, type Pt } from "./outline";
import { FULL, HALF_WIDTH, SPOOL_POSE, project, spoolCamera, turned, type Vec3 } from "./scene";

const eye = eyeOf(spoolCamera(SPOOL_POSE));
const place = { yaw: SPOOL_POSE.yaw, pos: [0, 0, 0] as Vec3 };
const numbers = (d: string) => d.match(/-?\d+(\.\d+)?/g)!.map(Number);

/** A path's points: every pair of numbers but an arc's radii, angle and flags. */
function points(d: string): Pt[] {
  return [...d.matchAll(/([MLA])([^MLAZ]*)/g)].flatMap(([, command, rest]) => {
    const n = numbers(rest);
    return command === "A" ? [[n[5], n[6]] as Pt] : [[n[0], n[1]] as Pt];
  });
}

describe("the drawn picture's camera", () => {
  it("is the 3D one's", () => {
    for (const p of [[0, 0, 0], [0.3, 0.9, -0.4], [-1, -1, 1]] as Vec3[]) {
      const drawn = spot(eye, p);
      const real = project(spoolCamera(SPOOL_POSE), p, 0, 100);
      expect(drawn[0]).toBeCloseTo(real.x, 6);
      expect(drawn[1]).toBeCloseTo(real.y - 50, 6);
    }
  });

  it("knows how large things are where they stand", () => {
    const a = spot(eye, [0, 0, 0]);
    const b = spot(eye, [0.001, 0, 0]);
    expect((b[0] - a[0]) / 0.001).toBeCloseTo(scaleAt(eye, [0, 0, 0]), 1);
  });
});

describe("a circle around the spool's axis", () => {
  it.each([
    [HALF_WIDTH, 1],
    [-HALF_WIDTH, FULL],
    [0, 0.27],
  ])("at %d with radius %d is the ellipse its points lie on", (x, r) => {
    const o = ellipse(eye, x, r, place);
    const tilt = (o.deg * Math.PI) / 180;
    for (let i = 0; i < 12; i++) {
      const a = (i * Math.PI) / 6;
      const [px, py] = spot(eye, turned([x, r * Math.cos(a), r * Math.sin(a)], place.yaw, place.pos));
      const u = (px - o.cx) * Math.cos(tilt) + (py - o.cy) * Math.sin(tilt);
      const v = -(px - o.cx) * Math.sin(tilt) + (py - o.cy) * Math.cos(tilt);
      expect((u / o.rx) ** 2 + (v / o.ry) ** 2).toBeCloseTo(1, 6);
    }
  });

  it("is a closed path of two arcs", () => {
    const d = disc(eye, HALF_WIDTH, 1, place);
    expect(d).toMatch(/^M[^A]+A[^A]+A[^A]+Z$/);
    const [first, , last] = points(d);
    expect(last[0]).toBeCloseTo(first[0], 1);
    expect(last[1]).toBeCloseTo(first[1], 1);
  });
});

describe("a spool's outline", () => {
  it("shows the end that faces the camera", () => {
    expect(nearEnd(eye, place)).toBe(1);
    expect(nearEnd(eye, { yaw: -SPOOL_POSE.yaw, pos: [0, 0, 0] })).toBe(-1);
  });

  it("wraps the winding: its corners are on both ends", () => {
    const d = tube(eye, -HALF_WIDTH, HALF_WIDTH, FULL, place);
    expect(d).toMatch(/^M.*A.*A.*L.*A.*A.*Z$/);
    expect(numbers(d).every(Number.isFinite)).toBe(true);
    // As tall as the winding, give or take the perspective.
    const ys = points(d).map((p) => p[1]);
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(2 * FULL * scaleAt(eye, [0, 0, 0]) * 0.9);
  });

  it("has three windows, inside the flange", () => {
    const d = windows(eye, HALF_WIDTH, 0.4, place);
    expect(d.match(/Z/g)).toHaveLength(3);
    const rim = ellipse(eye, HALF_WIDTH, 1, place);
    for (const [x, y] of points(d)) expect(Math.hypot(x - rim.cx, y - rim.cy)).toBeLessThan(rim.rx);
  });
});

describe("shapes", () => {
  it("finds the outline around points", () => {
    const outline = hull([[0, 0], [2, 0], [1, 1], [2, 2], [0, 2], [1, 0.5]]);
    expect(outline).toHaveLength(4);
    expect(outline).toEqual(expect.arrayContaining([[0, 0], [2, 0], [2, 2], [0, 2]]));
  });

  it("rounds a rectangle's corners", () => {
    const shape = rounded(3, 2, 0.5, 4);
    expect(shape).toHaveLength(20);
    expect(Math.max(...shape.map((p) => p[0]))).toBeCloseTo(3);
    expect(Math.min(...shape.map((p) => p[1]))).toBeCloseTo(-2);
  });

  it("draws lines across a shape that end on its edge", () => {
    const square: Pt[] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    const lines = chords(square, 0, 0.5);
    expect(lines.map(([a]) => a[1])).toEqual([-0.5, 0, 0.5].map((v) => expect.closeTo(v)));
    for (const [a, b] of lines) expect(Math.abs(a[0] - b[0])).toBeCloseTo(2);
    for (const [a, b] of chords(square, 0.7, 0.3)) {
      for (const p of [a, b]) expect(Math.max(Math.abs(p[0]), Math.abs(p[1]))).toBeCloseTo(1);
    }
  });
});
