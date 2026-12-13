import { describe, expect, it } from "vitest";
import {
  centerBand,
  computeRoi,
  createDebouncer,
  createFramePlanner,
  decodeSize,
  toPixelRect,
  visibleRegion,
  type FramePlan,
} from "./frame";

describe("visibleRegion (object-fit: cover)", () => {
  it("crops the sides when the video is wider than the view", () => {
    // 1920x1080 landscape video in a 390x844 portrait phone view.
    const r = visibleRegion(1920, 1080, 390, 844);
    expect(r.height).toBe(1080);
    expect(r.width).toBeCloseTo(1080 * (390 / 844), 6);
    expect(r.x).toBeCloseTo((1920 - r.width) / 2, 6);
    expect(r.y).toBe(0);
  });

  it("crops top and bottom when the video is taller than the view", () => {
    // Portrait 1080x1920 video (iPhone held upright) in a 1280x720 desktop window.
    const r = visibleRegion(1080, 1920, 1280, 720);
    expect(r.width).toBe(1080);
    expect(r.height).toBeCloseTo(1080 / (1280 / 720), 6);
    expect(r.y).toBeCloseTo((1920 - r.height) / 2, 6);
  });

  it("returns the whole frame when the view size is unknown", () => {
    expect(visibleRegion(640, 480, 0, 0)).toEqual({ x: 0, y: 0, width: 640, height: 480 });
  });
});

describe("centerBand", () => {
  it("is 80% wide and 40% tall on a landscape view", () => {
    const b = centerBand({ x: 0, y: 0, width: 1000, height: 500 });
    expect(b).toEqual({ x: 100, y: 150, width: 800, height: 200 });
  });

  it("caps the height at 0.6x the width on a tall phone view", () => {
    const b = centerBand({ x: 0, y: 0, width: 390, height: 844 });
    expect(b.width).toBeCloseTo(312, 6);
    expect(b.height).toBeCloseTo(312 * 0.6, 6);
    expect(b.y).toBeCloseTo((844 - b.height) / 2, 6);
  });

  it("is scale-invariant, so the on-screen guide matches the decoded pixels", () => {
    const view = { w: 390, h: 844 };
    const video = { w: 1920, h: 1080 };
    const guide = centerBand({ x: 0, y: 0, width: view.w, height: view.h });
    const visible = visibleRegion(video.w, video.h, view.w, view.h);
    const roi = centerBand(visible);
    const scale = visible.height / view.h;
    expect(roi.width).toBeCloseTo(guide.width * scale, 6);
    expect(roi.height).toBeCloseTo(guide.height * scale, 6);
    expect(roi.x - visible.x).toBeCloseTo(guide.x * scale, 6);
  });
});

describe("computeRoi / toPixelRect", () => {
  it("gives integer, even, in-bounds crops", () => {
    for (const [vw, vh, w, h] of [
      [1920, 1080, 390, 844],
      [1280, 720, 1280, 720],
      [640, 480, 1000, 700],
      [1080, 1920, 1440, 900],
    ]) {
      for (const mode of ["band", "full"] as const) {
        const r = computeRoi(mode, vw, vh, w, h);
        expect(Number.isInteger(r.x) && Number.isInteger(r.y)).toBe(true);
        expect(r.width % 2).toBe(0);
        expect(r.height % 2).toBe(0);
        expect(r.x + r.width).toBeLessThanOrEqual(vw);
        expect(r.y + r.height).toBeLessThanOrEqual(vh);
      }
    }
  });

  it("decodes the whole frame in full mode when the view matches the video", () => {
    expect(computeRoi("full", 1280, 720, 1280, 720)).toEqual({ x: 0, y: 0, width: 1280, height: 720 });
  });

  it("clamps rectangles that spill over the frame", () => {
    expect(toPixelRect({ x: -3, y: 10.7, width: 700, height: 99 }, 640, 480)).toEqual({ x: 0, y: 10, width: 640, height: 98 });
  });
});

describe("decodeSize", () => {
  it("keeps small crops and scales large ones to the long-side cap", () => {
    expect(decodeSize({ x: 0, y: 0, width: 800, height: 400 }, 1280)).toEqual({ width: 800, height: 400 });
    expect(decodeSize({ x: 0, y: 0, width: 1920, height: 1080 }, 1280)).toEqual({ width: 1280, height: 720 });
  });
});

