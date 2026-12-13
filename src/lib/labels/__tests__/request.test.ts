import { describe, expect, it } from "vitest";
import { alignmentQueryString, labelsQueryString, MAX_LABEL_IDS, parseAlignmentQuery, parseLabelsQuery } from "../request";

const q = (s: string) => new URLSearchParams(s);

describe("parseLabelsQuery", () => {
  it("reads ids (repeats kept), template, start and outline", () => {
    expect(parseLabelsQuery(q("ids=3,1,3&template=avery-22807&start=4&outline=1"))).toEqual({
      ok: true,
      value: { selection: { ids: [3, 1, 3] }, template: "avery-22807", start: 4, outline: true },
    });
  });

  it("reads the unlabeled scope", () => {
    expect(parseLabelsQuery(q("scope=unlabeled&open=1"))).toEqual({
      ok: true,
      value: { selection: { scope: "unlabeled", includeOpen: true }, template: undefined, start: undefined, outline: false },
    });
  });

  it("refuses bad input with a readable message", () => {
    const err = (s: string) => {
      const r = parseLabelsQuery(q(s));
      return r.ok ? null : r.error;
    };
    expect(err("")).toMatch(/Pick the spools/);
    expect(err("ids=")).toMatch(/at least one/);
    expect(err("ids=1,abc")).toMatch(/whole numbers/);
    expect(err("ids=0")).toMatch(/whole numbers/);
    expect(err("ids=1.5")).toMatch(/whole numbers/);
    expect(err("ids=1&scope=unlabeled")).toMatch(/either/);
    expect(err("scope=all")).toMatch(/unlabeled/);
    expect(err("ids=1&template=avery-0000")).toMatch(/label sheets/);
    expect(err("ids=1&start=-1")).toMatch(/start cell/);
    expect(err("ids=1&start=two")).toMatch(/start cell/);
    const tooMany = Array.from({ length: MAX_LABEL_IDS + 1 }, (_, i) => i + 1).join(",");
    expect(err(`ids=${tooMany}`)).toMatch(/at most 300/);
  });

  it("round-trips through labelsQueryString", () => {
    const value = { selection: { ids: [5, 6] }, template: "avery-5163" as const, start: 2, outline: true };
    expect(parseLabelsQuery(q(labelsQueryString(value)))).toEqual({ ok: true, value });
    expect(labelsQueryString({ selection: { scope: "unlabeled" } })).toBe("scope=unlabeled");
  });
});

describe("parseAlignmentQuery", () => {
  it("reads the template and clamps nudge overrides", () => {
    expect(parseAlignmentQuery(q("template=avery-94103&x=0.6&y=-9"))).toEqual({
      ok: true,
      value: { template: "avery-94103", nudge: { x: 0.5, y: -6 } },
    });
    expect(parseAlignmentQuery(q(""))).toEqual({ ok: true, value: { template: undefined, nudge: {} } });
    expect(parseAlignmentQuery(q("x=left")).ok).toBe(false);
    expect(parseAlignmentQuery(q("template=nope")).ok).toBe(false);
    expect(alignmentQueryString({ template: "avery-5160", nudge: { x: 1.1 } })).toBe("template=avery-5160&x=1");
  });
});
