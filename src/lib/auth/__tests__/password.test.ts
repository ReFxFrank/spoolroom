import { describe, expect, it } from "vitest";
import { hashPassword, passwordSchema, verifyAgainstDummy, verifyPassword } from "../password";

describe("password hashing", () => {
  it("produces an argon2id PHC string with the configured cost", async () => {
    const hash = await hashPassword("correct horse battery staple");
    expect(hash.startsWith("$argon2id$v=19$m=19456,t=2,p=1$")).toBe(true);
  });

  it("salts every hash", async () => {
    const [a, b] = await Promise.all([hashPassword("same password!!"), hashPassword("same password!!")]);
    expect(a).not.toBe(b);
  });

  it("verifies the right password and rejects others", async () => {
    const hash = await hashPassword("correct horse battery staple");
    expect(await verifyPassword(hash, "correct horse battery staple")).toBe(true);
    expect(await verifyPassword(hash, "correct horse battery stapl")).toBe(false);
    expect(await verifyPassword(hash, "")).toBe(false);
  });

  it("returns false instead of throwing for a malformed hash", async () => {
    expect(await verifyPassword("not-a-hash", "whatever password")).toBe(false);
  });

  it("dummy verification always fails", async () => {
    expect(await verifyAgainstDummy("spoolroom-dummy-password-for-timing")).toBe(false);
  });
});

describe("passwordSchema", () => {
  it("requires at least 12 characters", () => {
    expect(passwordSchema.safeParse("elevenchars").success).toBe(false);
    expect(passwordSchema.safeParse("twelve chars").success).toBe(true);
  });

  it("caps length", () => {
    expect(passwordSchema.safeParse("x".repeat(257)).success).toBe(false);
    expect(passwordSchema.safeParse("x".repeat(256)).success).toBe(true);
  });
});
