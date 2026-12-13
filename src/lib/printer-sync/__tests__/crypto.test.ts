import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decryptSecret, encryptSecret, loadSecretsKey, SecretDecryptError, secretsKeyMessage, secretsKeyProblem, TOKEN_AAD } from "../crypto";

const KEY_HEX = "a".repeat(64);

describe("secrets key", () => {
  it("accepts exactly 64 hex characters", () => {
    expect(secretsKeyProblem({ SPOOLROOM_SECRETS_KEY: KEY_HEX })).toBeNull();
    expect(secretsKeyProblem({ SPOOLROOM_SECRETS_KEY: ` ${"0F".repeat(32)} ` })).toBeNull();
    expect(secretsKeyProblem({})).toBe("missing");
    expect(secretsKeyProblem({ SPOOLROOM_SECRETS_KEY: "  " })).toBe("missing");
    expect(secretsKeyProblem({ SPOOLROOM_SECRETS_KEY: "abc" })).toBe("invalid");
    expect(secretsKeyProblem({ SPOOLROOM_SECRETS_KEY: "g".repeat(64) })).toBe("invalid");
    expect(loadSecretsKey({ SPOOLROOM_SECRETS_KEY: KEY_HEX })?.length).toBe(32);
    expect(loadSecretsKey({})).toBeNull();
  });

  it("explains a missing key without crashing or echoing a value", () => {
    expect(secretsKeyMessage("missing")).toMatch(/SPOOLROOM_SECRETS_KEY/);
    expect(secretsKeyMessage("invalid")).toMatch(/64 hex/);
  });
});

describe("AES-256-GCM secrets", () => {
  const key = randomBytes(32);

  it("round-trips and never contains the plaintext", () => {
    const token = "eyJhbGciOiJIUzI1NiJ9.fake.token-value";
    const blob = encryptSecret(token, key, TOKEN_AAD);
    expect(blob.startsWith("v1.")).toBe(true);
    expect(blob).not.toContain(token);
    expect(blob).not.toContain(Buffer.from(token).toString("base64url"));
    expect(decryptSecret(blob, key, TOKEN_AAD)).toBe(token);
  });

  it("uses a fresh IV each time", () => {
    expect(encryptSecret("same", key, TOKEN_AAD)).not.toBe(encryptSecret("same", key, TOKEN_AAD));
  });

  it("refuses a wrong key, wrong AAD, tampering or junk", () => {
    const blob = encryptSecret("secret", key, TOKEN_AAD);
    expect(() => decryptSecret(blob, randomBytes(32), TOKEN_AAD)).toThrow(SecretDecryptError);
    expect(() => decryptSecret(blob, key, "other-column")).toThrow(SecretDecryptError);
    const parts = blob.split(".");
    const ct = Buffer.from(parts[3], "base64url");
    ct[0] ^= 1;
    expect(() => decryptSecret([parts[0], parts[1], parts[2], ct.toString("base64url")].join("."), key, TOKEN_AAD)).toThrow(SecretDecryptError);
    expect(() => decryptSecret("plain-token", key, TOKEN_AAD)).toThrow(SecretDecryptError);
    expect(() => decryptSecret("v2.a.b.c", key, TOKEN_AAD)).toThrow(SecretDecryptError);
  });

  it("rejects a key of the wrong size", () => {
    expect(() => encryptSecret("x", randomBytes(16), TOKEN_AAD)).toThrow();
  });
});
