// The drawn fallbacks render for every kind, carry the real hex, and use theme variables (not
// fixed light-mode colors) for their neutral parts.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PLATE_SURFACES } from "@/db/schema/pictures";
import { NOZZLE_MATERIALS } from "@/db/schema/accessories";
import { Drawing, type DrawingSpec } from "./drawn";
import { accessoryDrawing, filamentDrawing } from "./specs";

const svg = (spec: DrawingSpec, label?: string) => renderToStaticMarkup(createElement(Drawing, { spec, label }));

describe("filament drawing", () => {
  it("a spool in the product's hex, with flanges in theme colors", () => {
    const out = svg(filamentDrawing({ storeHex: "#1e6fa8", colorHexes: null, format: "spool" }), "PLA Lagoon");
    expect(out).toContain('data-hex="#1E6FA8"');
    expect(out).toContain('data-part="flange"');
    expect(out).not.toMatch(/fill="#(?:fff|000)/i); // neutral parts come from the page's shared sprite, in theme colors
    expect(out).toContain('role="img"');
    expect(out).toContain('aria-label="PLA Lagoon"');
    expect(out).not.toContain("st-unknown");
  });

  it("a refill has no flanges", () => {
    const out = svg(filamentDrawing({ storeHex: "#B3261E", colorHexes: null, format: "refill" }));
    expect(out).not.toContain('data-part="flange"');
    expect(out).toContain('data-hex="#B3261E"');
    expect(out).toContain('aria-hidden="true"');
    expect(out).toContain('data-part="face"'); // the coil face with its core
  });

  it("a refill in use sits on a spool", () => {
    const refill = { storeHex: "#B3261E", colorHexes: null, format: "refill" } as const;
    expect(svg(filamentDrawing({ ...refill, status: "sealed" }))).not.toContain('data-part="flange"');
    expect(svg(filamentDrawing({ ...refill, status: "loaded" }))).toContain('data-part="flange"');
  });

  it("is as full as the spool, and short enough for a list of 500", () => {
    const at = (remainingG: number) => svg(filamentDrawing({ storeHex: "#1E6FA8", colorHexes: null, format: "spool", remainingG, initialNetG: 1000 }));
    const height = (s: string) => {
      const y = [...(/data-part="face"/.test(s) ? s : "").matchAll(/[ML ](-?[\d.]+) (-?[\d.]+)/g)].map((m) => Number(m[2]));
      return Math.max(...y) - Math.min(...y);
    };
    expect(height(at(1000))).toBeGreaterThan(height(at(400)));
    expect(at(0)).toContain('data-part="core"');
    expect(at(0)).not.toContain('data-part="filament"');
    expect(at(640).length).toBeLessThan(1500);
  });

  it("multi-color: one segment per color", () => {
    const out = svg(filamentDrawing({ storeHex: "#FF0000", colorHexes: ["#FF0000", "#00FF00", "#0000FF"], format: "spool" }));
    expect(out.match(/data-part="filament"/g)).toHaveLength(3);
    for (const h of ["#FF0000", "#00FF00", "#0000FF"]) expect(out).toContain(`data-hex="${h}"`);
  });

  it("unknown hex: a neutral hatch, as on the swatch", () => {
    const out = svg(filamentDrawing({ storeHex: null, colorHexes: [], format: "spool" }));
    expect(out).toContain('data-hex="unknown"');
    expect(out).toContain("url(#st-unknown)");
    expect(svg({ kind: "filament", hexes: ["not a hex"], format: "spool" })).toContain('data-hex="unknown"');
  });
});

describe("plate drawing", () => {
  it.each(PLATE_SURFACES)("draws the %s surface", (surface) => {
    const out = svg({ kind: "plate", surface });
    expect(out).toContain(`data-surface="${surface}"`);
    expect(out).toContain("var(--line-strong)");
  });

  it("textured surfaces are dotted, smooth ones aren't", () => {
    expect(svg({ kind: "plate", surface: "textured_pei" }).match(/<circle/g)!.length).toBeGreaterThan(20);
    expect(svg({ kind: "plate", surface: "smooth_pei" })).not.toContain("<circle");
  });

  it("a plate without a catalog row draws its plate type", () => {
    expect(accessoryDrawing({ kind: "build_plate", plateType: "engineering_plate", nozzleDiameterMm: null, nozzleMaterial: null })).toEqual({ kind: "plate", surface: "engineering" });
    expect(accessoryDrawing({ kind: "build_plate", plateType: "cool_plate", nozzleDiameterMm: null, nozzleMaterial: null }, { plateSurface: "supertack", highFlow: false })).toEqual({
      kind: "plate",
      surface: "supertack",
    });
  });
});

describe("hotend drawing", () => {
  it.each(NOZZLE_MATERIALS)("draws a %s nozzle", (material) => {
    expect(svg({ kind: "hotend", diameterMm: 0.4, material })).toContain(`data-material="${material}"`);
  });

  it("prints the diameter; hardened steel is darker than stainless", () => {
    const hardened = svg({ kind: "hotend", diameterMm: 0.6, material: "hardened_steel" });
    const stainless = svg({ kind: "hotend", diameterMm: 0.6, material: "stainless_steel" });
    expect(hardened).toMatch(/data-part="diameter"[^>]*>0\.6/);
    const fill = (s: string) => /<path d="[^"]*" fill="(#[0-9A-F]{6})"[^>]*data-part="nozzle"/.exec(s)![1]!;
    const lum = (hex: string) => [1, 3, 5].reduce((a, i) => a + parseInt(hex.slice(i, i + 2), 16), 0);
    expect(lum(fill(hardened))).toBeLessThan(lum(fill(stainless)));
  });

  it("unknown diameter shows a question mark; high flow is marked", () => {
    expect(svg({ kind: "hotend", diameterMm: null, material: null })).toMatch(/data-part="diameter"[^>]*>\?</);
    expect(svg(accessoryDrawing({ kind: "hotend", plateType: null, nozzleDiameterMm: 0.4, nozzleMaterial: "hardened_steel" }, { plateSurface: null, highFlow: true }))).toContain(">HF</text>");
  });
});
