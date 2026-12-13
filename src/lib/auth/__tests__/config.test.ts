import { describe, expect, it, vi } from "vitest";
import { validateProductionConfig } from "../config";
import { FOREIGN_ORIGIN_MESSAGE, checkRequestOrigin } from "../origin";

describe("validateProductionConfig", () => {
  it("accepts the production setup", () => {
    expect(validateProductionConfig({ APP_URL: "https://spoolroom.my.test", WEBAUTHN_RP_ID: "spoolroom.my.test" })).toEqual([]);
  });

  it("accepts a registrable parent domain as RP ID, and a missing RP ID (falls back to the host)", () => {
    expect(validateProductionConfig({ APP_URL: "https://spoolroom.my.test", WEBAUTHN_RP_ID: "my.test" })).toEqual([]);
    expect(validateProductionConfig({ APP_URL: "https://spoolroom.my.test" })).toEqual([]);
  });

  it("accepts http only for loopback hosts (CI smoke test, local next start)", () => {
    expect(validateProductionConfig({ APP_URL: "http://localhost:3000", WEBAUTHN_RP_ID: "localhost" })).toEqual([]);
    expect(validateProductionConfig({ APP_URL: "http://spoolroom.my.test", WEBAUTHN_RP_ID: "spoolroom.my.test" })).toHaveLength(1);
  });

  it("rejects a missing or malformed APP_URL", () => {
    expect(validateProductionConfig({})[0]).toMatch(/APP_URL is not set/);
    expect(validateProductionConfig({ APP_URL: "   " })[0]).toMatch(/APP_URL is not set/);
    expect(validateProductionConfig({ APP_URL: "spoolroom" })[0]).toMatch(/not a valid URL/);
  });

  it.each(["evil.com", "gg", "my.test.evil", "other.my.test", "oolroom.my.test", "1.2.3.4"])(
    "rejects RP ID %s for https://spoolroom.my.test",
    (rpId) => {
      const problems = validateProductionConfig({ APP_URL: "https://spoolroom.my.test", WEBAUTHN_RP_ID: rpId });
      expect(problems).toHaveLength(1);
      expect(problems[0]).toMatch(/WEBAUTHN_RP_ID/);
    },
  );

  it("rejects a public suffix as the RP ID even though it is a parent of the host", () => {
    expect(
      validateProductionConfig({ APP_URL: "https://spoolroom.example.co.uk", WEBAUTHN_RP_ID: "co.uk" }),
    ).toHaveLength(1);
    expect(
      validateProductionConfig({ APP_URL: "https://spoolroom.example.co.uk", WEBAUTHN_RP_ID: "example.co.uk" }),
    ).toEqual([]);
    expect(validateProductionConfig({ APP_URL: "https://me.github.io", WEBAUTHN_RP_ID: "github.io" })).toHaveLength(1);
  });

  it("rejects an IP-address RP ID even when it equals the host", () => {
    expect(validateProductionConfig({ APP_URL: "http://127.0.0.1:3000", WEBAUTHN_RP_ID: "127.0.0.1" })).toHaveLength(1);
  });
});

describe("checkRequestOrigin", () => {
  const env = { NODE_ENV: "production", APP_URL: "https://spoolroom.my.test" };

  it("passes an allowed origin silently", () => {
    const log = vi.fn();
    expect(checkRequestOrigin(new Headers({ origin: "https://spoolroom.my.test" }), { where: "test", env, log })).toBeNull();
    expect(log).not.toHaveBeenCalled();
  });

  it("returns an honest message (not a password error) and logs the received origin", () => {
    const log = vi.fn();
    const message = checkRequestOrigin(new Headers({ origin: "http://192.168.1.103:3000" }), { where: "password sign-in", env, log });
    expect(message).toBe(FOREIGN_ORIGIN_MESSAGE);
    expect(message).toBe("This page was opened from an address SPOOLROOM isn't configured for.");
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toContain('"http://192.168.1.103:3000"');
    expect(log.mock.calls[0][0]).toContain("password sign-in");
  });

  it("logs a missing origin and escapes crafted values", () => {
    const log = vi.fn();
    expect(checkRequestOrigin(new Headers(), { where: "setup", env, log })).toBe(FOREIGN_ORIGIN_MESSAGE);
    expect(log.mock.calls[0][0]).toContain("origin null");
    checkRequestOrigin(new Headers({ origin: 'https://x"\\n[auth] forged' }), { where: "setup", env, log });
    expect(log.mock.calls[1][0]).toContain('\\"');
  });
});

describe("assertProductionConfig", () => {
  it("logs loudly and exits on a bad config, and does nothing on a good one", async () => {
    const { assertProductionConfig } = await import("../startup-check");
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    assertProductionConfig({ APP_URL: "https://spoolroom.my.test", WEBAUTHN_RP_ID: "spoolroom.my.test" });
    expect(exit).not.toHaveBeenCalled();
    assertProductionConfig({ APP_URL: "http://spoolroom.my.test", WEBAUTHN_RP_ID: "evil.com" });
    expect(exit).toHaveBeenCalledWith(1);
    expect(error.mock.calls[0][0]).toMatch(/refusing to start[\s\S]*APP_URL must use https[\s\S]*WEBAUTHN_RP_ID/);
    exit.mockRestore();
    error.mockRestore();
  });
});
