import { describe, expect, it } from "vitest";
import {
  AMS,
  AMS_OUT,
  BOX,
  CORE,
  DYES,
  FULL,
  PRINT,
  SPOOL,
  SPOOL_POSE,
  fillOf,
  finishFromName,
  mix,
  pack,
  project,
  rackPose,
  sceneFrom,
  sceneText,
  shownColor,
  spoolCamera,
  windRadius,
  type AmsScene,
  type Scene,
} from "./scene";

const slot = (n: number[], i: number) => n.slice(AMS.slots + i * AMS.size, AMS.slots + (i + 1) * AMS.size);

describe("a scene as text", () => {
  const scenes: Scene[] = [
    { kind: "spool", hexes: ["#DE4343"], fill: 0.41, finish: "matte" },
    { kind: "spool", hexes: ["#E7C1D5", "#8EC9E9"], fill: 1, finish: "silk", bare: true, yaw: 0.6, zoom: 3.41, ty: -0.04 },
    { kind: "spool", hexes: [], fill: 0, finish: "basic" },
    { kind: "print", hexes: ["#FFFFFF"], fill: 0.04, finish: "matte", pct: 0.18, run: 0, send: 1, shift: -0.07 },
    { kind: "box", hexes: ["#F99963"], fill: 1, finish: "matte", open: 1, rise: 0.62, zoom: 3 },
    {
      kind: "ams",
      slots: [
        { hexes: ["#DE4343"], fill: 0.41, finish: "matte", active: true },
        null,
        { hexes: [], fill: 1, finish: "basic", active: false },
        { hexes: ["#1F79E5"], fill: 0.8, finish: "silk", active: false, lift: 1.2 },
      ],
      zoom: 3.5,
    },
  ];

  it.each(scenes.map((s) => [sceneText(s), s] as const))("%s comes back as it was", (text, scene) => {
    expect(sceneFrom(text)).toEqual(scene);
  });

  it("stays the same text for the same scene: a refresh changes nothing", () => {
    expect(sceneText({ kind: "spool", hexes: ["#de4343"], fill: 0.4100001 })).toBe("spool DE4343 0.41 basic");
  });

  it("leaves out what isn't a color or a number", () => {
    expect(sceneText({ kind: "spool", hexes: ["red", "#12345", "#1F79E5FF"], fill: 1 })).toBe("spool 1F79E5 1 basic");
    expect(sceneFrom("spool DE4343 0.41 matte yaw=abc wind=3")).toEqual({ kind: "spool", hexes: ["#DE4343"], fill: 0.41, finish: "matte" });
  });

  it("is null for anything else", () => {
    expect(sceneFrom("")).toBeNull();
    expect(sceneFrom("cube DE4343 1")).toBeNull();
  });
});

describe("how full a spool looks", () => {
  it("winds by area: half the grams are more than half the radius", () => {
    expect(windRadius(0)).toBeCloseTo(CORE);
    expect(windRadius(1)).toBeCloseTo(FULL);
    const half = windRadius(0.5);
    expect(half ** 2 - CORE ** 2).toBeCloseTo((FULL ** 2 - CORE ** 2) / 2);
    expect(windRadius(-1)).toBeCloseTo(CORE);
    expect(windRadius(7)).toBeCloseTo(FULL);
  });

  it("comes from grams, and unknown is full", () => {
    expect(fillOf(412, 1000)).toBeCloseTo(0.412);
    expect(fillOf(250, null)).toBe(0.25);
    expect(fillOf(1200, 1000)).toBe(1);
    expect(fillOf(-3, 1000)).toBe(0);
    expect(fillOf(null, 1000)).toBe(1);
  });
});

describe("the finish a name gives away", () => {
  it.each([
    [["PLA Matte"], "matte"],
    [["PLA Silk+", "PLA"], "silk"],
    [["PETG-CF"], "matte"],
    [["TPU 95A"], "matte"],
    [["PLA Metal"], "silk"],
    [["PLA Basic"], "basic"],
    [[null, undefined], "basic"],
  ] as const)("%j is %s", (names, finish) => {
    expect(finishFromName(...names)).toBe(finish);
  });
});

describe("a rack's camera", () => {
  it("keeps the board's front edge on the picture's bottom edge, wherever the spool is", () => {
    for (const zoom of [3.3, 3.41, 3.95]) {
      for (const down of [-1, 0, 0.4, 1, 3]) {
        const pose = rackPose(down, zoom);
        const edge = project(spoolCamera({ ...pose, zoom }), [0, -1.02, 1.15], 200, 100);
        expect(edge.y).toBeCloseTo(100, 5);
        expect(edge.x).toBeCloseTo(100, 5);
      }
    }
  });
});

