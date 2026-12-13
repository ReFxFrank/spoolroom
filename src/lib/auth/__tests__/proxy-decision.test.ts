import { describe, expect, it, vi } from "vitest";
import { decideProxy, loginRedirectLocation } from "../proxy-decision";

const valid = (token: string) => token === "good-token";
const base = { search: "", method: "GET", validate: valid };

describe("decideProxy", () => {
  it("lets public paths through without consulting the validator", () => {
    const validate = vi.fn(() => false);
    for (const pathname of ["/login", "/setup/passkey", "/api/health", "/api/auth/passkey/authenticate/options", "/offline", "/sw.js"]) {
      expect(decideProxy({ ...base, pathname, token: "junk", validate })).toEqual({ kind: "pass" });
    }
    expect(validate).not.toHaveBeenCalled();
  });

  it("redirects a page request with no cookie to /login with next, without touching cookies", () => {
    expect(decideProxy({ ...base, pathname: "/inventory", search: "?material=PLA", token: undefined })).toEqual({
      kind: "redirect",
      location: "/login?next=%2Finventory%3Fmaterial%3DPLA",
      clearCookie: false,
    });
    expect(decideProxy({ ...base, pathname: "/", token: undefined })).toEqual({ kind: "redirect", location: "/login", clearCookie: false });
  });

  it("treats a junk or expired cookie like no cookie, and clears it (never refreshes it)", () => {
    expect(decideProxy({ ...base, pathname: "/inventory", token: "junk" })).toEqual({
      kind: "redirect",
      location: "/login?next=%2Finventory",
      clearCookie: true,
    });
  });

  it("answers /api/* without a valid session with 401, clearing a junk cookie", () => {
    expect(decideProxy({ ...base, pathname: "/api/spools", token: undefined })).toEqual({ kind: "unauthorized", clearCookie: false });
    expect(decideProxy({ ...base, pathname: "/api/spools", method: "POST", token: "junk" })).toEqual({
      kind: "unauthorized",
      clearCookie: true,
    });
  });

  it("passes a valid session and refreshes the cookie only on page GETs", () => {
    expect(decideProxy({ ...base, pathname: "/inventory", token: "good-token" })).toEqual({ kind: "pass-refresh", token: "good-token" });
    expect(decideProxy({ ...base, pathname: "/inventory", method: "POST", token: "good-token" })).toEqual({ kind: "pass" });
    expect(decideProxy({ ...base, pathname: "/api/spools", token: "good-token" })).toEqual({ kind: "pass" });
  });

  it("fails closed without clearing the cookie when the session store throws", () => {
    const validate = () => {
      throw new Error("SQLITE_BUSY");
    };
    expect(decideProxy({ ...base, pathname: "/inventory", token: "good-token", validate })).toEqual({ kind: "unavailable" });
  });

  it("builds the login location", () => {
    expect(loginRedirectLocation("/spools/S-0042", "")).toBe("/login?next=%2Fspools%2FS-0042");
  });
});