describe("createFramePlanner", () => {
  const plans = (p: ReturnType<typeof createFramePlanner>, n: number, ms?: number) => {
    const out: FramePlan[] = [];
    for (let i = 0; i < n; i++) {
      const plan = p.next();
      if (ms !== undefined) p.report(plan, ms);
      out.push(plan);
    }
    return out;
  };

  it("uses the band for 1D-only and the full view for 2D-only formats", () => {
    expect(plans(createFramePlanner({ linear: true, matrix: false }), 6).every((p) => p.roi === "band")).toBe(true);
    expect(plans(createFramePlanner({ linear: false, matrix: true }), 6).every((p) => p.roi === "full")).toBe(true);
  });

  it("mixes in a full-view frame every third frame when scanning 1D and 2D", () => {
    const rois = plans(createFramePlanner({ linear: true, matrix: true }), 6).map((p) => p.roi);
    expect(rois).toEqual(["band", "band", "full", "band", "band", "full"]);
  });

  it("stays at full effort while under budget", () => {
    const p = createFramePlanner({ linear: true, matrix: false, budgetMs: 100 });
    expect(plans(p, 8, 40).every((x) => x.effort === "full")).toBe(true);
    expect(p.averageFullMs).toBeCloseTo(40, 6);
  });

  it("alternates cheap and full effort once full frames exceed the budget", () => {
    const p = createFramePlanner({ linear: true, matrix: false, budgetMs: 100 });
    const efforts = plans(p, 7, 180).map((x) => x.effort);
    expect(efforts[0]).toBe("full");
    expect(efforts.slice(1)).toEqual(["cheap", "full", "cheap", "full", "cheap", "full"]);
  });

  it("returns to full effort when decoding speeds up again", () => {
    const p = createFramePlanner({ linear: true, matrix: false, budgetMs: 100 });
    plans(p, 3, 300);
    // Cheap frames don't move the average; only full ones do.
    for (let i = 0; i < 20; i++) {
      const plan = p.next();
      p.report(plan, plan.effort === "full" ? 20 : 5);
    }
    expect(p.averageFullMs!).toBeLessThan(100);
    expect(plans(p, 4).every((x) => x.effort === "full")).toBe(true);
  });

  it("with a native detector, sends every fourth frame through zxing as a backup", () => {
    const decoders = plans(createFramePlanner({ linear: true, matrix: false, native: true }), 8).map((p) => p.decoder);
    expect(decoders).toEqual(["native", "native", "native", "zxing", "native", "native", "native", "zxing"]);
  });
});

describe("createDebouncer", () => {
  it("reports a code once while it stays in view", () => {
    const d = createDebouncer(1500);
    expect(d.accept("4006381333931", 0)).toBe(true);
    // Seen every 100 ms for 5 s: never reported again.
    for (let t = 100; t <= 5000; t += 100) expect(d.accept("4006381333931", t)).toBe(false);
  });

  it("reports it again after it was out of view for longer than the window", () => {
    const d = createDebouncer(1500);
    d.accept("4006381333931", 0);
    expect(d.accept("4006381333931", 1400)).toBe(false);
    expect(d.accept("4006381333931", 3000)).toBe(true);
  });

  it("reports a different code immediately", () => {
    const d = createDebouncer(1500);
    d.accept("4006381333931", 0);
    expect(d.accept("6975337036321", 10)).toBe(true);
  });

  it("touch() counts a code as seen without reporting it (resume after a result sheet)", () => {
    const d = createDebouncer(1500);
    expect(d.accept("A", 0)).toBe(true);
    // Paused behind a sheet for 5 s, then resumed with the box still in view.
    d.touch("A", 5000);
    expect(d.accept("A", 5030)).toBe(false);
    for (let t = 5100; t <= 9000; t += 100) expect(d.accept("A", t)).toBe(false);
    // Out of view for longer than the window: it reads again. Another code reads at once.
    expect(d.accept("A", 11000)).toBe(true);
    d.touch("A", 12000);
    expect(d.accept("B", 12010)).toBe(true);
  });

  it("forgets everything on reset", () => {
    const d = createDebouncer(1500);
    d.accept("A", 0);
    d.reset();
    expect(d.accept("A", 1)).toBe(true);
  });
});
