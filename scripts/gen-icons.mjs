#!/usr/bin/env node
/**
 * Generates SPOOLROOM's PWA icons, apple-touch-icon and favicon with zero
 * dependencies (node:zlib for PNG compression).
 *
 *   node scripts/gen-icons.mjs
 *
 * Output (committed, regenerate only when the mark changes):
 *   public/icons/icon-192.png          purpose "any"  (rounded tile, transparent corners)
 *   public/icons/icon-512.png          purpose "any"
 *   public/icons/maskable-512.png      purpose "maskable" (full bleed, mark inside 80% safe zone)
 *   public/apple-touch-icon.png        180x180 full bleed (iOS applies its own mask)
 *   src/app/favicon.ico                16/32/48 PNG-in-ICO
 *
 * The mark matches src/components/brand-mark.tsx: a spool seen head-on on a
 * flat charcoal tile (the app's dark canvas): a thin cream flange rim, the
 * wound filament band in hot-end orange, and a cream hub with a bore, with
 * clear gaps between them. No tail, so it can't read as a "Q". Flat fills only.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// ---------------------------------------------------------------- colors ---
const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const C = {
  tile: hex("#18181b"), // charcoal (text / dark canvas family)
  wound: hex("#ec5f1c"), // hot-end orange, vivid enough to read on charcoal
  mark: hex("#fafaf9"), // cream
};

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Source-over composite of an RGB color with coverage `a` onto an RGBA pixel. */
function over(px, rgb, a) {
  if (a <= 0) return;
  const outA = a + px[3] * (1 - a);
  if (outA <= 0) return;
  for (let i = 0; i < 3; i++) px[i] = (rgb[i] * a + px[i] * px[3] * (1 - a)) / outA;
  px[3] = outA;
}

// ------------------------------------------------------------------ SDFs ---
const sdCircle = (x, y, cx, cy, r) => Math.hypot(x - cx, y - cy) - r;
function sdRoundRect(x, y, cx, cy, hw, hh, r) {
  const qx = Math.abs(x - cx) - hw + r;
  const qy = Math.abs(y - cy) - hh + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}
function sdSegment(x, y, ax, ay, bx, by, r) {
  const pax = x - ax;
  const pay = y - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const h = clamp01((pax * bax + pay * bay) / (bax * bax + bay * bay));
  return Math.hypot(pax - bax * h, pay - bay * h) - r;
}
/** Anti-aliased coverage from a signed distance measured in pixels. */
const cover = (dPx) => clamp01(0.5 - dPx);

// ---------------------------------------------------------------- render ---
/**
 * @param {number} size  output edge length in px
 * @param {{ tile: "rounded" | "full", markScale: number }} opts
 *   markScale = outer rim radius in unit space (the whole mark fits inside it)
 * @returns {Uint8Array} RGBA pixels
 */
function render(size, { tile, markScale }) {
  const out = new Uint8Array(size * size * 4);
  const px = [0, 0, 0, 0];
  const c = 0.5; // tile center in unit space
  const s = markScale;
  // The strand leaves to the right, so the spool sits a little left of center to balance it.
  const cx = c - s * 0.08;
  const unitToPx = size;
  const ring = (x, y, rOuter, rInner) => Math.max(sdCircle(x, y, cx, c, rOuter), -sdCircle(x, y, cx, c, rInner));

  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const x = (i + 0.5) / size;
      const y = (j + 0.5) / size;
      px[0] = px[1] = px[2] = px[3] = 0;

      const tileCov = tile === "rounded" ? cover(sdRoundRect(x, y, c, c, 0.5, 0.5, 0.22) * unitToPx) : 1;
      if (tileCov <= 0) continue;

      over(px, C.tile, 1);
      // Flange rim
      over(px, C.mark, cover(ring(x, y, s, s * 0.86) * unitToPx));
      // Wound filament band
      over(px, C.wound, cover(ring(x, y, s * 0.78, s * 0.44) * unitToPx));
      // Filament strand unwinding off the top of the band, in front of the flange
      const sy = c - s * 0.7;
      over(px, C.wound, cover(sdSegment(x, y, cx, sy, cx + s * 1.12, sy, s * 0.08) * unitToPx));
      // Hub with a bore
      over(px, C.mark, cover(ring(x, y, s * 0.37, s * 0.16) * unitToPx));

      const o = (j * size + i) * 4;
      out[o] = Math.round(px[0]);
      out[o + 1] = Math.round(px[1]);
      out[o + 2] = Math.round(px[2]);
      out[o + 3] = Math.round(px[3] * tileCov * 255);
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
function encodePng(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    Buffer.from(rgba.buffer, rgba.byteOffset + y * size * 4, size * 4).copy(raw, y * (size * 4 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// ------------------------------------------------------------------- ICO ---
function encodeIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(images.length, 4);
  const dir = Buffer.alloc(16 * images.length);
  let offset = 6 + dir.length;
  images.forEach(({ size, png }, idx) => {
    const b = idx * 16;
    dir[b] = size >= 256 ? 0 : size;
    dir[b + 1] = size >= 256 ? 0 : size;
    dir[b + 2] = 0;
    dir[b + 3] = 0;
    dir.writeUInt16LE(1, b + 4); // planes
    dir.writeUInt16LE(32, b + 6); // bpp
    dir.writeUInt32LE(png.length, b + 8);
    dir.writeUInt32LE(offset, b + 12);
    offset += png.length;
  });
  return Buffer.concat([header, dir, ...images.map((i) => i.png)]);
}

// ------------------------------------------------------------------ main ---
function write(rel, buf) {
  const file = path.join(ROOT, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, buf);
  console.log(`wrote ${rel} (${buf.length} bytes)`);
}

const ANY = { tile: "rounded", markScale: 0.34 };
const FULL = { tile: "full", markScale: 0.34 };
// Maskable safe zone is a centered circle of radius 40%: rim (r = 0.29, offset 0.023) and strand tip
// (hypot(0.29 * 1.04, 0.29 * 0.7) + cap ~ 0.39) stay inside it.
const MASKABLE = { tile: "full", markScale: 0.29 };

write("public/icons/icon-192.png", encodePng(192, render(192, ANY)));
write("public/icons/icon-512.png", encodePng(512, render(512, ANY)));
write("public/icons/maskable-512.png", encodePng(512, render(512, MASKABLE)));
write("public/apple-touch-icon.png", encodePng(180, render(180, FULL)));
write(
  "src/app/favicon.ico",
  encodeIco([16, 32, 48].map((size) => ({ size, png: encodePng(size, render(size, { tile: "rounded", markScale: 0.38 })) }))),
);
