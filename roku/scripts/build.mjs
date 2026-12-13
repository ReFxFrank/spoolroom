#!/usr/bin/env node
/**
 * Builds the sideloadable channel zip.
 *
 *   npm run build                                   production: https://spoolroom.my.test
 *   npm run build -- --site https://spoolroom.example.com   production build for your own server
 *   npm run build -- --server http://192.168.1.103:8787   dev build against the mock server
 *
 * 1. BrighterScript (bsc) validates every file with the bslint plugin and copies
 *    src/ to out/staging. Any error or warning fails the build (zero tolerance).
 * 2. For a dev build, the staged manifest gets the mock server URL and a "(dev)" title.
 * 3. out/staging is zipped to out/spoolroom-roku.zip, then the zip is read back and
 *    checked: manifest at the root, and nothing but manifest, source/, components/, images/, fonts/.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ProgramBuilder } from "brighterscript";
import { listZip, zipDirectory } from "./zip.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "out");
const STAGING = path.join(OUT, "staging");
const ZIP = path.join(OUT, "spoolroom-roku.zip");
const ALLOWED_TOP = new Set(["manifest", "source", "components", "images", "fonts"]);

function parseArgs(argv) {
  const args = { server: process.env.SPOOLROOM_TV_SERVER || "", site: process.env.SPOOLROOM_TV_SITE || "" };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--site") args.site = argv[++i] ?? "";
    else if (argv[i].startsWith("--site=")) args.site = argv[i].slice("--site=".length);
    else if (argv[i] === "--server") args.server = argv[++i] ?? "";
    else if (argv[i].startsWith("--server=")) args.server = argv[i].slice("--server=".length);
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  if (args.server) {
    let url;
    try {
      url = new URL(args.server);
    } catch {
      throw new Error(`--server must be a full URL such as http://192.168.1.103:8787 (got "${args.server}")`);
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("--server must be http:// or https://");
    if (url.pathname !== "/" || url.search || url.hash) throw new Error("--server must be an origin only (no path)");
    args.server = url.origin;
  }
  if (args.site) {
    let url;
    try {
      url = new URL(args.site);
    } catch {
      throw new Error(`--site must be your SPOOLROOM address such as https://spoolroom.example.com (got "${args.site}")`);
    }
    if (url.protocol !== "https:") throw new Error("--site must be https:// (the TV talks to your server over HTTPS)");
    if (url.pathname !== "/" || url.search || url.hash) throw new Error("--site must be an origin only (no path)");
    args.site = url.origin;
  }
  if (args.site && args.server) throw new Error("use --site (production) or --server (dev build), not both");
  return args;
}

/** A placeholder host (example.com/.net/.org, or a reserved .test name) means the server was never set. */
function isPlaceholderServer(server) {
  try {
    return /((^|\.)example\.(com|net|org)|\.test)$/i.test(new URL(server).hostname);
  } catch {
    return false;
  }
}

const SEVERITY = { 1: "error", 2: "warning", 3: "info", 4: "hint" };

async function compile() {
  rmSync(OUT, { recursive: true, force: true });
  const builder = new ProgramBuilder();
  await builder.run({ project: path.join(ROOT, "bsconfig.json"), cwd: ROOT, createPackage: false, retainStagingDir: true, watch: false });
  const diagnostics = builder.getDiagnostics();
  for (const d of diagnostics) {
    const file = path.relative(ROOT, d.file?.srcPath ?? d.file?.pathAbsolute ?? "?");
    console.log(`${file}:${d.range.start.line + 1}:${d.range.start.character + 1} ${SEVERITY[d.severity] ?? d.severity} ${d.code} ${d.message}`);
  }
  const blocking = diagnostics.filter((d) => d.severity === 1 || d.severity === 2);
  if (blocking.length > 0) throw new Error(`bsc reported ${blocking.length} error(s)/warning(s); fix them before packaging`);
  if (!existsSync(path.join(STAGING, "manifest"))) throw new Error("bsc did not stage the manifest");
  console.log(`bsc: 0 errors, 0 warnings (${diagnostics.length} info/hint)`);
}

function setManifestValue(text, key, value) {
  const line = `${key}=${value}`;
  const re = new RegExp(`^${key}=.*$`, "m");
  return re.test(text) ? text.replace(re, line) : `${text.trimEnd()}\n${line}\n`;
}

function patchManifestForSite(site) {
  const file = path.join(STAGING, "manifest");
  writeFileSync(file, setManifestValue(readFileSync(file, "utf8"), "spoolroom_server", site));
  console.log(`spoolroom_server=${site}`);
}

function checkManifestServer() {
  const text = readFileSync(path.join(STAGING, "manifest"), "utf8");
  const server = /^spoolroom_server=(.*)$/m.exec(text)?.[1]?.trim() ?? "";
  if (!server || isPlaceholderServer(server)) {
    throw new Error("no server address: build with --site https://<your SPOOLROOM address> (see roku/README.md)");
  }
}

function patchManifestForDev(server) {
  const file = path.join(STAGING, "manifest");
  let text = readFileSync(file, "utf8");
  text = setManifestValue(text, "spoolroom_server", server);
  text = setManifestValue(text, "title", "SPOOLROOM (dev)");
  writeFileSync(file, text);
  console.log(`dev build: spoolroom_server=${server}`);
}

function verifyZip(file) {
  const entries = listZip(readFileSync(file));
  if (!entries.includes("manifest")) throw new Error("zip has no manifest at its root");
  const bad = entries.filter((e) => !ALLOWED_TOP.has(e.split("/")[0]));
  if (bad.length > 0) throw new Error(`zip contains unexpected entries: ${bad.join(", ")}`);
  const tops = [...new Set(entries.map((e) => e.split("/")[0]))].sort();
  console.log(`zip: ${entries.length} files, top level: ${tops.join(", ")}`);
  return entries;
}

try {
  const args = parseArgs(process.argv.slice(2));
  await compile();
  if (args.site) patchManifestForSite(args.site);
  if (args.server) patchManifestForDev(args.server);
  else checkManifestServer();
  const size = zipDirectory(STAGING, ZIP);
  verifyZip(ZIP);
  console.log(`wrote ${path.relative(ROOT, ZIP)} (${size} bytes)${args.server ? " [dev build]" : ""}`);
} catch (err) {
  console.error(`build failed: ${err instanceof Error ? err.message : err}`);
  process.exitCode = 1;
}
