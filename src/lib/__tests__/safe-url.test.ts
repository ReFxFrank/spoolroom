import { describe, expect, it } from "vitest";
import { isHttpUrl, safeExternalHref } from "@/lib/safe-url";

describe("safeExternalHref", () => {
  it("allows absolute http(s) URLs", () => {
    expect(safeExternalHref("https://store.example.com/pla?x=1")).toBe("https://store.example.com/pla?x=1");
    expect(safeExternalHref("HTTP://example.com")).toBe("HTTP://example.com");
  });
  it("refuses every other scheme, relative paths and junk", () => {
    for (const bad of [
      "javascript:alert(1)",
      " javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      "data:text/html,<b>x</b>",
      "vbscript:x",
      "//example.com",
      "/catalog",
      "https://exa mple.com",
      "https://",
      "",
      null,
      undefined,
    ]) {
      expect(safeExternalHref(bad)).toBeNull();
      expect(isHttpUrl(bad)).toBe(false);
    }
  });
});
