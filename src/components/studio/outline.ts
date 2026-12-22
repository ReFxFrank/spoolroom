/**
 * The studio's shapes as SVG paths, seen by the same camera as the 3D (scene.ts, rig.ts): the drawn
 * pictures (sketch.tsx) are made of these, so 3D lands exactly on top of them. Pure.
 *
 * Picture units: the picture is 100 high and 0,0 is its middle, y down.
 */
import { FLANGE, HALF_WIDTH, turned, type Camera, type Vec3 } from "./scene";

export type Pt = readonly [number, number];
/** Where a spool stands: turned around the vertical axis, then moved. */
export type Place = { yaw: number; pos: Vec3 };

/** Inside of a flange, along the axis; the hole through the middle. */
export const INNER = HALF_WIDTH - 2 * FLANGE;
export const BORE = 0.27;
/** The three windows of a flange: middle radius, half width, half length (radians). */
export const WINDOW = { r: 0.675, half: 0.15, arc: 0.62 } as const;

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** A camera's place and directions. */
export type Eye = { at: Vec3; f: Vec3; right: Vec3; up: Vec3; k: number };

export function eyeOf(camera: Camera): Eye {
  const [yaw, pitch, dist, zoom] = camera.cam;
  const f: Vec3 = [-Math.cos(yaw) * Math.cos(pitch), -Math.sin(pitch), -Math.sin(yaw) * Math.cos(pitch)];
  const len = Math.hypot(f[2], f[0]);
  const right: Vec3 = [-f[2] / len, 0, f[0] / len];
  return { at: [camera.tgt[0] - f[0] * dist, camera.tgt[1] - f[1] * dist, camera.tgt[2] - f[2] * dist], f, right, up: cross(right, f), k: zoom * 100 };
}

const from = (e: Eye, p: Vec3): Vec3 => [p[0] - e.at[0], p[1] - e.at[1], p[2] - e.at[2]];

/** Where a point lands in the picture. */
export function spot(e: Eye, p: Vec3): Pt {
  const v = from(e, p);
  const s = e.k / dot(v, e.f);
  return [dot(v, e.right) * s, -dot(v, e.up) * s];
}

/** Picture units per scene unit at a point. */
export const scaleAt = (e: Eye, p: Vec3): number => e.k / dot(from(e, p), e.f);

const num = (n: number) => String(Math.round(n * 10) / 10 + 0);
/** A point in path data. */
export const pt = (p: Pt) => `${num(p[0])} ${num(p[1])}`;

export type Ellipse = { cx: number; cy: number; rx: number; ry: number; deg: number };

/** A circle of radius r around a spool's axis at x. In perspective that is still exactly an ellipse. */
export function ellipse(e: Eye, x: number, r: number, place: Place): Ellipse {
  const rel = from(e, turned([x, 0, 0], place.yaw, place.pos));
  const u = turned([0, r, 0], place.yaw);
  const v = turned([0, 0, r], place.yaw);
  const row = (a: Vec3, s: number): Vec3 => [s * dot(u, a) * e.k, s * dot(v, a) * e.k, s * dot(rel, a) * e.k];
  const X = row(e.right, 1);
  const Y = row(e.up, -1);
  const Z: Vec3 = [dot(u, e.f), dot(v, e.f), dot(rel, e.f)];
  // The circle's own conic, x² + y² = 1, carried into the picture.
  const inv = [cross(Y, Z), cross(Z, X), cross(X, Y)] as const;
  const q = (i: 0 | 1 | 2, j: 0 | 1 | 2) => inv[i][0] * inv[j][0] + inv[i][1] * inv[j][1] - inv[i][2] * inv[j][2];
  const [a, b, d, m, n] = [q(0, 0), q(0, 1), q(1, 1), q(0, 2), q(1, 2)];
  const det = a * d - b * b;
  const cx = (b * n - d * m) / det;
  const cy = (b * m - a * n) / det;
  const g = -(q(2, 2) + m * cx + n * cy);
  const mid = (a + d) / 2;
  const s = Math.hypot((a - d) / 2, b);
  return { cx, cy, rx: Math.sqrt(g / (mid - s)), ry: Math.sqrt(g / (mid + s)), deg: (Math.atan2(mid - s - a, b) * 180) / Math.PI };
}

/** That circle as a closed path (as a hole with fill-rule evenodd, too). */
export function disc(e: Eye, x: number, r: number, place: Place): string {
  const o = ellipse(e, x, r, place);
  const a = (o.deg * Math.PI) / 180;
  const d: Pt = [o.rx * Math.cos(a), o.rx * Math.sin(a)];
  const half = (s: number) => `A${num(o.rx)} ${num(o.ry)} ${num(o.deg)} 1 0 ${pt([o.cx + s * d[0], o.cy + s * d[1]])}`;
  return `M${pt([o.cx + d[0], o.cy + d[1]])}${half(-1)}${half(1)}Z`;
}

/** The end of a spool that faces the camera: 1 or -1 along its axis. */
export function nearEnd(e: Eye, place: Place): 1 | -1 {
  const [x, , z] = [e.at[0] - place.pos[0], 0, e.at[2] - place.pos[2]];
  return Math.cos(place.yaw) * x + Math.sin(place.yaw) * z > 0 ? 1 : -1;
}

