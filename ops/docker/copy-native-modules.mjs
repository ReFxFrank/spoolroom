#!/usr/bin/env node
// Copies native runtime packages (and their runtime dependencies) into Next's standalone
// output as real, self-contained directories.
//
// Why: Next traces serverExternalPackages into .next/standalone, but native addons that pick
// their binary at runtime (better-sqlite3 resolves prebuilds/<platform>.node from a computed
// path; @node-rs/argon2 requires a per-platform optional package) are easy for static tracing
// to miss, and pnpm's symlinked layout makes partial copies fragile. Copying the full packages
// makes the image deterministic. The Dockerfile then loads both modules from the runtime stage
// to prove the copy worked.
//
// Usage (run from the project root after `next build`):
//   node ops/docker/copy-native-modules.mjs .next/standalone better-sqlite3 @node-rs/argon2

import fs from "node:fs";
import path from "node:path";

const [standaloneArg, ...packages] = process.argv.slice(2);
if (!standaloneArg || packages.length === 0) {
  console.error("usage: copy-native-modules.mjs <standalone-dir> <package> [package...]");
  process.exit(2);
}

const projectRoot = process.cwd();
const standaloneDir = path.resolve(standaloneArg);
const targetModules = path.join(standaloneDir, "node_modules");
if (!fs.existsSync(path.join(standaloneDir, "server.js"))) {
  console.error(`[copy-native] ${standaloneDir} has no server.js; run next build with output: "standalone" first.`);
  process.exit(1);
}

/**
 * Node's lookup order for `name` starting at `fromDir`: every ancestor's node_modules,
 * skipping directories that are themselves named node_modules. Works for pnpm's
 * .pnpm/<pkg>@<ver>/node_modules/<dep> sibling layout.
 * @param {string} fromDir
 * @param {string} name
 * @returns {string | null} real path of the package directory
 */
function findPackageDir(fromDir, name) {
  let dir = fromDir;
  for (;;) {
    if (path.basename(dir) !== "node_modules") {
      const candidate = path.join(dir, "node_modules", name);
      if (fs.existsSync(path.join(candidate, "package.json"))) return fs.realpathSync(candidate);
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** @type {Map<string, string>} package name -> source dir already copied */
const copied = new Map();

/**
 * @param {string} name
 * @param {string} sourceDir real path of the package
 * @param {boolean} optional
 */
function copyPackage(name, sourceDir, optional) {
  const existing = copied.get(name);
  if (existing) {
    if (existing !== sourceDir) {
      console.warn(`[copy-native] ${name}: two versions in the dependency graph; keeping ${existing}`);
    }
    return;
  }
  copied.set(name, sourceDir);

  const dest = path.join(targetModules, name);
  // Replace whatever tracing produced (possibly a symlink into a partial .pnpm copy).
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(sourceDir, dest, {
    recursive: true,
    dereference: true,
    // A package's own nested node_modules are resolved and flattened below instead.
    filter: (src) => !path.relative(sourceDir, src).split(path.sep).includes("node_modules"),
  });
  console.log(`[copy-native] ${name}${optional ? " (optional)" : ""} <- ${path.relative(projectRoot, sourceDir)}`);

  const pkg = JSON.parse(fs.readFileSync(path.join(sourceDir, "package.json"), "utf8"));
  /** @type {Array<[string, boolean]>} */
  const deps = [
    ...Object.keys(pkg.dependencies ?? {}).map((d) => /** @type {[string, boolean]} */ ([d, false])),
    ...Object.keys(pkg.optionalDependencies ?? {}).map((d) => /** @type {[string, boolean]} */ ([d, true])),
  ];
  for (const [dep, isOptional] of deps) {
    const depDir = findPackageDir(sourceDir, dep);
    if (depDir) {
      copyPackage(dep, depDir, isOptional);
    } else if (!isOptional) {
      throw new Error(`${name} depends on ${dep}, which is not installed`);
    }
    // Optional deps for other platforms are simply not installed; skipping them is correct.
  }
}

for (const name of packages) {
  const dir = findPackageDir(projectRoot, name);
  if (!dir) throw new Error(`${name} is not installed in ${projectRoot}/node_modules`);
  copyPackage(name, dir, false);
}

// Turbopack may reference externals through hashed aliases in .next/node_modules
// (symlinks into the traced node_modules). Re-point any alias for a package we
// replaced so it cannot resolve to a partial copy.
const aliasDir = path.join(standaloneDir, ".next", "node_modules");
if (fs.existsSync(aliasDir)) {
  /** @param {string} dir */
  const visit = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory() && entry.name.startsWith("@")) {
        visit(full);
        continue;
      }
      if (!entry.isSymbolicLink()) continue;
      let pkgName;
      try {
        pkgName = JSON.parse(fs.readFileSync(path.join(full, "package.json"), "utf8")).name;
      } catch {
        continue; // dangling or not a package; leave it alone
      }
      if (typeof pkgName === "string" && copied.has(pkgName)) {
        const target = path.relative(path.dirname(full), path.join(targetModules, pkgName));
        fs.rmSync(full, { force: true });
        fs.symlinkSync(target, full, "dir");
        console.log(`[copy-native] re-pointed alias ${path.relative(standaloneDir, full)} -> ${target}`);
      }
    }
  };
  visit(aliasDir);
}
