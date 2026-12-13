import { describe, expect, it } from "vitest";
import { getAllowedOrigins, getAppOrigin, getRelyingParty } from "../config";
import { isAllowedOrigin, isRequestOriginAllowed } from "../origin";

const prod = { NODE_ENV: "production", APP_URL: "https://spoolroom.my.test", WEBAUTHN_RP_ID: "spoolroom.my.test" };
const dev = { NODE_ENV: "development", APP_URL: "https://spoolroom.my.test" };

describe("allowed origins", () => {
  it("normalises APP_URL to an origin", () => {
    expect(getAppOrigin({ APP_URL: "https://spoolroom.my.test/some/path/" })).toBe("https://spoolroom.my.test");
    expect(getAppOrigin({ APP_URL: "not a url" })).toBeNull();
    expect(getAppOrigin({})).toBeNull();
  });

  it("allows only APP_URL in production", () => {
    expect(getAllowedOrigins(prod)).toEqual(["https://spoolroom.my.test"]);
  });

  it("adds localhost:3000 outside production", () => {
    expect(getAllowedOrigins(dev)).toEqual(["https://spoolroom.my.test", "http://localhost:3000", "http://127.0.0.1:3000"]);
  });

  it("allows nothing in production when APP_URL is missing", () => {
    expect(getAllowedOrigins({ NODE_ENV: "production" })).toEqual([]);
  });
});

describe("isAllowedOrigin", () => {
  const allowed = getAllowedOrigins(prod);

  it("accepts an exact match", () => {
    expect(isAllowedOrigin("https://spoolroom.my.test", allowed)).toBe(true);
  });

  it("rejects missing, opaque and look-alike origins", () => {
    expect(isAllowedOrigin(null, allowed)).toBe(false);
    expect(isAllowedOrigin(undefined, allowed)).toBe(false);
    expect(isAllowedOrigin("", allowed)).toBe(false);
    expect(isAllowedOrigin("null", allowed)).toBe(false);
    expect(isAllowedOrigin("http://spoolroom.my.test", allowed)).toBe(false);
    expect(isAllowedOrigin("https://spoolroom.my.test.evil.com", allowed)).toBe(false);
    expect(isAllowedOrigin("https://evil.my.test", allowed)).toBe(false);
    expect(isAllowedOrigin("https://spoolroom.my.test:8443", allowed)).toBe(false);
  });

  it("rejects localhost in production but accepts it in development", () => {
    const h = new Headers({ origin: "http://localhost:3000" });
    expect(isRequestOriginAllowed(h, prod)).toBe(false);
    expect(isRequestOriginAllowed(h, dev)).toBe(true);
  });
});

describe("getRelyingParty", () => {
  it("uses WEBAUTHN_RP_ID and APP_URL in production, whatever the request says", () => {
    expect(getRelyingParty("http://localhost:3000", prod)).toEqual({
      rpID: "spoolroom.my.test",
      rpName: "SPOOLROOM",
      origin: "https://spoolroom.my.test",
    });
  });

  it("falls back to the APP_URL host when WEBAUTHN_RP_ID is unset", () => {
    expect(getRelyingParty(null, { NODE_ENV: "production", APP_URL: "https://spool.example.com" })?.rpID).toBe("spool.example.com");
  });

  it("switches to rpID localhost for localhost requests in development", () => {
    expect(getRelyingParty("http://localhost:3000", { ...dev, WEBAUTHN_RP_NAME: "Spool Dev" })).toEqual({
      rpID: "localhost",
      rpName: "Spool Dev",
      origin: "http://localhost:3000",
    });
  });

  it("returns null when nothing is configured", () => {
    expect(getRelyingParty("https://spoolroom.my.test", { NODE_ENV: "production" })).toBeNull();
  });
});
