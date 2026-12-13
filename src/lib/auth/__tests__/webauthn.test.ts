import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db/client";
import { authChallenges } from "@/db/schema/auth";
import { MAX_PENDING_CHALLENGES_PER_IP } from "../challenges";
import type { RelyingParty } from "../config";
import { createOwner, getOwner } from "../owner";
import { savePasskey } from "../passkeys";
import {
  authenticationResponseSchema,
  createAuthenticationOptions,
  createRegistrationOptions,
  registrationResponseSchema,
  verifyAuthentication,
  verifyRegistration,
} from "../webauthn";
import { createTestDb } from "./test-db";

// Spy on the verifier calls to check the user-verification flag we pass.
const verifierCalls = vi.hoisted(() => ({ authentication: [] as unknown[], registration: [] as unknown[] }));
vi.mock("@simplewebauthn/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@simplewebauthn/server")>();
  return {
    ...actual,
    verifyAuthenticationResponse: (opts: Parameters<typeof actual.verifyAuthenticationResponse>[0]) => {
      verifierCalls.authentication.push(opts);
      return actual.verifyAuthenticationResponse(opts);
    },
    verifyRegistrationResponse: (opts: Parameters<typeof actual.verifyRegistrationResponse>[0]) => {
      verifierCalls.registration.push(opts);
      return actual.verifyRegistrationResponse(opts);
    },
  };
});

const rp: RelyingParty = { rpID: "localhost", rpName: "SPOOLROOM", origin: "http://localhost:3000" };
const ip = "203.0.113.7";

describe("webauthn ceremonies", () => {
  let db: Db;
  beforeEach(async () => {
    db = (await createTestDb()).db;
  });

  it("refuses registration before setup", async () => {
    await expect(createRegistrationOptions(db, rp, { ip })).rejects.toThrow(/before setup/);
  });

  it("asks for a discoverable credential tied to the owner's stable user handle", async () => {
    createOwner(db, { passwordHash: "$argon2id$x" });
    savePasskey(db, {
      id: "existing-cred",
      publicKey: new Uint8Array([1]),
      counter: 0,
      transports: ["internal"],
      deviceType: "singleDevice",
      backedUp: false,
      nickname: "Mac passkey",
    });
    const { options, challengeId } = await createRegistrationOptions(db, rp, { ip });
    expect(options.rp).toEqual({ id: "localhost", name: "SPOOLROOM" });
    expect(options.user.id).toBe(getOwner(db)!.webauthnUserId);
    expect(options.authenticatorSelection).toMatchObject({ residentKey: "required", userVerification: "required" });
    expect(options.excludeCredentials?.map((c) => c.id)).toEqual(["existing-cred"]);
    const stored = db.select().from(authChallenges).all();
    expect(stored).toEqual([expect.objectContaining({ id: challengeId, challenge: options.challenge, purpose: "register" })]);
  });

  it("creates username-less authentication options that require user verification", async () => {
    const { options, challengeId } = (await createAuthenticationOptions(db, rp, { ip }))!;
    expect(options.rpId).toBe("localhost");
    expect(options.userVerification).toBe("required");
    expect(options.allowCredentials ?? []).toEqual([]);
    expect(db.select().from(authChallenges).all()[0]).toMatchObject({ id: challengeId, purpose: "authenticate", ip });
  });

  it("refuses more authentication options for an IP at its pending cap, but not for others", async () => {
    for (let i = 0; i < MAX_PENDING_CHALLENGES_PER_IP; i++) expect(await createAuthenticationOptions(db, rp, { ip: "6.6.6.6" })).not.toBeNull();
    expect(await createAuthenticationOptions(db, rp, { ip: "6.6.6.6" })).toBeNull();
    expect(await createAuthenticationOptions(db, rp, { ip })).not.toBeNull();
  });

  it("passes requireUserVerification: true to both verifiers", async () => {
    createOwner(db, { passwordHash: "$argon2id$x" });
    savePasskey(db, { id: "cred-a", publicKey: new Uint8Array([1]), counter: 0, transports: [], deviceType: "singleDevice", backedUp: false, nickname: "Key" });
    const auth = (await createAuthenticationOptions(db, rp, { ip }))!;
    const response = authenticationResponseSchema.parse({
      id: "cred-a",
      rawId: "cred-a",
      type: "public-key",
      clientExtensionResults: {},
      response: { clientDataJSON: "e30", authenticatorData: "AAAA", signature: "AAAA" },
    });
    expect(await verifyAuthentication(db, { rp, challengeId: auth.challengeId, response })).toEqual({ ok: false });
    expect(verifierCalls.authentication.at(-1)).toMatchObject({ requireUserVerification: true });

    const reg = await createRegistrationOptions(db, rp, { ip });
    const regResponse = registrationResponseSchema.parse({
      id: "new-cred",
      rawId: "new-cred",
      type: "public-key",
      clientExtensionResults: {},
      response: { clientDataJSON: "e30", attestationObject: "AAAA" },
    });
    expect(await verifyRegistration(db, { rp, challengeId: reg.challengeId, response: regResponse })).toEqual({
      ok: false,
      error: "The passkey could not be verified.",
    });
    expect(verifierCalls.registration.at(-1)).toMatchObject({ requireUserVerification: true });
  });

  it("fails closed for an unknown challenge or credential, and burns the challenge", async () => {
    createOwner(db, { passwordHash: "$argon2id$x" });
    const { challengeId } = (await createAuthenticationOptions(db, rp, { ip }))!;
    const response = authenticationResponseSchema.parse({
      id: "unknown-cred",
      rawId: "unknown-cred",
      type: "public-key",
      clientExtensionResults: {},
      response: { clientDataJSON: "e30", authenticatorData: "AAAA", signature: "AAAA" },
    });
    expect(await verifyAuthentication(db, { rp, challengeId, response })).toEqual({ ok: false });
    expect(db.select().from(authChallenges).all()).toHaveLength(0);
    expect(await verifyAuthentication(db, { rp, challengeId: "missing", response })).toEqual({ ok: false });
  });

  it("rejects malformed responses before they reach the verifier", () => {
    expect(authenticationResponseSchema.safeParse({ id: "a b", rawId: "x", type: "public-key" }).success).toBe(false);
  });
});
