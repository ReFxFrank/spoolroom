import { describe, expect, it } from "vitest";
import { safeNextPath } from "@/lib/auth/redirect";
import { labelRedirectPath, labelSegmentToCode } from "./label-target";

describe("spool label route helpers", () => {
  it("normalizes any spelling of a spool code", () => {
    expect(labelSegmentToCode("S-0042")).toBe("S-0042");
    expect(labelSegmentToCode("s-42")).toBe("S-0042");
    expect(labelSegmentToCode("s42")).toBe("S-0042");
    expect(labelSegmentToCode("S%2D0042")).toBe("S-0042");
    expect(labelSegmentToCode("%20S-0042%20")).toBe("S-0042");
    expect(labelSegmentToCode("S-10000")).toBe("S-10000");
  });

  it("rejects anything that isn't a spool code", () => {
    for (const bad of ["", "S-", "S-0", "42", "X-0042", "S-00a2", "%E0%A4%A", "6975337031234", "S-0042/extra"]) {
      expect(labelSegmentToCode(bad)).toBeNull();
    }
  });

  it("hostile segments never become a code or leave the app", () => {
    for (const bad of [
      "..%2F..%2Fsettings",
      "S-0042%2F..",
      "%2F%2Fevil.com",
      "S-0042%0D%0ALocation:%20https://evil.com",
      "S-٠٠٤٢",
      "S-００４２",
      "S-0042%00",
      "S-0042;x",
      "S-1234567890",
    ]) {
      expect(labelSegmentToCode(bad), bad).toBeNull();
    }
    // The helper decodes exactly once: a still-encoded segment after that isn't a code.
    expect(labelSegmentToCode("S%252D0042")).toBeNull();
    expect(labelRedirectPath(labelSegmentToCode("s%2D7")!)).toBe("/inventory/S-0007?from=label");
    expect(safeNextPath("//evil.com/s/S-0042")).not.toBe("//evil.com/s/S-0042");
    expect(safeNextPath("/\\evil.com/s/S-0042")).not.toBe("/\\evil.com/s/S-0042");
  });

  it("redirects to the detail page with ?from=label", () => {
    expect(labelRedirectPath("S-0042")).toBe("/inventory/S-0042?from=label");
  });

  it("the login next param round-trips a label path", () => {
    expect(safeNextPath("/s/S-0042")).toBe("/s/S-0042");
    expect(safeNextPath("/s/s-42?x=1")).toBe("/s/s-42?x=1");
  });
});
