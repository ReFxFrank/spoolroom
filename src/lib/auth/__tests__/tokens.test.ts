import { describe, expect, it } from "vitest";
import { getClientIp, normalizeIpKey, ipGroupKey } from "../client-ip";
import { getSetupToken, verifySetupToken } from "../setup-token";
import { constantTimeEqual, generateToken, hashToken } from "../tokens";

describe("tokens", () => {
  it("generates 32-byte base64url tokens", () => {
    const token = generateToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(generateToken()).not.toBe(token);
  });

  it("hashes to SHA-256 hex", () => {
    expect(hashToken("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("compares in constant time regardless of length", () => {
    expect(constantTimeEqual("secret", "secret")).toBe(true);
    expect(constantTimeEqual("secret", "secreT")).toBe(false);
    expect(constantTimeEqual("secret", "secret-but-longer")).toBe(false);
    expect(constantTimeEqual("", "")).toBe(true);
  });
});

describe("setup token", () => {
  it("is disabled when SETUP_TOKEN is unset or blank", () => {
    expect(getSetupToken({})).toBeNull();
    expect(getSetupToken({ SETUP_TOKEN: "   " })).toBeNull();
    expect(getSetupToken({ SETUP_TOKEN: " abc123 " })).toBe("abc123");
  });

  it("never verifies while disabled", () => {
    expect(verifySetupToken("", null)).toBe(false);
    expect(verifySetupToken("anything", null)).toBe(false);
  });

  it("verifies exact matches, tolerating surrounding whitespace from copy-paste", () => {
    const expected = "4f2c9a0e1b";
    expect(verifySetupToken("4f2c9a0e1b", expected)).toBe(true);
    expect(verifySetupToken("  4f2c9a0e1b\n", expected)).toBe(true);
    expect(verifySetupToken("4f2c9a0e1c", expected)).toBe(false);
    expect(verifySetupToken("4f2c9a0e1", expected)).toBe(false);
    expect(verifySetupToken("", expected)).toBe(false);
  });
});

describe("getClientIp", () => {
  it("uses the right-most X-Forwarded-For entry (the one the proxy added)", () => {
    expect(getClientIp(new Headers({ "x-forwarded-for": "6.6.6.6, 203.0.113.9" }))).toBe("203.0.113.9");
    expect(getClientIp(new Headers({ "x-forwarded-for": "203.0.113.9" }))).toBe("203.0.113.9");
  });

  it("falls back to X-Real-IP, then a shared bucket", () => {
    expect(getClientIp(new Headers({ "x-real-ip": "198.51.100.4" }))).toBe("198.51.100.4");
    expect(getClientIp(new Headers())).toBe("unknown");
  });

  it("normalises the right-most entry", () => {
    expect(getClientIp(new Headers({ "x-forwarded-for": "6.6.6.6, ::ffff:203.0.113.9" }))).toBe("203.0.113.9");
    expect(getClientIp(new Headers({ "x-forwarded-for": "1.1.1.1, 2001:db8:abcd:12:1:2:3:4" }))).toBe("2001:db8:abcd:12::/64");
    expect(getClientIp(new Headers({ "x-forwarded-for": "1.1.1.1, not-an-ip" }))).toBe("unknown");
  });
});

describe("normalizeIpKey", () => {
  it("keeps IPv4 as is", () => {
    expect(normalizeIpKey("203.0.113.9")).toBe("203.0.113.9");
    expect(normalizeIpKey(" 203.0.113.9 ")).toBe("203.0.113.9");
  });

  it("maps IPv4-mapped IPv6 to IPv4, in dotted and hex notation", () => {
    expect(normalizeIpKey("::ffff:203.0.113.9")).toBe("203.0.113.9");
    expect(normalizeIpKey("::FFFF:203.0.113.9")).toBe("203.0.113.9");
    expect(normalizeIpKey("::ffff:cb00:7109")).toBe("203.0.113.9");
    expect(normalizeIpKey("0:0:0:0:0:ffff:cb00:7109")).toBe("203.0.113.9");
  });

  it("reduces IPv6 to its /64 so one subscriber gets one bucket", () => {
    const a = normalizeIpKey("2001:db8:abcd:12:1:2:3:4");
    const b = normalizeIpKey("2001:0db8:abcd:0012:ffff:ffff:ffff:ffff");
    expect(a).toBe("2001:db8:abcd:12::/64");
    expect(b).toBe(a);
    expect(normalizeIpKey("2001:db8:abcd:13::1")).toBe("2001:db8:abcd:13::/64");
    expect(normalizeIpKey("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(normalizeIpKey("::1")).toBe("0:0:0:0::/64");
    expect(normalizeIpKey("fe80::1%eth0")).toBe("fe80:0:0:0::/64");
    expect(normalizeIpKey("64:ff9b::192.0.2.33")).toBe("64:ff9b:0:0::/64");
  });

  it("tolerates brackets and ports", () => {
    expect(normalizeIpKey("[2001:db8:abcd:12::1]:443")).toBe("2001:db8:abcd:12::/64");
    expect(normalizeIpKey("[::ffff:203.0.113.9]")).toBe("203.0.113.9");
    expect(normalizeIpKey("203.0.113.9:51234")).toBe("203.0.113.9");
  });

  it("puts anything unparseable in the shared bucket", () => {
    for (const bad of ["", "   ", null, undefined, "unknown", "999.1.1.1", "1.2.3", "2001:db8::1::2", "x".repeat(500), "<script>"]) {
      expect(normalizeIpKey(bad)).toBe("unknown");
    }
  });
});

describe("ipGroupKey", () => {
  it("groups IPv6 /64 keys into their /48 and IPv4 into its /24", () => {
    expect(ipGroupKey("2001:db8:1:2::/64")).toBe("2001:db8:1::/48");
    expect(ipGroupKey("2001:db8:0:0::/64")).toBe("2001:db8:0::/48");
    expect(ipGroupKey("203.0.113.7")).toBe("203.0.113.0/24");
    expect(ipGroupKey("unknown")).toBe("unknown");
  });
});
