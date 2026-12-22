import { describe, expect, it } from "vitest";
import { PART, SLOT, STILL_CLOCK, STRAND_POINTS, printRig, rig } from "./rig";
import { PRINT_POSE, pack, project, windRadius } from "./scene";

const at = (pct: number, over: Partial<Parameters<typeof printRig>[0]> = {}, clock = STILL_CLOCK) =>
  printRig({ fill: 0.4, pct, run: 1, ...PRINT_POSE, ...over }, clock);

describe("a print", () => {
  it("grows with its percent, and shows something from the first layer on", () => {
    expect(at(0).height).toBeGreaterThan(0);
    expect(at(0.5).height).toBeCloseTo(PART.height / 2);
    expect(at(1).height).toBeCloseTo(PART.height);
    expect(at(4).height).toBeCloseTo(PART.height);
  });

  it("keeps the nozzle on the part, whatever the clock says", () => {
    for (let clock = 0; clock < 120; clock += 1.7) {
      const { nozzle, height } = at(0.5, {}, clock);
      expect(nozzle[1]).toBeGreaterThanOrEqual(height);
      expect(nozzle[1]).toBeLessThan(height + 0.02);
      expect(Math.hypot(nozzle[0] - PART.x, nozzle[2] - PART.z)).toBeLessThan(PART.half * 1.1);
    }
  });

  it("lifts the nozzle and holds it still when it doesn't run", () => {
    const a = at(0.5, { run: 0 }, 3);
    const b = at(0.5, { run: 0 }, 90);
    expect(a.nozzle).toEqual(b.nozzle);
    expect(a.nozzle[1]).toBeGreaterThan(a.height + 0.1);
  });

  it("runs the strand from the winding into the hotend", () => {
    const { strand, pos, nozzle } = at(0.62, { fill: 0.4 });
    expect(strand).toHaveLength(STRAND_POINTS * 3);
    expect(strand[1]).toBeCloseTo(pos[1] + windRadius(0.4) + 0.012);
    const [x, y, z] = strand.slice(-3);
    expect(x).toBeCloseTo(nozzle[0]);
    expect(z).toBeCloseTo(nozzle[2]);
    expect(y).toBeGreaterThan(nozzle[1] + 1);
  });

  it("fits its picture on a phone at the start, half way and at the end", () => {
    for (const pct of [0, 0.5, 1]) {
      const r = at(pct);
      for (let i = 0; i < r.strand.length; i += 3) {
        const p = project(r.camera, [r.strand[i], r.strand[i + 1], r.strand[i + 2]], 390, 366);
        expect(p.x).toBeGreaterThan(0);
        expect(p.x).toBeLessThan(390);
        expect(p.y).toBeGreaterThan(0);
        expect(p.y).toBeLessThan(366);
      }
    }
  });
});

describe("an AMS", () => {
  const spool = { hexes: ["#DE4343"], fill: 0.4 };

  it("turns only the spool in use", () => {
    const p = pack({ kind: "ams", slots: [spool, { ...spool, active: true }, null, null] });
    const still = rig(p, [0, 0, 0, 0]).spin;
    const later = rig(p, [0, 2, 0, 0]).spin;
    expect(later[0]).toBe(still[0]);
    expect(later[1]).not.toBe(still[1]);
  });

  it("makes room above for a spool on its way out", () => {
    const top = (lift: number) => rig(pack({ kind: "ams", slots: [{ ...spool, lift }, null, null, null] }), []).box[1][1];
    expect(top(1.5)).toBeCloseTo(top(0) + 1.5);
  });

  it("has its four slots inside a picture of a phone's width", () => {
    const { camera } = rig(pack({ kind: "ams", slots: [null, null, null, null] }), []);
    for (const i of [0, 3]) {
      const x = project(camera, [(i - 1.5) * SLOT, 0, 0], 350, 230).x;
      expect(x).toBeGreaterThan(30);
      expect(x).toBeLessThan(320);
    }
  });
});

describe("a carton and a spool", () => {
  it("lets the spool rise out of the carton", () => {
    const y = (rise: number) => rig(pack({ kind: "box", hexes: [], open: 1, rise }), []).pos[1];
    expect(y(1)).toBeGreaterThan(y(0.5));
    expect(y(0.5)).toBeGreaterThan(y(0));
  });

  it("lifts a spool off its board", () => {
    expect(rig(pack({ kind: "spool", hexes: [], fill: 1, lift: 0.4 }), []).pos).toEqual([0, 0.4, 0]);
  });
});
