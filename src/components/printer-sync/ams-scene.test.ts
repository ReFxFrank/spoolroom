import { describe, expect, it } from "vitest";
import { SLOT } from "@/components/studio/rig";
import { AMS_POSE, FRONT, project, sceneFrom, sceneText, type Vec3 } from "@/components/studio/scene";
import { AMS_CAMERA, AMS_LAYOUT, amsScene } from "./ams-scene";

/** The tray as the studio builds it (sketch.tsx, shader.ts). */
const TRAY = { y: -0.8, half: 1.78, high: 0.38, front: 1.14, corner: 0.15 };
const LAMP = -0.95;

/** Where a point of the unit lands, in hundredths of the block's width: x from its middle, y from its top. */
function at(p: Vec3) {
  const { x, y } = project({ cam: [FRONT, AMS_POSE.pitch, AMS_POSE.dist, AMS_CAMERA.zoom], tgt: [0, AMS_CAMERA.ty, 0] }, p, 0, AMS_LAYOUT.box);
  return { x, y: y - AMS_LAYOUT.over };
}

describe("where the AMS stands on the page", () => {
  it("is as wide as its block", () => {
    expect(at([TRAY.half, TRAY.y + TRAY.high - TRAY.corner, TRAY.front]).x).toBeCloseTo(50, 0);
  });

  it("is as high as the page thinks", () => {
    const turn = Array.from({ length: 360 }, (_, i) => (i * Math.PI) / 180);
    const top = Math.min(...turn.map((a) => at([0, Math.cos(a), Math.sin(a)]).y));
    expect(top).toBeCloseTo(0, 0);
    expect(at([0, TRAY.y - TRAY.high, TRAY.front]).y).toBeCloseTo(AMS_LAYOUT.high, 0);
  });

  it("has its lamps where the numbers and columns are", () => {
    for (let i = 0; i < 4; i++) {
      const lamp = at([(i - 1.5) * SLOT, LAMP, TRAY.front]);
      expect(Math.abs(lamp.x - (i - 1.5) * AMS_LAYOUT.bay)).toBeLessThan(0.05);
      expect(Math.abs(lamp.y - AMS_LAYOUT.lamp)).toBeLessThan(0.05);
    }
  });
});

describe("amsScene", () => {
  it("shows what is in each bay, as full as it is, and which one feeds", () => {
    const scene = amsScene([
      { drawing: { kind: "filament", hexes: ["#DE4343"], format: "spool", fill: 0.41, finish: "matte" }, active: true },
      { drawing: null },
      { drawing: { kind: "filament", hexes: ["#E7C1D5", "#8EC9E9"], format: "refill" } },
    ]);
    expect(scene.slots).toEqual([
      { hexes: ["#DE4343"], fill: 0.41, finish: "matte", active: true },
      null,
      { hexes: ["#E7C1D5", "#8EC9E9"], fill: 1, finish: undefined, active: false },
      null,
    ]);
    expect(sceneFrom(sceneText(scene))?.kind).toBe("ams");
  });

  it("has four bays when nothing is known, and when a unit claims more", () => {
    expect(amsScene([]).slots).toEqual([null, null, null, null]);
    const one = { drawing: { kind: "filament", hexes: [], format: "spool" } } as const;
    expect(amsScene([one, one, one, one, one]).slots).toHaveLength(4);
  });

  it("draws nothing for something that isn't filament", () => {
    expect(amsScene([{ drawing: { kind: "plate", surface: "smooth_pei" } }]).slots[0]).toBeNull();
  });
});
