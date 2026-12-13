#!/usr/bin/env node
/**
 * Re-reads Bambu Lab's US store filament pages and writes their variants to
 * src/lib/catalog/bambu-store-data.json (docs/how-it-works.md, "Bambu store links for filament").
 *
 *   node scripts/bambu-store-links.mjs            (fetches every page in HANDLES, 3 s apart)
 *   node scripts/bambu-store-links.mjs --dir <d>  (reads <d>/<handle>.html instead of the network)
 *
 * Polite: one request at a time, 3 s between requests, an honest user agent, no cookies. Only the
 * product JSON-LD is kept: per variant the store's id (`?id=` in its offer URL), the Bambu 5-digit
 * code, the color name, refill vs spool and the net weight, all read from the variant's own name
 * ("PLA Matte - Ivory White (11100) / Refill / 1kg"). Nothing is guessed: a page that doesn't
 * answer 200 with a ProductGroup is reported and left out, and a variant name the parser can't
 * read keeps null fields. Which SPOOLROOM line uses which page is decided in
 * src/lib/catalog/bambu-store.ts, not here.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "src/lib/catalog/bambu-store-data.json");
const STORE = "https://us.store.bambulab.com/products/";
const USER_AGENT = "SPOOLROOM store link check (personal filament inventory; one request at a time)";
const GAP_MS = 3_000;

/** Filament product pages listed in the store's own sitemap (sitemap_products_1.xml). */
export const HANDLES = [
  "abs-filament",
  "abs-gf",
  "asa-aero",
  "asa-cf",
  "asa-filament",
  "pa6-cf",
  "pa6-gf",
  "paht-cf",
  "pc-filament",
  "pc-fr",
  "pet-cf",
  "petg-basic",
  "petg-cf",
  "petg-hf",
  "petg-matte",
  "petg-translucent",
  "pla-aero",
  "pla-basic-filament",
  "pla-basic-gradient",
  "pla-cf",
  "pla-galaxy",
  "pla-glow",
  "pla-marble",
  "pla-matte",
  "pla-metal",
  "pla-palette",
  "pla-pure",
  "pla-silk-multi-color",
  "pla-silk-upgrade",
  "pla-sparkle",
  "pla-tough-upgrade",
  "pla-translucent",
  "pla-wood",
  "ppa-cf",
  "pps-cf",
  "pva",
  "support-for-abs",
  "support-for-pa-pet",
  "support-for-pla-new",
  "support-for-pla-petg",
  "tpu-75a-2-85mm",
  "tpu-85a-tpu-90a",
  "tpu-95a-hf",
  "tpu-for-ams",
];

function jsonLd(html) {
  const out = [];
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const parsed = JSON.parse(m[1].trim());
      for (const item of Array.isArray(parsed) ? parsed : [parsed]) {
        if (Array.isArray(item?.["@graph"])) out.push(...item["@graph"]);
        else out.push(item);
      }
    } catch {
      // skipped
    }
  }
  return out;
}

/**
 * "PLA Matte - Ivory White (11100) / Refill / 1kg" or "TPU 85A / TPU 90A - TPU 90A / White (51105)
 * / 1 kg" -> its parts (null where the name doesn't say). The color is the part carrying the
 * 5-digit code; without a code, the text after the title's " - ".
 */
export function parseVariantName(name) {
  const parts = String(name).split(" / ").map((s) => s.trim());
  let at = parts.findIndex((p) => /\(\d{5}\)\s*$/.test(p));
  let colorPart = null;
  if (at >= 0) {
    const p = parts[at];
    const dash = p.lastIndexOf(" - ");
    colorPart = dash >= 0 ? p.slice(dash + 3).trim() : p;
  } else {
    at = 0;
    const dash = parts[0].indexOf(" - ");
    colorPart = dash >= 0 ? parts[0].slice(dash + 3).trim() : null;
  }
  const codeMatch = colorPart ? /\((\d{5})\)\s*$/.exec(colorPart) : null;
  const color = colorPart ? colorPart.replace(/\s*\(\d{5}\)\s*$/, "").trim() || null : null;
  let format = null;
  let weightG = null;
  for (const p of parts.slice(at + 1)) {
    if (/^refill$/i.test(p)) format = "refill";
    else if (/with spool|^spool$/i.test(p)) format = "spool";
    const w = /^(\d+(?:\.\d+)?)\s*(kg|g)$/i.exec(p);
    if (w) weightG = Math.round(Number(w[1]) * (w[2].toLowerCase() === "kg" ? 1000 : 1));
  }
  return { code: codeMatch ? codeMatch[1] : null, color, format, weightG };
}

