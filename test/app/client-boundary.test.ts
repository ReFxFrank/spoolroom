/**
 * Guards the React Server Components boundary. A plain (non-hook, non-component) function exported
 * from a "use client" module becomes a client reference: a Server Component that imports and calls
 * it throws at render time ("Attempted to call X() from the server but X is on the client"), which
 * typecheck, lint and build do not catch. That crashed the home page once (pickerSwatchHex).
 *
 * Rule: "use client" modules export only components (PascalCase), hooks (useX) and types.
 * Put shared helpers in a pure module (no directive) and import them from there.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(import.meta.dirname, "../../src");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

function isClientModule(source: string): boolean {
  // The directive must be the first statement; allow leading comments/blank lines.
  const stripped = source.replace(/^(\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*/, "");
  return /^["']use client["']/.test(stripped);
}

/** Value exports that are neither components nor hooks. */
function plainValueExports(source: string): string[] {
  const names = new Set<string>();
  for (const m of source.matchAll(/^export\s+(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm)) {
    names.add(m[1]);
  }
  for (const m of source.matchAll(/^export\s*\{([^}]*)\}/gm)) {
    for (const part of m[1].split(",")) {
      const spec = part.trim();
      if (!spec || spec.startsWith("type ")) continue;
      const alias = spec.split(/\s+as\s+/).pop()!.trim();
      if (alias !== "default") names.add(alias);
    }
  }
  return [...names].filter((n) => !/^[A-Z]/.test(n) && !/^use[A-Z]/.test(n));
}

describe("client module exports", () => {
  const offenders = walk(SRC)
    .map((file) => ({ file, source: readFileSync(file, "utf8") }))
    .filter(({ source }) => isClientModule(source))
    .map(({ file, source }) => ({ file: path.relative(SRC, file).replaceAll("\\", "/"), names: plainValueExports(source) }))
    .filter(({ names }) => names.length > 0);

  it('"use client" modules export only components, hooks and types', () => {
    expect(offenders).toEqual([]);
  });
});
