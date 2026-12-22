import { describe, expect, it } from "vitest";
import { VERTEX, fragmentShader } from "./shader";

const KINDS = ["spool", "print", "ams", "box"] as const;

describe.each(KINDS)("the %s shader", (kind) => {
  // Without its comments: they are words, not GLSL.
  const source = fragmentShader(kind).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");

  it("is complete GLSL for WebGL 2", () => {
    expect(source.startsWith("#version 300 es")).toBe(true);
    expect(source).toMatch(/void main\s*\(/);
    expect(source).not.toMatch(/undefined|NaN|\$\{|\[object/);
    const count = (c: string) => source.split(c).length;
    expect(count("{")).toBe(count("}"));
    expect(count("(")).toBe(count(")"));
  });

  it("never gives smoothstep its edges the wrong way round: what that shows is up to the graphics chip", () => {
    for (const [call, a, b] of source.matchAll(/(?:smoothstep|below)\(\s*(-?\d*\.?\d+)\s*,\s*(-?\d*\.?\d+)\s*,/g)) {
      expect(Number(a), call).toBeLessThan(Number(b));
    }
  });
});

it("needs one triangle and nothing else", () => {
  expect(VERTEX.startsWith("#version 300 es")).toBe(true);
});
