import { describe, expect, it } from "vitest";
import { isPublicPath } from "../public-paths";
import { safeNextPath } from "../redirect";

describe("isPublicPath", () => {
  it.each([
    "/login",
    "/setup",
    "/setup/passkey",
    // Household invites: the page and its two routes check the token themselves.
    "/join/abc_DEF-123",
    "/api/auth/join/options",
    "/api/auth/join/complete",
    // Owner recovery: the page and its Server Action check the server-made link themselves.
    "/recover/abc_DEF-123",
    "/api/auth/logout",
    "/api/auth/passkey/authenticate/options",
    "/api/health",
    // Roku TV API: bearer / poll token, never a session cookie (docs/tv-api.md).
    "/api/tv/pair/start",
    "/api/tv/pair/poll",
    "/api/tv/dashboard",
    "/api/tv/unpair",
    // The TV checks a typed-in address is SPOOLROOM before pairing.
    "/api/tv/hello",
    "/api/tv/pictures/0123456789abcdef0123456789abcdef",
    // Home Assistant feed: its own read-only bearer token (docs/home-assistant.md).
    "/api/ha/v1/state",
    "/manifest.webmanifest",
    "/sw.js",
    "/sw.js.map",
    "/serwist/sw.js",
    "/icons/icon-192.png",
    // The service worker precaches the decoder while installing signed out.
    "/wasm/zxing_reader-2.1.2.wasm",
    "/favicon.ico",
    "/apple-touch-icon.png",
    "/offline",
    "/_next/static/chunk.js",
    "/robots.txt",
    "/icon.png",
    "/apple-icon.png",
  ])("allows %s", (path) => expect(isPublicPath(path)).toBe(true));

  it.each(["/", "/inventory", "/loginx", "/login-other", "/api/spools", "/api/healthz", "/api/authx", "/setupx", "/icons-secret", "/wasmx", "/wasm-secret", "/joinx", "/join-other", "/recoverx", "/recover-other", "/settings/people", "/api/tvx", "/api/tv-secret", "/api/hax", "/api/ha-secret", "/settings/home-assistant"])(
    "protects %s",
    (path) => expect(isPublicPath(path)).toBe(false),
  );
});

describe("safeNextPath", () => {
  it("keeps same-site paths with query and hash", () => {
    expect(safeNextPath("/inventory?material=PLA#top")).toBe("/inventory?material=PLA#top");
    expect(safeNextPath("/spools/S-0042")).toBe("/spools/S-0042");
  });

  it.each([
    undefined,
    null,
    42,
    "",
    "inventory",
    "//evil.com",
    "/\\evil.com",
    "/\\/evil.com",
    "https://evil.com",
    "javascript:alert(1)",
    "/foo\nbar",
    "/login",
    "/login?next=/x",
    "/setup",
    "/setup/passkey",
    "/api/auth/logout",
    "/join/abc",
  ])("falls back to / for %j", (value) => expect(safeNextPath(value)).toBe("/"));
});
