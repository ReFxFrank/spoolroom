import { describe, expect, it } from "vitest";
import { checkFetchUrl, isPublicAddress, PictureUrlError } from "../address";

describe("isPublicAddress", () => {
  it.each(["8.8.8.8", "1.1.1.1", "151.101.1.1", "2606:4700::1111", "2a00:1450:4001::200e"])("allows %s", (ip) => {
    expect(isPublicAddress(ip)).toBe(true);
  });
  it.each([
    "0.0.0.0",
    "10.1.2.3",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.10",
    "198.18.0.1",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "::ffff:127.0.0.1",
    "::ffff:10.0.0.1",
    "64:ff9b::a00:1",
    "2002:0a00:0001::1",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "ff02::1",
    "2001:db8::1",
    "not-an-ip",
  ])("refuses %s", (ip) => {
    expect(isPublicAddress(ip)).toBe(false);
  });
});

describe("checkFetchUrl (the SSRF guard's first gate)", () => {
  it("accepts a plain public https URL", () => {
    expect(checkFetchUrl("https://us.store.bambulab.com/products/pla-basic?id=1").hostname).toBe("us.store.bambulab.com");
  });
  it.each([
    ["http://shop.example.com/x", "http"],
    ["ftp://shop.example.com/x", "ftp"],
    ["file:///etc/passwd", "file"],
    ["https://user:pass@shop.example.com/x", "credentials"],
    ["https://shop.example.com:8443/x", "port"],
    ["https://localhost/x", "localhost"],
    ["https://app.localhost/x", ".localhost"],
    ["https://printer.local/x", ".local"],
    ["https://metadata.google.internal/x", ".internal"],
    ["https://nas.lan/x", ".lan"],
    ["https://intranet/x", "dotless"],
    ["https://127.0.0.1/x", "loopback literal"],
    ["https://[::1]/x", "ipv6 loopback literal"],
    ["https://169.254.169.254/latest/meta-data", "metadata literal"],
    ["https://10.0.0.5/x", "private literal"],
    ["https://0x7f000001/x", "hex ip"],
    [`https://shop.example.com/${"a".repeat(2100)}`, "too long"],
    ["not a url", "garbage"],
  ])("refuses %s (%s)", (url) => {
    expect(() => checkFetchUrl(url)).toThrow(PictureUrlError);
  });
});
