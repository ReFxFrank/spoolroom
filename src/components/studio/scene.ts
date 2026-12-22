/**
 * What the 3D studio can show, as plain data. A screen describes a scene, the worker draws it and
 * glides from one to the next (studio.worker.ts). Pure: the server, the page and the worker use it.
 *
 * Units: a spool's flange has radius 1. x runs right, y up, z towards the camera.
 */

/** How the filament takes the light. */
export type Finish = "matte" | "basic" | "silk";

/** Angles in radians. Everything that isn't a color has a default that suits a spool on a shelf. */
export type SpoolScene = {
  kind: "spool";
  /** One hex, several for multi-color filament, none when the color isn't known. */
  hexes: readonly string[];
  finish?: Finish;
  /** Wound filament, 0 (bare core) to 1 (full). */
  fill: number;
  /** A refill: the coil alone, no flanges. */
  bare?: boolean;
  /** Turned around the vertical axis: 0 shows it from the side, PI/2 its round face. */
  yaw?: number;
  pitch?: number;
  zoom?: number;
  /** Height the camera looks at. */
  ty?: number;
  lift?: number;
  /** Rolled around its own axis. */
  spin?: number;
  /** Strength of the shadow it stands in: 0 floats. */
  ground?: number;
};

/** A spool feeding a printer: the strand, the hotend, and a part as tall as the print is done. */
export type PrintScene = {
  kind: "print";
  hexes: readonly string[];
  finish?: Finish;
  fill: number;
  /** Print progress, 0 to 1. */
  pct: number;
  /** 1 while it prints, 0 while it stands still (the hotend lifts off the part). */
  run?: number;
  /** How far the strand has got from the spool to the hotend, 0 to 1. */
  send?: number;
  zoom?: number;
  ty?: number;
  shift?: number;
};

export type AmsSlotScene = {
  hexes: readonly string[];
  finish?: Finish;
  fill: number;
  /** The slot the printer is using: its spool turns. */
  active?: boolean;
  lift?: number;
};

/** An AMS seen from the front, four slots; null = empty. */
export type AmsScene = {
  kind: "ams";
  slots: readonly (AmsSlotScene | null)[];
  pitch?: number;
  zoom?: number;
  ty?: number;
};

/** A filament carton that opens and lets its spool rise. Its label comes as a picture (an ImageBitmap, see protocol.ts). */
export type BoxScene = {
  kind: "box";
  hexes: readonly string[];
  finish?: Finish;
  fill?: number;
  bare?: boolean;
  open: number;
  rise: number;
  spin?: number;
  yaw?: number;
  pitch?: number;
  zoom?: number;
  ty?: number;
  ground?: number;
};

export type Scene = SpoolScene | PrintScene | AmsScene | BoxScene;
export type SceneKind = Scene["kind"];

/** How to get from what is shown to a new scene. */
export type Glide = {
  /** Milliseconds; 0 = at once. */
  ms?: number;
  /** Wait this long first. */
  wait?: number;
  ease?: "out" | "inout" | "linear";
};

/* ------------------------------------------------------------- geometry */

/** Half the width of a spool, and the thickness of a flange (half). */
export const HALF_WIDTH = 0.34;
export const FLANGE = 0.027;
/** The empty core and a full winding. */
export const CORE = 0.44;
export const FULL = 0.905;

/** Radius of the winding for a fill of 0 to 1: the wound area grows with the grams, not the radius. */
export function windRadius(fill: number): number {
  const f = Math.min(1, Math.max(0, fill));
  return Math.sqrt(CORE * CORE + (FULL * FULL - CORE * CORE) * f);
}

/** Wound filament from grams. Unknown remaining counts as full: a guess of "half" would lie. */
export function fillOf(remainingG: number | null | undefined, netG: number | null | undefined): number {
  if (typeof remainingG !== "number" || !Number.isFinite(remainingG)) return 1;
  const net = typeof netG === "number" && netG > 0 ? netG : 1000;
  return Math.min(1, Math.max(0, remainingG / net));
}

export type Vec3 = readonly [number, number, number];
/** yaw, pitch, distance, zoom. */
export type Camera = { cam: readonly [number, number, number, number]; tgt: Vec3 };

export const FRONT = Math.PI / 2;