/** Outline of a tube of radius r around a spool's axis, from x0 to x1: a winding, or a flange's rim. */
export function tube(e: Eye, x0: number, x1: number, r: number, place: Place): string {
  const c = Math.cos(place.yaw);
  const s = Math.sin(place.yaw);
  const x = e.at[0] - place.pos[0];
  const z = e.at[2] - place.pos[2];
  // The camera as the spool sees it.
  const own: Vec3 = [c * x + s * z, e.at[1] - place.pos[1], -s * x + c * z];
  const near = own[0] > 0 ? Math.max(x0, x1) : Math.min(x0, x1);
  const far = x0 + x1 - near;
  const middle = Math.atan2(own[2], own[1]);
  const side = Math.acos(Math.min(1, r / Math.hypot(own[1], own[2])));
  const on = (at: number, a: number) => spot(e, turned([at, r * Math.cos(a), r * Math.sin(a)], place.yaw, place.pos));
  // Two arcs, each less than half a turn.
  const arcs = (at: number, a: Pt, half: Pt, b: Pt) => {
    const o = ellipse(e, at, r, place);
    const sweep = (half[0] - a[0]) * (b[1] - half[1]) - (half[1] - a[1]) * (b[0] - half[0]) > 0 ? 1 : 0;
    const to = (p: Pt) => `A${num(o.rx)} ${num(o.ry)} ${num(o.deg)} 0 ${sweep} ${pt(p)}`;
    return to(half) + to(b);
  };
  const [f0, f1, f2] = [on(far, middle + side), on(far, middle), on(far, middle - side)];
  const [n0, n1, n2] = [on(near, middle - side), on(near, middle + Math.PI), on(near, middle + side)];
  return `M${pt(f0)}${arcs(far, f0, f1, f2)}L${pt(n0)}${arcs(near, n0, n1, n2)}Z`;
}

/** A flange's three windows. */
export function windows(e: Eye, x: number, spin: number, place: Place): string {
  const { r, half, arc } = WINDOW;
  const corner = (radius: number, a: number) => spot(e, turned([x, radius * Math.cos(a), radius * Math.sin(a)], place.yaw, place.pos));
  let d = "";
  for (let k = 0; k < 3; k++) {
    const m = (k * 2 * Math.PI) / 3 - spin;
    const pts: Pt[] = [];
    const side = (radius: number, a: number, b: number) => {
      for (let i = 0; i <= 6; i++) pts.push(corner(radius, m + a + ((b - a) * i) / 6));
    };
    // The round end around the middle line, from the outer edge in.
    const cap = (dir: 1 | -1) => {
      const g = m + dir * arc;
      for (let i = 1; i < 4; i++) {
        const u = (Math.PI * i) / 4;
        const out = dir * Math.cos(u) * half;
        const on = dir * Math.sin(u) * half;
        const y = (r + out) * Math.cos(g) - on * Math.sin(g);
        const z = (r + out) * Math.sin(g) + on * Math.cos(g);
        pts.push(spot(e, turned([x, y, z], place.yaw, place.pos)));
      }
    };
    side(r + half, -arc, arc);
    cap(1);
    side(r - half, arc, -arc);
    cap(-1);
    d += line(pts);
  }
  return d;
}

/** Points joined up and closed. */
export const line = (pts: readonly Pt[]): string => `M${pts.map(pt).join("L")}Z`;

/** The outline around a set of points. */
export function hull(pts: readonly Pt[]): Pt[] {
  const sorted = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (list: readonly Pt[]) => {
    const out: Pt[] = [];
    for (const p of list) {
      while (out.length > 1) {
        const [a, b] = [out[out.length - 2], out[out.length - 1]];
        if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break;
        out.pop();
      }
      out.push(p);
    }
    return out.slice(0, -1);
  };
  return [...half(sorted), ...half(sorted.reverse())];
}

/** Lines across a convex shape, `step` apart and at an angle, one of them through 0,0: a print's infill. */
export function chords(shape: readonly Pt[], angle: number, step: number): (readonly [Pt, Pt])[] {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  // Along the lines, and across them.
  const own = shape.map(([x, y]): Pt => [x * c + y * s, y * c - x * s]);
  const across = own.map((p) => p[1]);
  const out: (readonly [Pt, Pt])[] = [];
  for (let k = Math.ceil(Math.min(...across) / step); k * step < Math.max(...across); k++) {
    const v = k * step;
    const ends: Pt[] = [];
    own.forEach(([u0, v0], i) => {
      const [u1, v1] = own[(i + 1) % own.length];
      if (v0 < v === v1 < v) return;
      const u = u0 + ((u1 - u0) * (v - v0)) / (v1 - v0);
      ends.push([u * c - v * s, u * s + v * c]);
    });
    if (ends.length === 2) out.push([ends[0], ends[1]]);
  }
  return out;
}

/** A rounded rectangle, w and h being half its size, `n` points per corner. */
export function rounded(w: number, h: number, r: number, n = 4): Pt[] {
  const out: Pt[] = [];
  for (let q = 0; q < 4; q++) {
    for (let j = 0; j <= n; j++) {
      const a = ((q + j / n) * Math.PI) / 2;
      out.push([(q === 0 || q === 3 ? 1 : -1) * (w - r) + r * Math.cos(a), (q < 2 ? 1 : -1) * (h - r) + r * Math.sin(a)]);
    }
  }
  return out;
}


