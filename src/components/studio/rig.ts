/**
 * Where everything in a scene stands at a given moment: the camera, the spool, the hotend, the
 * strand between them. Pure and shared: the 3D renderer draws from it, and the drawn pictures
 * (sketch.tsx) project the same points, so both show the same view.
 */
import { AMS, AMS_POSE, BOX, FRONT, PRINT, SPOOL, spoolCamera, windRadius, type Camera, type Pack, type Vec3 } from "./scene";

export type Rig = {
  camera: Camera;
  /** The (first) spool's middle, and how far it is turned around the vertical axis. */
  pos: Vec3;
  yaw: number;
  /** The space the scene fills; its floor is where the shadow falls. */
  box: readonly [Vec3, Vec3];
  /** Rolled around its own axis, per spool. */
  spin: readonly number[];
};

export type PrintRig = Rig & {
  /** Height of the part so far. */
  height: number;
  nozzle: Vec3;
  /** The strand from the spool to the hotend: the curve's four points, and points along it, x y z in a row. */
  bend: readonly [Vec3, Vec3, Vec3, Vec3];
  strand: number[];
};

/** Points of the strand; the shader takes exactly this many. */
export const STRAND_POINTS = 44;
/** Its radius: thicker than real filament would be next to a spool, or it couldn't be seen. */
export const STRAND = 0.026;
/** Seconds into a print that show it in full swing: where it stands when nothing may move, and where it starts from. */
export const STILL_CLOCK = 5.2;

/** The part on the bed: a rounded block, `half` wide each way, `height` tall when the print is done. */
export const PART = { x: -1, z: 0.25, turn: 0.5, half: 0.62, corner: 0.2, height: 1.42 } as const;
const PRINT_YAW = 0.62;
const PRINT_SPOOL: Vec3 = [1.14, 1, -0.2];

/** Distance between two slots of an AMS. */
export const SLOT = 0.8;

function curve([p0, p1, p2, p3]: PrintRig["bend"]): number[] {
  const out: number[] = [];
  for (let i = 0; i < STRAND_POINTS; i++) {
    const t = i / (STRAND_POINTS - 1);
    const m = 1 - t;
    for (let k = 0; k < 3; k++) out.push(m * m * m * p0[k] + 3 * m * m * t * p1[k] + 3 * m * t * t * p2[k] + t * t * t * p3[k]);
  }
  return out;
}

/** Back and forth between -1 and 1, one way per unit. */
const zigzag = (x: number) => Math.abs((((x % 2) + 2) % 2) - 1) * 2 - 1;

/** `clock`: seconds the printer has been seen printing (it stands still while the print does). */
export function printRig(p: { fill: number; pct: number; run: number; zoom: number; ty: number; shift: number }, clock: number): PrintRig {
  const height = Math.max(0.035, PART.height * Math.min(1, Math.max(0, p.pct)));
  const c = Math.cos(PART.turn);
  const s = Math.sin(PART.turn);
  // The nozzle runs lines across the part and slowly works its way over it.
  const u = 0.44 * Math.sin((zigzag(clock * 0.55) * Math.PI) / 2) * p.run;
  const v = 0.42 * zigzag(clock * 0.047 + 0.3) * p.run + 0.05 * (1 - p.run);
  const nozzle: Vec3 = [PART.x + c * u - s * v, height + 0.004 + (1 - p.run) * 0.22, PART.z + s * u + c * v];
  // The strand leaves the top of the winding and drops into the hotend from above.
  const out: Vec3 = [-Math.sin(PRINT_YAW), 0, Math.cos(PRINT_YAW)];
  const top: Vec3 = [PRINT_SPOOL[0] + out[0] * 0.08, PRINT_SPOOL[1] + windRadius(p.fill) + 0.012, PRINT_SPOOL[2] + out[2] * 0.08];
  const bend: PrintRig["bend"] = [
    top,
    [top[0] + out[0] * 1.35, top[1] + 0.34, top[2] + out[2] * 0.75],
    [nozzle[0] + 0.04, nozzle[1] + 2.1, nozzle[2]],
    [nozzle[0], nozzle[1] + 1.12, nozzle[2]],
  ];
  return {
    camera: { cam: [FRONT + 0.02, 0.21, 14, p.zoom], tgt: [0.05 + p.shift, p.ty, 0] },
    pos: PRINT_SPOOL,
    yaw: PRINT_YAW,
    box: [
      [-2.35, -0.06, -1.5],
      [2.35, Math.max(2.1, nozzle[1] + 1.2), 1.75],
    ],
    spin: [-(clock * 0.32 + 0.1 * Math.sin(clock * 1.3))],
    height,
    nozzle,
    bend,
    strand: curve(bend),
  };
}

/** How far a carton's spool rises when it is all the way out. */
const RISE = 2.32;

/** `clocks`: seconds of movement so far, one per spool (see Stage). */
export function rig(p: Pack, clocks: readonly number[]): Rig | PrintRig {
  const n = p.n;
  switch (p.kind) {
    case "spool": {
      const lift = n[SPOOL.lift];
      return {
        camera: spoolCamera({ pitch: n[SPOOL.pitch], zoom: n[SPOOL.zoom], ty: n[SPOOL.ty] }),
        pos: [0, lift, 0],
        yaw: n[SPOOL.yaw],
        box: [
          [-1.05, -1.02, -1.05],
          [1.05, 1.02 + lift, 1.05],
        ],
        spin: [n[SPOOL.spin]],
      };
    }
    case "print":
      return printRig(
        { fill: n[PRINT.fill], pct: n[PRINT.pct], run: n[PRINT.run], zoom: n[PRINT.zoom], ty: n[PRINT.ty], shift: n[PRINT.shift] },
        clocks[0] ?? 0,
      );
    case "ams": {
      const lifts = [0, 1, 2, 3].map((i) => n[AMS.slots + i * AMS.size + AMS.lift]);
      return {
        camera: { cam: [FRONT, n[AMS.pitch], AMS_POSE.dist, n[AMS.zoom]], tgt: [0, n[AMS.ty], 0] },
        pos: [0, 0, 0],
        yaw: 0,
        box: [
          [-1.9, -1.2, -1.3],
          [1.9, 1.1 + Math.max(0, ...lifts), 1.3],
        ],
        // Each spool sits a little differently; only the one in use turns.
        spin: [0, 1, 2, 3].map((i) => i * 0.7 - (clocks[i] ?? 0) * 0.9),
      };
    }
    case "box": {
      const up = n[BOX.rise] * RISE;
      return {
        camera: { cam: [FRONT, n[BOX.pitch], 12, n[BOX.zoom]], tgt: [0, n[BOX.ty], 0] },
        pos: [0, up - 0.07, 0],
        yaw: n[BOX.yaw],
        box: [
          [-1.55, -1.1, -1.55],
          [1.55, 1.56 + up, 1.55],
        ],
        spin: [n[BOX.spin]],
      };
    }
  }
}