/** Where a point of the scene lands in a picture of w x h. */
export function project(camera: Camera, p: Vec3, w: number, h: number): { x: number; y: number; depth: number } {
  const [yaw, pitch, dist, zoom] = camera.cam;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const f: Vec3 = [-cy * cp, -sp, -sy * cp];
  const len = Math.hypot(f[2], f[0]);
  const right: Vec3 = [-f[2] / len, 0, f[0] / len];
  const up: Vec3 = [right[1] * f[2] - right[2] * f[1], right[2] * f[0] - right[0] * f[2], right[0] * f[1] - right[1] * f[0]];
  const v: Vec3 = [p[0] - camera.tgt[0] + f[0] * dist, p[1] - camera.tgt[1] + f[1] * dist, p[2] - camera.tgt[2] + f[2] * dist];
  const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const depth = dot(v, f);
  return { x: w / 2 + (dot(v, right) / depth) * zoom * h, y: h / 2 - (dot(v, up) / depth) * zoom * h, depth };
}

/** A point given in a turned object's own axes, in the scene's. */
export function turned(p: Vec3, yaw: number, pos: Vec3 = [0, 0, 0]): Vec3 {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  return [c * p[0] - s * p[2] + pos[0], p[1] + pos[1], s * p[0] + c * p[2] + pos[2]];
}

/** The pose of a spool on a shelf. The drawn spool (sketch.tsx) uses the same one, so they line up. */
export const SPOOL_POSE = { yaw: 0.6, pitch: 0.2, zoom: 3.3, ty: -0.04, dist: 9 } as const;
export const PRINT_POSE = { zoom: 3.16, ty: 1.42, shift: -0.07 } as const;
export const AMS_POSE = { pitch: 0.34, zoom: 3.5, ty: -0.08, dist: 13 } as const;

/**
 * How a spool on a rack is seen: from its own height at the top of the screen, more and more from
 * above further down. `down`: 0 at the top, 1 at the bottom. The camera moves so that the board's
 * front edge stays exactly on the picture's bottom edge.
 */
export function rackPose(down: number, zoom: number): { pitch: number; ty: number } {
  const pitch = 0.07 + 0.3 * Math.min(1, Math.max(0, down));
  const c = Math.cos(pitch);
  const s = Math.sin(pitch);
  const edge = 1.15;
  const half = 0.5 / zoom;
  return { pitch, ty: (half * (SPOOL_POSE.dist - c * edge) - s * edge) / (c - half * s) - 1.02 };
}

export function spoolCamera(s: { pitch: number; zoom: number; ty: number }): Camera {
  return { cam: [FRONT, s.pitch, SPOOL_POSE.dist, s.zoom], tgt: [0, s.ty, 0] };
}

/* ---------------------------------------------------------------- color */

/** Colors per spool the shader takes; more are cut off. */
export const DYES = 6;
/** Two greys in turn, like the swatch's hatch: can't be taken for a real grey filament. */
const UNKNOWN: readonly string[] = ["#D3D5D5", "#8E9292"];

const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/** "#RRGGBB" to linear light, 0 to 1. */
export function linearRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1, 7), 16);
  return [linear(((n >> 16) & 255) / 255), linear(((n >> 8) & 255) / 255), linear((n & 255) / 255)];
}

const HEX = /^#[0-9a-f]{6}/i;

const SHOWN = { side: [1.023, 0.036], face: [0.556, 0.015], print: [0.85, 0.028] } as const;
const gamma = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

/**
 * A hex the way the studio's light shows it: the drawn pictures use it, so the color doesn't change
 * when the 3D one fades in. Measured from the 3D pictures; "side" is the winding where it is
 * lightest (sketch.tsx darkens it downward), "face" its end, "print" a printed part and the strand.
 * A swatch always shows the hex itself.
 */
export function shownColor(hex: string, part: keyof typeof SHOWN): string {
  const [k, b] = SHOWN[part];
  const two = (v: number) => Math.round(255 * gamma(b + k * Math.min(0.83, Math.max(0.0125, v)))).toString(16).padStart(2, "0");
  return `#${linearRgb(hex).map(two).join("")}`.toUpperCase();
}

/** How many colors (0: not known), then DYES of them in linear light. No real surface is pure black or white: the light needs some room. */
function dyes(hexes: readonly string[]): number[] {
  const known = hexes.filter((h) => HEX.test(h)).slice(0, DYES);
  const list = known.length > 0 ? known : UNKNOWN;
  return [
    known.length,
    ...Array.from({ length: DYES }, (_, i) => linearRgb(list[i % list.length]))
      .flat()
      .map((v) => Math.min(0.83, Math.max(0.0125, v))),
  ];
}

const FINISH: Readonly<Record<Finish, number>> = { matte: 0.1, basic: 0.45, silk: 1 };

