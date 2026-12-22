import { describe, expect, it } from "vitest";
import { readyAt } from "../ready";

const at = (time: string) => Date.parse(`2026-12-21T${time}Z`);

describe("readyAt", () => {
  it("rounds to five minutes while it is far off, so the time shown stays put", () => {
    expect(readyAt(84, at("17:16:10"))).toBe(at("18:40:00"));
    // The same print a minute later, before and after the printer counted down.
    expect(readyAt(84, at("17:17:05"))).toBe(at("18:40:00"));
    expect(readyAt(83, at("17:17:20"))).toBe(at("18:40:00"));
  });

  it("says the minute near the end", () => {
    expect(readyAt(9, at("18:31:05"))).toBe(at("18:40:00"));
    expect(readyAt(1, at("18:39:40"))).toBe(at("18:41:00"));
  });

  it("knows nothing without a time left", () => {
    for (const none of [null, undefined, 0, -3, Number.NaN]) expect(readyAt(none, at("17:00:00"))).toBeNull();
  });
});
