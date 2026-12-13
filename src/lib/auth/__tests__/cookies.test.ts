import { describe, expect, it } from "vitest";
import {
  challengeCookieName,
  challengeCookieOptions,
  expired,
  joinChallengeCookieName,
  joinChallengeCookieOptions,
  knownDeviceCookieName,
  knownDeviceCookieOptions,
  sessionCookieName,
  sessionCookieOptions,
} from "../cookies";

const prod = { NODE_ENV: "production" };
const dev = { NODE_ENV: "development" };

describe("cookie names", () => {
  it("uses __Host- / __Secure- prefixes in production", () => {
    expect(sessionCookieName(prod)).toBe("__Host-spoolroom_session");
    expect(knownDeviceCookieName(prod)).toBe("__Host-spoolroom_device");
    expect(challengeCookieName(prod)).toBe("__Secure-spoolroom_challenge");
  });

  it("uses plain names outside production (http://localhost can't set Secure prefixed cookies)", () => {
    expect(sessionCookieName(dev)).toBe("spoolroom_session");
    expect(knownDeviceCookieName(dev)).toBe("spoolroom_device");
    expect(challengeCookieName(dev)).toBe("spoolroom_challenge");
    expect(sessionCookieName({ NODE_ENV: "test" })).toBe("spoolroom_session");
  });

  it("gives __Host- cookies Secure and Path=/ (and never a Domain) in production", () => {
    for (const opts of [sessionCookieOptions(prod), knownDeviceCookieOptions(prod)]) {
      expect(opts).toMatchObject({ secure: true, path: "/", httpOnly: true, sameSite: "lax" });
      expect(opts).not.toHaveProperty("domain");
    }
    expect(challengeCookieOptions(prod)).toMatchObject({ secure: true, path: "/api/auth/passkey", sameSite: "strict" });
  });

  it("is not Secure in development", () => {
    expect(sessionCookieOptions(dev).secure).toBe(false);
    expect(knownDeviceCookieOptions(dev).secure).toBe(false);
    expect(challengeCookieOptions(dev).secure).toBe(false);
  });

  it("keeps the known-device cookie for 365 days (under the 400-day browser cap)", () => {
    expect(knownDeviceCookieOptions(prod).maxAge).toBe(365 * 24 * 60 * 60);
    expect(sessionCookieOptions(prod).maxAge).toBe(30 * 24 * 60 * 60);
  });

  it("expired() keeps every attribute so a prefixed cookie can actually be cleared", () => {
    expect(expired(sessionCookieOptions(prod))).toEqual({ ...sessionCookieOptions(prod), maxAge: 0 });
  });

  it("scopes the join challenge cookie to the join routes, under its own name", () => {
    expect(joinChallengeCookieName(prod)).toBe("__Secure-spoolroom_join_challenge");
    expect(joinChallengeCookieName(dev)).toBe("spoolroom_join_challenge");
    const opts = joinChallengeCookieOptions(prod);
    expect(opts).toMatchObject({ secure: true, httpOnly: true, sameSite: "strict", path: "/api/auth/join" });
    // Set by /api/auth/join/options, so its Path must cover /api/auth/join/complete.
    for (const route of ["/api/auth/join/options", "/api/auth/join/complete"]) expect(route.startsWith(`${opts.path}/`)).toBe(true);
  });
});