function variantId(v) {
  const url = v?.offers?.url ?? (Array.isArray(v?.offers) ? v.offers[0]?.url : null);
  try {
    const id = url ? new URL(url).searchParams.get("id") : null;
    if (id && /^\d{1,20}$/.test(id)) return id;
  } catch {
    // fall through
  }
  return typeof v?.sku === "string" && /^\d{1,20}$/.test(v.sku) ? v.sku : null;
}

export function parsePage(handle, html) {
  const group = jsonLd(html).find((b) => b?.["@type"] === "ProductGroup" || b?.["@type"] === "Product");
  if (!group) return null;
  const variants = [];
  for (const v of Array.isArray(group.hasVariant) ? group.hasVariant : []) {
    const id = variantId(v);
    if (!id || typeof v.name !== "string") continue;
    const p = parseVariantName(v.name);
    variants.push({ id, code: p.code, color: p.color, format: p.format, weightG: p.weightG });
    if (typeof v.image !== "string" || !v.image.startsWith("https://")) console.log(`  ${handle}: variant ${id} has no https image`);
  }
  return { handle, url: STORE + handle, name: typeof group.name === "string" ? group.name : handle, variants };
}

/** Pretty enough to review in a diff: one variant per line. */
function formatData(d) {
  const pages = d.pages.map((p) => {
    const vs = p.variants.map((v) => `      ${JSON.stringify(v)}`).join(",\n");
    return `    {\n      "handle": ${JSON.stringify(p.handle)},\n      "url": ${JSON.stringify(p.url)},\n      "name": ${JSON.stringify(p.name)},\n      "variants": [\n${vs.replace(/^ {6}/gm, "        ")}\n      ]\n    }`;
  });
  return `{\n  "checkedOn": ${JSON.stringify(d.checkedOn)},\n  "source": ${JSON.stringify(d.source)},\n  "pages": [\n${pages.join(",\n")}\n  ]\n}\n`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const dirFlag = process.argv.indexOf("--dir");
  const dir = dirFlag > 0 ? process.argv[dirFlag + 1] : null;
  const pages = [];
  const failed = [];
  for (const [i, handle] of HANDLES.entries()) {
    let html;
    if (dir) {
      html = readFileSync(path.join(dir, `${handle}.html`), "utf8");
    } else {
      if (i > 0) await sleep(GAP_MS);
      const res = await fetch(STORE + handle, { headers: { "User-Agent": USER_AGENT, Accept: "text/html" }, redirect: "manual" });
      if (res.status !== 200) {
        failed.push(`${handle}: HTTP ${res.status}`);
        continue;
      }
      html = await res.text();
    }
    const page = parsePage(handle, html);
    if (!page || page.variants.length === 0) failed.push(`${handle}: no product variants in the page's JSON-LD`);
    else pages.push(page);
    console.log(`${handle}: ${page ? page.variants.length : 0} variants`);
  }
  const checkedOn = new Date().toLocaleDateString("en-CA"); // local YYYY-MM-DD
  writeFileSync(OUT, formatData({ checkedOn, source: "https://us.store.bambulab.com/sitemap_products_1.xml", pages }));
  if (failed.length) console.log(`Not written:\n  ${failed.join("\n  ")}`);
  console.log(`Wrote ${pages.length} pages to ${path.relative(ROOT, OUT)}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