/** The finish a filament's name gives away: "PLA Matte", "Silk+", "PETG-CF". */
export function finishFromName(...names: readonly (string | null | undefined)[]): Finish {
  const text = names.filter(Boolean).join(" ").toLowerCase();
  if (/silk|metal|gloss|galaxy|shimmer|sparkle|pearl/.test(text)) return "silk";
  if (/matte|matt\b|wood|marble|stone|aero|foam|\bcf\d*\b|-cf|\bgf\d*\b|-gf|carbon|\btpu|\basa\b/.test(text)) return "matte";
  return "basic";
}

/* ----------------------------------------------------------------- text */

/** The optional numbers of each kind, by name. */
const EXTRAS: Readonly<Record<SceneKind, readonly string[]>> = {
  spool: ["yaw", "pitch", "zoom", "ty", "lift", "spin", "ground"],
  print: ["pct", "run", "send", "zoom", "ty", "shift"],
  ams: ["pitch", "zoom", "ty"],
  box: ["open", "rise", "spin", "yaw", "pitch", "zoom", "ty", "ground"],
};
const NOTHING = "-";

const short = (n: number) => String(Math.round(n * 1000) / 1000);
const colorsText = (hexes: readonly string[]) => hexes.filter((h) => HEX.test(h)).map((h) => h.slice(1, 7).toUpperCase()).join(",") || NOTHING;
const colorsFrom = (text: string) => (text === NOTHING ? [] : text.split(",").map((h) => `#${h}`));

/**
 * A scene in one short line, for an attribute: "spool DE4343 0.41 matte", "print E7C1D5,8EC9E9 0.9
 * basic pct=0.62", "ams DE4343/0.41/matte/1 - - 1F79E5/0.8/basic/0". No color: "-".
 */
export function sceneText(s: Scene): string {
  const out: string[] = [s.kind];
  if (s.kind === "ams") {
    for (let i = 0; i < 4; i++) {
      const q = s.slots[i];
      out.push(q ? [colorsText(q.hexes), short(q.fill), q.finish ?? "basic", q.active ? 1 : 0, ...(q.lift ? [short(q.lift)] : [])].join("/") : NOTHING);
    }
  } else {
    out.push(colorsText(s.hexes), short(s.fill ?? 1), s.finish ?? "basic");
    if ("bare" in s && s.bare) out.push("bare");
  }
  const values = s as unknown as Record<string, number | undefined>;
  for (const key of EXTRAS[s.kind]) if (typeof values[key] === "number") out.push(`${key}=${short(values[key])}`);
  return out.join(" ");
}

const isFinish = (text: string | undefined): text is Finish => text === "matte" || text === "basic" || text === "silk";

/** The scene back from its text; null when it isn't one. */
export function sceneFrom(text: string): Scene | null {
  const [kind, ...rest] = text.trim().split(/\s+/);
  if (kind !== "spool" && kind !== "print" && kind !== "ams" && kind !== "box") return null;
  const extras: Record<string, number> = {};
  const words: string[] = [];
  for (const word of rest) {
    const [key, value] = word.split("=");
    if (value === undefined) words.push(word);
    else if (EXTRAS[kind].includes(key) && Number.isFinite(Number(value))) extras[key] = Number(value);
  }
  if (kind === "ams") {
    const slots = [0, 1, 2, 3].map((i): AmsSlotScene | null => {
      const [colors, fill, finish, active, lift] = (words[i] ?? NOTHING).split("/");
      if (fill === undefined) return null;
      return { hexes: colorsFrom(colors), fill: Number(fill) || 0, finish: isFinish(finish) ? finish : "basic", active: active === "1", ...(lift ? { lift: Number(lift) || 0 } : {}) };
    });
    return { kind, slots, ...extras };
  }
  const base = { hexes: colorsFrom(words[0] ?? NOTHING), fill: Number(words[1] ?? 1) || 0, finish: isFinish(words[2]) ? words[2] : ("basic" as const) };
  if (kind === "print") return { kind, ...base, pct: 0, ...extras };
  const bare = words.includes("bare") ? { bare: true } : {};
  return kind === "box" ? { kind, ...base, ...bare, open: 0, rise: 0, ...extras } : { kind, ...base, ...bare, ...extras };
}

/* ---------------------------------------------------------------- packs */

/**
 * A scene as numbers in a fixed order, so going from one to another is one loop, whatever changed
 * (weight, color, angle). The worker only ever sees these.
 */
export type Pack = { kind: SceneKind; n: number[] };

