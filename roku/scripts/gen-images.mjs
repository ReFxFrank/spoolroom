#!/usr/bin/env node
/**
 * Generates the Roku channel's images with zero dependencies (node:zlib for PNG).
 *
 *   npm run images
 *
 * Output (committed, regenerate only when the mark changes), all in src/images/:
 *   channel-poster_fhd.png   540x405   manifest mm_icon_focus_fhd (home screen tile)
 *   channel-poster_hd.png    290x218   manifest mm_icon_focus_hd
 *   channel-poster_sd.png    246x140   manifest mm_icon_focus_sd
 *   splash_fhd.png          1920x1080  manifest splash_screen_fhd
 *   splash_hd.png           1280x720   manifest splash_screen_hd
 *   mark-60.png / mark-132.png         the mark alone on transparent (header, pairing screen)
 *
 * The mark is SPOOLROOM's (same geometry as scripts/gen-icons.mjs and
 * src/components/brand-mark.tsx in the web app): a spool seen head-on, cream
 * flange rim, hot-end orange wound band with a strand leaving to the right,
 * cream hub with a bore. The wordmark is drawn from strokes (no font files),
 * so the posters need nothing but this script. Flat fills only.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "src", "images");

const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const C = {
  canvas: hex("#0f0f11"), // the channel's dark canvas (web app dark --canvas)
  tile: hex("#18181b"),
  wound: hex("#ec5f1c"),
  mark: hex("#fafaf9"),
};

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const cover = (dPx) => clamp01(0.5 - dPx);

function over(px, rgb, a) {
  if (a <= 0) return;
  const outA = a + px[3] * (1 - a);
  if (outA <= 0) return;
  for (let i = 0; i < 3; i++) px[i] = (rgb[i] * a + px[i] * px[3] * (1 - a)) / outA;
  px[3] = outA;
}

// ------------------------------------------------------------------ SDFs ---
const sdCircle = (x, y, cx, cy, r) => Math.hypot(x - cx, y - cy) - r;
function sdSegment(x, y, ax, ay, bx, by, r) {
  const pax = x - ax;
  const pay = y - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const h = clamp01((pax * bax + pay * bay) / (bax * bax + bay * bay));
  return Math.hypot(pax - bax * h, pay - bay * h) - r;
}
/** Stroke along a circular arc from angle a0 to a1 (radians, y down, clockwise positive). */
function sdArc(x, y, cx, cy, rad, a0, a1, halfWidth) {
  let a = Math.atan2(y - cy, x - cx);
  // normalise a into [a0, a0 + 2pi)
  while (a < a0) a += Math.PI * 2;
  while (a >= a0 + Math.PI * 2) a -= Math.PI * 2;
  if (a <= a1) return Math.abs(Math.hypot(x - cx, y - cy) - rad) - halfWidth;
  const e0 = Math.hypot(x - (cx + rad * Math.cos(a0)), y - (cy + rad * Math.sin(a0)));
  const e1 = Math.hypot(x - (cx + rad * Math.cos(a1)), y - (cy + rad * Math.sin(a1)));
  return Math.min(e0, e1) - halfWidth;
}

/** Signed distance (px) to the SPOOLROOM mark centred on (cx, cy) with outer radius s. Returns per-layer distances. */
function markLayers(x, y, cx0, cy, s) {
  const cx = cx0 - s * 0.08; // the strand leaves right, so the spool sits a little left
  const ring = (ro, ri) => Math.max(sdCircle(x, y, cx, cy, ro), -sdCircle(x, y, cx, cy, ri));
  const sy = cy - s * 0.7;
  return [
    [C.mark, ring(s, s * 0.86)],
    [C.wound, ring(s * 0.78, s * 0.44)],
    [C.wound, sdSegment(x, y, cx, sy, cx + s * 1.12, sy, s * 0.08)],
    [C.mark, ring(s * 0.37, s * 0.16)],
  ];
}

