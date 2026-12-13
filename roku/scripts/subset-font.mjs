#!/usr/bin/env node
/**
 * Builds the channel's CJK font: a subset of Noto Sans CJK SC Regular (SIL Open Font
 * License 1.1) for print, printer, spool and color names that the Roku system font
 * can't draw (Chinese, Japanese and Korean MakerWorld model names, mostly).
 *
 *   npm run font                 download (once, pinned by SHA-256) and subset
 *   npm run font -- --source <path/to/NotoSansCJKsc-Regular.otf>
 *
 * Writes src/fonts/SpoolroomCJK-Regular.otf and src/fonts/OFL.txt (the font's license,
 * shipped inside the zip as the OFL requires). The source font is cached in .cache/fonts
 * (git-ignored, 16 MB). Same source + same script = the same subset.
 *
 * Coverage (characters, before deduplication):
 *   Latin: ASCII, Latin-1 Supplement, Latin Extended-A; Greek and Cyrillic; general
 *     punctuation, currency, arrows used in names; CJK symbols and punctuation (incl. the
 *     geta mark U+3013, the channel's stand-in for a Han character the subset lacks);
 *     full-width forms.
 *   Japanese kana: all of Hiragana and Katakana (+ phonetic extensions).
 *   Korean: the 2,350 Hangul syllables of KS X 1001 (practically all modern Korean text).
 *   Han: GB 2312 (6,763 characters, Simplified Chinese) + Big5 level 1 (5,401 frequent
 *     Traditional characters) + JIS X 0208 level 1 (2,965 Japanese kanji).
 * Character lists come from the legacy encodings themselves (Node's TextDecoder, full
 * ICU), so nothing is typed by hand.
 *
 * Why a subset: the full font is 16 MB / 65,535 glyphs. Roku's certification guideline
 * caps a channel package at 4 MB and its font docs say fonts load into memory ("Font
 * files can quickly get very large"), so the channel ships only what names need.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import subsetFont from "subset-font";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CACHE = path.join(ROOT, ".cache", "fonts");
const OUT_DIR = path.join(ROOT, "src", "fonts");
export const FONT_FILE = "SpoolroomCJK-Regular.otf";

// Noto Sans CJK, release Sans2.004 (the tag pins the bytes; the hashes check them).
const RELEASE = "https://github.com/notofonts/noto-cjk/raw/Sans2.004/Sans";
const SOURCES = {
  font: { url: `${RELEASE}/OTF/SimplifiedChinese/NotoSansCJKsc-Regular.otf`, file: "NotoSansCJKsc-Regular.otf", sha256: "2c76254f6fc379fddfce0a7e84fb5385bb135d3e399294f6eeb6680d0365b74b" },
  license: { url: `${RELEASE}/LICENSE`, file: "LICENSE", sha256: "6a73f9541c2de74158c0e7cf6b0a58ef774f5a780bf191f2d7ec9cc53efe2bf2" },
};

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

async function fetchPinned(src, override) {
  const file = override ?? path.join(CACHE, src.file);
  if (!existsSync(file)) {
    if (override) throw new Error(`not found: ${override}`);
    mkdirSync(CACHE, { recursive: true });
    console.log(`downloading ${src.url}`);
    const res = await fetch(src.url, { headers: { "user-agent": "spoolroom-roku-build" } });
    if (!res.ok) throw new Error(`${src.url}: HTTP ${res.status}`);
    writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  }
  const buf = readFileSync(file);
  const got = sha256(buf);
  if (got !== src.sha256) throw new Error(`${file}: SHA-256 ${got}, expected ${src.sha256}`);
  return buf;
}

function addRange(set, from, to) {
  for (let c = from; c <= to; c++) set.add(c);
}

/** Every character a double-byte legacy encoding defines in [lead range] x [trail range]. */
function fromEncoding(set, encoding, leadFrom, leadTo, trailFrom, trailTo, keep = () => true) {
  const decoder = new TextDecoder(encoding, { fatal: true });
  for (let lead = leadFrom; lead <= leadTo; lead++) {
    for (let trail = trailFrom; trail <= trailTo; trail++) {
      let s;
      try {
        s = decoder.decode(new Uint8Array([lead, trail]));
      } catch {
        continue;
      }
      const cp = s.codePointAt(0);
      if (s.length === 1 && cp !== 0xfffd && keep(cp)) set.add(cp);
    }
  }
}