/** Fields per kind, colors last: how many, then DYES x 3 numbers. */
export const SPOOL = { fill: 0, finish: 1, bare: 2, yaw: 3, pitch: 4, zoom: 5, ty: 6, lift: 7, spin: 8, ground: 9, tones: 10, dyes: 11 } as const;
export const PRINT = { fill: 0, finish: 1, pct: 2, run: 3, send: 4, zoom: 5, ty: 6, shift: 7, tones: 8, dyes: 9 } as const;
export const BOX = { fill: 0, finish: 1, bare: 2, open: 3, rise: 4, spin: 5, yaw: 6, pitch: 7, zoom: 8, ty: 9, ground: 10, tones: 11, dyes: 12 } as const;
/** Four slots after the camera, each `size` numbers long. */
export const AMS = { pitch: 0, zoom: 1, ty: 2, slots: 3, on: 0, fill: 1, finish: 2, lift: 3, active: 4, tones: 5, dyes: 6, size: 6 + DYES * 3 } as const;
/** How high a spool goes when it leaves its slot, or comes from. */
export const AMS_OUT = 2.1;

export function pack(s: Scene): Pack {
  switch (s.kind) {
    case "spool":
      return {
        kind: "spool",
        n: [
          s.fill,
          FINISH[s.finish ?? "basic"],
          s.bare ? 1 : 0,
          s.yaw ?? SPOOL_POSE.yaw,
          s.pitch ?? SPOOL_POSE.pitch,
          s.zoom ?? SPOOL_POSE.zoom,
          s.ty ?? SPOOL_POSE.ty,
          s.lift ?? 0,
          s.spin ?? 0,
          s.ground ?? 1,
          ...dyes(s.hexes),
        ],
      };
    case "print":
      return {
        kind: "print",
        n: [s.fill, FINISH[s.finish ?? "basic"], s.pct, s.run ?? 1, s.send ?? 1, s.zoom ?? PRINT_POSE.zoom, s.ty ?? PRINT_POSE.ty, s.shift ?? PRINT_POSE.shift, ...dyes(s.hexes)],
      };
    case "box":
      return {
        kind: "box",
        n: [
          s.fill ?? 1,
          FINISH[s.finish ?? "basic"],
          s.bare ? 1 : 0,
          s.open,
          s.rise,
          s.spin ?? 0,
          s.yaw ?? 0.95,
          s.pitch ?? 0.26,
          s.zoom ?? 3.6,
          s.ty ?? 0.1,
          s.ground ?? 1,
          ...dyes(s.hexes),
        ],
      };
    case "ams":
      return {
        kind: "ams",
        n: [
          s.pitch ?? AMS_POSE.pitch,
          s.zoom ?? AMS_POSE.zoom,
          s.ty ?? AMS_POSE.ty,
          ...[0, 1, 2, 3].flatMap((i) => {
            const q = s.slots[i];
            return q ? [1, q.fill, FINISH[q.finish ?? "basic"], q.lift ?? 0, q.active ? 1 : 0, ...dyes(q.hexes)] : [0, 0, 0, 0, 0, ...dyes([])];
          }),
        ],
      };
  }
}

/** Part of the way from a to b (k 0 to 1). A different kind of scene can't be glided to: b at once. */
export function mix(a: Pack, b: Pack, k: number): Pack {
  if (k >= 1 || a.kind !== b.kind || a.n.length !== b.n.length) return b;
  if (k <= 0) return a;
  const n = b.n.map((to, i) => a.n[i] + (to - a.n[i]) * k);
  // Flanges are there or they aren't, and there are no two and a half colors.
  const whole = { spool: [SPOOL.bare, SPOOL.tones], print: [PRINT.tones], box: [BOX.bare, BOX.tones], ams: [0, 1, 2, 3].map((i) => AMS.slots + i * AMS.size + AMS.tones) }[b.kind];
  for (const at of whole) n[at] = b.n[at];
  if (b.kind === "ams") {
    for (let i = 0; i < 4; i++) {
      const at = AMS.slots + i * AMS.size;
      const was = a.n[at + AMS.on] > 0;
      const is = b.n[at + AMS.on] > 0;
      if (was === is) continue;
      // A spool that comes drops in from above as itself; one that goes is lifted out.
      const from = is ? b.n : a.n;
      for (let j = 0; j < AMS.size; j++) n[at + j] = from[at + j];
      n[at + AMS.on] = 1;
      n[at + AMS.lift] = AMS_OUT * (is ? 1 - k : k);
      n[at + AMS.active] = 0;
    }
  }
  return { kind: b.kind, n };
}