// ------------------------------------------------------------- wordmark ---
/**
 * Geometric stroke letters for "SPOOLROOM". Each letter is a list of strokes in
 * a unit box (0..w by 0..1, y down); the renderer scales by the cap height.
 */
const HALF_PI = Math.PI / 2;
function letterStrokes(ch) {
  const t = 0.075; // half stroke width in cap-height units
  switch (ch) {
    case "O":
      return { w: 0.78, t, strokes: [{ kind: "stadium", x0: 0, y0: 0, x1: 0.78, y1: 1 }] };
    case "P":
      return {
        w: 0.62,
        t,
        strokes: [
          { kind: "seg", ax: 0, ay: 0, bx: 0, by: 1 },
          { kind: "seg", ax: 0, ay: 0, bx: 0.36, by: 0 },
          { kind: "seg", ax: 0, ay: 0.54, bx: 0.36, by: 0.54 },
          { kind: "arc", cx: 0.36, cy: 0.27, r: 0.27, a0: -HALF_PI, a1: HALF_PI },
        ],
      };
    case "R":
      return {
        w: 0.66,
        t,
        strokes: [
          { kind: "seg", ax: 0, ay: 0, bx: 0, by: 1 },
          { kind: "seg", ax: 0, ay: 0, bx: 0.38, by: 0 },
          { kind: "seg", ax: 0, ay: 0.54, bx: 0.38, by: 0.54 },
          { kind: "arc", cx: 0.38, cy: 0.27, r: 0.27, a0: -HALF_PI, a1: HALF_PI },
          { kind: "seg", ax: 0.3, ay: 0.54, bx: 0.66, by: 1 },
        ],
      };
    case "L":
      return {
        w: 0.52,
        t,
        strokes: [
          { kind: "seg", ax: 0, ay: 0, bx: 0, by: 1 },
          { kind: "seg", ax: 0, ay: 1, bx: 0.52, by: 1 },
        ],
      };
    case "M":
      return {
        w: 0.86,
        t,
        strokes: [
          { kind: "seg", ax: 0, ay: 1, bx: 0, by: 0 },
          { kind: "seg", ax: 0, ay: 0, bx: 0.43, by: 0.62 },
          { kind: "seg", ax: 0.43, ay: 0.62, bx: 0.86, by: 0 },
          { kind: "seg", ax: 0.86, ay: 0, bx: 0.86, by: 1 },
        ],
      };
    case "S": {
      // Two stacked half-loops joined by straight runs.
      const r = 0.25;
      return {
        w: 0.62,
        t,
        strokes: [
          { kind: "seg", ax: 0.25, ay: 0, bx: 0.62, by: 0 },
          { kind: "arc", cx: 0.25, cy: r, r, a0: HALF_PI, a1: HALF_PI * 3 },
          { kind: "seg", ax: 0.25, ay: 0.5, bx: 0.37, by: 0.5 },
          { kind: "arc", cx: 0.37, cy: 0.5 + r, r, a0: -HALF_PI, a1: HALF_PI },
          { kind: "seg", ax: 0, ay: 1, bx: 0.37, by: 1 },
        ],
      };
    }
    default:
      throw new Error(`no glyph for ${ch}`);
  }
}

function layoutWord(word, capH, tracking) {
  const glyphs = [...word].map(letterStrokes);
  let x = 0;
  const placed = glyphs.map((g) => {
    const at = x;
    x += (g.w + tracking) * capH;
    return { g, at };
  });
  const width = x - tracking * capH;
  return { placed, width };
}