describe("a scene as numbers", () => {
  it("has its colors at the end, for every kind", () => {
    const ams: AmsScene = { kind: "ams", slots: [null, null, null, null] };
    expect(pack({ kind: "spool", hexes: ["#DE4343"], fill: 1 }).n).toHaveLength(SPOOL.dyes + DYES * 3);
    expect(pack({ kind: "print", hexes: ["#DE4343"], fill: 1, pct: 0.5 }).n).toHaveLength(PRINT.dyes + DYES * 3);
    expect(pack({ kind: "box", hexes: ["#DE4343"], open: 0, rise: 0 }).n).toHaveLength(BOX.dyes + DYES * 3);
    expect(pack(ams).n).toHaveLength(AMS.slots + 4 * AMS.size);
  });

  it("counts the colors, not known being none, and takes no more than it has room for", () => {
    expect(pack({ kind: "spool", hexes: [], fill: 1 }).n[SPOOL.tones]).toBe(0);
    expect(pack({ kind: "spool", hexes: ["#FF0000", "#00FF00", "#0000FF"], fill: 1 }).n[SPOOL.tones]).toBe(3);
    expect(pack({ kind: "spool", hexes: Array.from({ length: 9 }, () => "#FF0000"), fill: 1 }).n[SPOOL.tones]).toBe(DYES);
  });

  it("stands as the drawn picture does when nothing else is said", () => {
    const { n } = pack({ kind: "spool", hexes: [], fill: 1 });
    expect([n[SPOOL.yaw], n[SPOOL.pitch], n[SPOOL.zoom], n[SPOOL.ty]]).toEqual([SPOOL_POSE.yaw, SPOOL_POSE.pitch, SPOOL_POSE.zoom, SPOOL_POSE.ty]);
  });
});

describe("going from one scene to another", () => {
  const red = pack({ kind: "spool", hexes: ["#DE4343"], fill: 0.2, bare: true });
  const blue = pack({ kind: "spool", hexes: ["#1F79E5", "#FFFFFF"], fill: 0.8 });

  it("starts at the one and ends at the other", () => {
    expect(mix(red, blue, 0)).toBe(red);
    expect(mix(red, blue, 1)).toBe(blue);
    expect(mix(red, blue, 0.5).n[SPOOL.fill]).toBeCloseTo(0.5);
  });

  it("never shows half a flange or two and a half colors", () => {
    const { n } = mix(red, blue, 0.5);
    expect(n[SPOOL.bare]).toBe(0);
    expect(n[SPOOL.tones]).toBe(2);
  });

  it("shows another kind of scene at once", () => {
    const print = pack({ kind: "print", hexes: [], fill: 1, pct: 0 });
    expect(mix(red, print, 0.1)).toBe(print);
  });

  it("drops a spool into its slot, and lifts one out, each as itself", () => {
    const spool = { hexes: ["#DE4343"], fill: 0.4, active: true };
    const empty = pack({ kind: "ams", slots: [null, null, null, null] });
    const loaded = pack({ kind: "ams", slots: [null, spool, null, null] });
    const comes = slot(mix(empty, loaded, 0.25).n, 1);
    expect(comes[AMS.on]).toBe(1);
    expect(comes[AMS.fill]).toBeCloseTo(0.4);
    expect(comes[AMS.lift]).toBeCloseTo(AMS_OUT * 0.75);
    expect(comes[AMS.active]).toBe(0);
    const goes = slot(mix(loaded, empty, 0.25).n, 1);
    expect(goes[AMS.on]).toBe(1);
    expect(goes[AMS.fill]).toBeCloseTo(0.4);
    expect(goes[AMS.lift]).toBeCloseTo(AMS_OUT * 0.25);
    // The others stay as they are.
    expect(slot(mix(empty, loaded, 0.25).n, 0)[AMS.on]).toBe(0);
  });
});

describe("a color in the studio's light", () => {
  it("is a hex, close to the color itself", () => {
    expect(shownColor("#DE4343", "side")).toMatch(/^#[0-9A-F]{6}$/);
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(shownColor("#DE4343", "print").slice(i, i + 2), 16));
    expect(r).toBeGreaterThan(150);
    expect(r).toBeGreaterThan(g * 1.8);
    expect(Math.abs(g - b)).toBeLessThan(4);
  });

  it("leaves room in black and in white", () => {
    expect(shownColor("#000000", "side")).not.toBe("#000000");
    expect(shownColor("#FFFFFF", "print")).not.toBe("#FFFFFF");
  });
});
