#!/usr/bin/env node
/**
 * Draws the mock server's slot pictures (mock/pictures/<key>.jpg): simple drawn spools, not
 * product photos, as SPOOLROOM's TV picture route would serve them (JPEG on #1E1E22, at most
 * 256 px). Uses sharp from the repo root's dependencies (pnpm install). Run once; the output is
 * committed.
 */
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MOCK_PICTURES } from "../mock/pictures.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sharp = createRequire(path.join(ROOT, "..", "package.json"))("sharp");

function spoolSvg(colors) {
  const w = 256;
  const h = 256;
  const band = 140 / colors.length;
  const stripes = colors.map((c, i) => `<rect x="${58 + i * band}" y="60" width="${band + 0.5}" height="136" fill="${c}"/>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
<rect width="${w}" height="${h}" fill="#F2F2F2"/>
<rect x="40" y="44" width="18" height="168" rx="6" fill="#3A3A40"/>
<rect x="198" y="44" width="18" height="168" rx="6" fill="#3A3A40"/>
${stripes}
<rect x="58" y="60" width="140" height="136" fill="none" stroke="#00000022" stroke-width="2"/>
<text x="128" y="236" font-family="Arial" font-size="18" text-anchor="middle" fill="#55555C">TEST PICTURE</text>
</svg>`;
}

mkdirSync(path.join(ROOT, "mock", "pictures"), { recursive: true });
for (const p of MOCK_PICTURES) {
  const file = path.join(ROOT, "mock", "pictures", `${p.key}.jpg`);
  await sharp(Buffer.from(spoolSvg(p.colors))).flatten({ background: "#1E1E22" }).jpeg({ quality: 85 }).toFile(file);
  console.log(`wrote ${path.relative(ROOT, file)}`);
}