const isHan = (cp) => (cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0x3400 && cp <= 0x4dbf) || (cp >= 0xf900 && cp <= 0xfaff);
const isHangul = (cp) => cp >= 0xac00 && cp <= 0xd7a3;

export function codepoints() {
  const set = new Set();
  // Latin, Greek, Cyrillic, punctuation, symbols.
  addRange(set, 0x20, 0x7e);
  addRange(set, 0xa0, 0xff);
  addRange(set, 0x100, 0x17f);
  addRange(set, 0x370, 0x3ff);
  addRange(set, 0x400, 0x45f);
  addRange(set, 0x2010, 0x2027);
  addRange(set, 0x2030, 0x203b);
  addRange(set, 0x20ac, 0x20ac);
  addRange(set, 0x2190, 0x2193);
  addRange(set, 0x2116, 0x2116);
  addRange(set, 0x2122, 0x2122);
  addRange(set, 0x00d7, 0x00d7);
  // CJK symbols and punctuation, kana, full-width forms.
  addRange(set, 0x3000, 0x303f);
  addRange(set, 0x3041, 0x309f);
  addRange(set, 0x30a0, 0x30ff);
  addRange(set, 0x31f0, 0x31ff);
  addRange(set, 0xff01, 0xff5e);
  addRange(set, 0xff61, 0xff9f);
  // Han: GB 2312 (rows 0xB0-0xF7), Big5 level 1 (0xA440-0xC67E), JIS X 0208 level 1 (EUC-JP rows 0xB0-0xCF).
  fromEncoding(set, "gb18030", 0xb0, 0xf7, 0xa1, 0xfe, isHan);
  fromEncoding(set, "big5", 0xa4, 0xc6, 0x40, 0xfe, (cp) => isHan(cp));
  fromEncoding(set, "euc-jp", 0xb0, 0xcf, 0xa1, 0xfe, isHan);
  // Hangul: the KS X 1001 syllables (EUC-KR rows 0xB0-0xC8).
  fromEncoding(set, "euc-kr", 0xb0, 0xc8, 0xa1, 0xfe, isHangul);
  return set;
}

function parseArgs(argv) {
  const args = { source: undefined };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--source") args.source = argv[++i];
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const font = await fetchPinned(SOURCES.font, args.source);
  const license = await fetchPinned(SOURCES.license);
  const cps = [...codepoints()].sort((a, b) => a - b);
  const count = (pred) => cps.filter(pred).length;
  const text = String.fromCodePoint(...cps);
  // Horizontal text only, no hinting, no OpenType layout (Roku draws plain runs): keeps the
  // subset to the mapped glyphs (layout closure would pull in vertical and variant forms).
  const subset = await subsetFont(font, text, {
    targetFormat: "sfnt",
    keepFeatures: [],
    noLayoutClosure: true,
    noHinting: true,
    dropTables: ["GSUB", "GPOS", "vhea", "vmtx", "VORG", "BASE", "DSIG"],
  });
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(path.join(OUT_DIR, FONT_FILE), subset);
  writeFileSync(
    path.join(OUT_DIR, "OFL.txt"),
    `${FONT_FILE} is a subset of Noto Sans CJK SC Regular (release Sans2.004,\nhttps://github.com/notofonts/noto-cjk), made by roku/scripts/subset-font.mjs.\nIt is licensed under the SIL Open Font License 1.1, reproduced below.\n\n${license.toString("utf8")}`,
  );
  console.log(
    `${FONT_FILE}: ${cps.length} characters (Han ${count(isHan)}, Hangul ${count(isHangul)}, kana ${count((c) => c >= 0x3041 && c <= 0x30ff)}), ${subset.length} bytes (source ${font.length} bytes)`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`font subset failed: ${err instanceof Error ? err.message : err}`);
    process.exitCode = 1;
  });
}