/** Signed distance (px) from (x, y) to the word laid out with its top-left at (ox, oy). */
function sdWord(x, y, layout, ox, oy, capH) {
  let d = Infinity;
  for (const { g, at } of layout.placed) {
    const lx = (x - ox - at) / capH;
    const ly = (y - oy) / capH;
    if (lx < -0.3 || lx > g.w + 0.3) continue;
    for (const s of g.strokes) {
      let sd;
      if (s.kind === "seg") sd = sdSegment(lx, ly, s.ax, s.ay, s.bx, s.by, g.t);
      else if (s.kind === "arc") sd = sdArc(lx, ly, s.cx, s.cy, s.r, s.a0, s.a1, g.t);
      else {
        // stadium outline: vertical capsule ring
        const cx = (s.x0 + s.x1) / 2;
        const hw = (s.x1 - s.x0) / 2;
        const top = s.y0 + hw;
        const bot = s.y1 - hw;
        const core = sdSegment(lx, ly, cx, top, cx, bot, hw);
        sd = Math.abs(core) - g.t;
      }
      d = Math.min(d, sd);
    }
  }
  return d * capH;
}

// ---------------------------------------------------------------- render ---
/**
 * @param {number} w
 * @param {number} h
 * @param {{ bg: number[] | null, mark?: { cx: number, cy: number, r: number }, word?: { capH: number, cy: number } }} spec
 */
function render(w, h, spec) {
  const out = new Uint8Array(w * h * 4);
  const px = [0, 0, 0, 0];
  const word = spec.word ? layoutWord("SPOOLROOM", spec.word.capH, 0.22) : null;
  const wordX = word ? (w - word.width) / 2 : 0;
  const wordY = spec.word ? spec.word.cy - spec.word.capH / 2 : 0;
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const x = i + 0.5;
      const y = j + 0.5;
      px[0] = px[1] = px[2] = px[3] = 0;
      if (spec.bg) over(px, spec.bg, 1);
      if (spec.mark) {
        const { cx, cy, r } = spec.mark;
        if (Math.abs(x - cx) < r * 1.3 && Math.abs(y - cy) < r * 1.1) {
          for (const [rgb, d] of markLayers(x, y, cx, cy, r)) over(px, rgb, cover(d));
        }
      }
      if (word && Math.abs(y - spec.word.cy) < spec.word.capH) {
        over(px, C.mark, cover(sdWord(x, y, word, wordX, wordY, spec.word.capH)));
      }
      const o = (j * w + i) * 4;
      out[o] = Math.round(px[0]);
      out[o + 1] = Math.round(px[1]);
      out[o + 2] = Math.round(px[2]);
      out[o + 3] = Math.round(px[3] * 255);
    }
  }
  return out;
}

// ------------------------------------------------------------------- PNG ---
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodePng(w, h, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// ------------------------------------------------------------------ main ---
function write(name, w, h, spec) {
  mkdirSync(OUT, { recursive: true });
  const buf = encodePng(w, h, render(w, h, spec));
  writeFileSync(path.join(OUT, name), buf);
  console.log(`wrote src/images/${name} (${w}x${h}, ${buf.length} bytes)`);
}

/** Poster: mark above the wordmark on the charcoal tile. */
function poster(name, w, h) {
  const r = h * 0.25;
  const capH = Math.max(8, Math.round(h * 0.105));
  write(name, w, h, { bg: C.tile, mark: { cx: w / 2, cy: h * 0.4, r }, word: { capH, cy: h * 0.8 } });
}
/** Splash: same arrangement, centred on the channel canvas colour (manifest splash_color). */
function splash(name, w, h) {
  write(name, w, h, { bg: C.canvas, mark: { cx: w / 2, cy: h * 0.43, r: h * 0.12 }, word: { capH: Math.round(h * 0.055), cy: h * 0.64 } });
}

poster("channel-poster_fhd.png", 540, 405);
poster("channel-poster_hd.png", 290, 218);
poster("channel-poster_sd.png", 246, 140);
splash("splash_fhd.png", 1920, 1080);
splash("splash_hd.png", 1280, 720);
write("mark-60.png", 60, 60, { bg: null, mark: { cx: 30 + 60 * 0.03, cy: 30, r: 60 * 0.38 } });
write("mark-132.png", 132, 132, { bg: null, mark: { cx: 66 + 132 * 0.03, cy: 66, r: 132 * 0.38 } });
