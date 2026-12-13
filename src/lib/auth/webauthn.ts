// WebAuthn ceremonies (passkey registration and sign-in) on top of @simplewebauthn/server.
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { z } from "zod";
import type { Db } from "@/db/client";
import {
  MAX_PENDING_CHALLENGES_PER_GROUP,
  MAX_PENDING_CHALLENGES_PER_IP,
  consumeChallenge,
  storeChallenge,
} from "./challenges";
import type { RelyingParty } from "./config";
import { OWNER_ACTOR, type Actor } from "./actor";
import { getActiveMember, type VerifiedPasskey } from "./household";
import { getOwner } from "./owner";
import { defaultPasskeyNickname, getCredential, listPasskeys, recordPasskeyUse, savePasskey } from "./passkeys";
import type { PasskeySummary } from "./types";

/** Shown in the OS passkey picker for the owner (the account from /setup). */
const OWNER_WEBAUTHN_USER_NAME = "spoolroom";
const OWNER_WEBAUTHN_USER_DISPLAY_NAME = "SPOOLROOM owner";

const b64url = z.string().min(1).max(16_384).regex(/^[A-Za-z0-9_-]+$/, "Expected base64url");

const clientExtensionResults = z.record(z.string(), z.unknown());

/** Shape check before handing the body to SimpleWebAuthn, which does the cryptographic checks. */
export const registrationResponseSchema = z.object({
  id: b64url,
  rawId: b64url,
  type: z.literal("public-key"),
  authenticatorAttachment: z.enum(["platform", "cross-platform"]).optional(),
  clientExtensionResults,
  response: z.object({
    clientDataJSON: b64url,
    attestationObject: b64url,
    authenticatorData: b64url.optional(),
    transports: z.array(z.string().max(32)).max(10).optional(),
    publicKeyAlgorithm: z.number().int().optional(),
    publicKey: b64url.optional(),
  }),
});

export const authenticationResponseSchema = z.object({
  id: b64url,
  rawId: b64url,
  type: z.literal("public-key"),
  authenticatorAttachment: z.enum(["platform", "cross-platform"]).optional(),
  clientExtensionResults,
  response: z.object({
    clientDataJSON: b64url,
    authenticatorData: b64url,
    signature: b64url,
    userHandle: b64url.optional(),
  }),
});

const KNOWN_TRANSPORTS = new Set(["ble", "cable", "hybrid", "internal", "nfc", "smart-card", "usb"]);

function cleanTransports(transports: readonly string[] | undefined): string[] {
  return (transports ?? []).filter((t) => KNOWN_TRANSPORTS.has(t));
}

type ExcludeOrAllow = { id: string; transports?: string[] }[];

/** Passkey options shared by every registration: a discoverable, user-verified credential. */
async function registrationOptionsFor(
  rp: RelyingParty,
  user: { webauthnUserId: string; name: string; displayName: string },
  excludeCredentials: ExcludeOrAllow,
): Promise<PublicKeyCredentialCreationOptionsJSON> {
  return generateRegistrationOptions({
    rpName: rp.rpName,
    rpID: rp.rpID,
    userName: user.name,
    userDisplayName: user.displayName,
    userID: new Uint8Array(Buffer.from(user.webauthnUserId, "base64url")),
    attestationType: "none",
    excludeCredentials,
    // A passkey is the whole credential here (no username, no second factor), so the authenticator
    // must verify the user (biometric or device PIN), not just test for presence.
    authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "required" },
  });
}

/**
 * Starts adding a passkey for the signed-in person: the owner (default) or a household member, each
 * with their own stable user handle, excluding only their own existing passkeys.
 */
export async function createRegistrationOptions(
  db: Db,
  rp: RelyingParty,
  opts: { ip: string; now?: Date; actor?: Actor },
): Promise<{ options: PublicKeyCredentialCreationOptionsJSON; challengeId: string }> {
  const actor = opts.actor ?? OWNER_ACTOR;
  const owner = getOwner(db);
  if (!owner) throw new Error("Cannot register a passkey before setup.");
  let user: { webauthnUserId: string; name: string; displayName: string };
  let memberId: number | null = null;
  if (actor.kind === "member") {
    const member = getActiveMember(db, actor.memberId);
    if (!member) throw new Error("That account no longer exists.");
    user = { webauthnUserId: member.webauthnUserId, name: member.loginName, displayName: member.displayName };
    memberId = member.id;
  } else {
    user = { webauthnUserId: owner.webauthnUserId, name: OWNER_WEBAUTHN_USER_NAME, displayName: OWNER_WEBAUTHN_USER_DISPLAY_NAME };
  }
  const excludeCredentials: ExcludeOrAllow = listPasskeys(db, memberId).map((p) => ({ id: p.id, transports: p.transports }));
  const options = await registrationOptionsFor(rp, user, excludeCredentials);
  // Signed-in route (requires a session), so trusted: no caps beyond the hard ceiling.
  const challengeId = storeChallenge(db, {
    challenge: options.challenge,
    purpose: "register",
    ip: opts.ip,
    trusted: true,
    now: opts.now,
  });
  if (!challengeId) throw new Error("Could not store the passkey challenge.");
  return { options, challengeId };
}

/**
 * Starts creating a passkey on the join page, before the member exists. The user handle is the one
 * fixed on the invite (it becomes the member's), and the request comes from a stranger, so the
 * per-IP and per-network challenge caps apply. Null when those caps refuse it (the caller answers 429).
 */
export async function createJoinRegistrationOptions(
  db: Db,
  rp: RelyingParty,
  opts: { ip: string; webauthnUserId: string; loginName: string; displayName: string; now?: Date },
): Promise<{ options: PublicKeyCredentialCreationOptionsJSON; challengeId: string } | null> {
  const options = await registrationOptionsFor(
    rp,
    { webauthnUserId: opts.webauthnUserId, name: opts.loginName, displayName: opts.displayName },
    [],
  );
  const challengeId = storeChallenge(db, {
    challenge: options.challenge,
    purpose: "register",
    ip: opts.ip,
    maxPerIp: MAX_PENDING_CHALLENGES_PER_IP,
    maxPerGroup: MAX_PENDING_CHALLENGES_PER_GROUP,
    now: opts.now,
  });
  return challengeId ? { options, challengeId } : null;
}

const ALREADY_REGISTERED = "That passkey is already registered.";

export type RegistrationCheck = { ok: true; passkey: VerifiedPasskey } | { ok: false; error: string };

/**
 * Consumes the register challenge and runs SimpleWebAuthn's checks, without storing anything:
 * returns the verified credential (with a nickname) for the caller to save. Refuses a credential
 * id that is already stored.
 */
export async function checkRegistrationResponse(
  db: Db,
  input: {
    rp: RelyingParty;
    challengeId: string | null | undefined;
    response: RegistrationResponseJSON;
    nickname?: string | null;
    userAgent?: string | null;
    now?: Date;
  },
): Promise<RegistrationCheck> {
  const now = input.now ?? new Date();
  const expectedChallenge = consumeChallenge(db, { id: input.challengeId, purpose: "register", now });
  if (!expectedChallenge) return { ok: false, error: "The passkey request expired. Try again." };

  let verification: Awaited<ReturnType<typeof verifyRegistrationResponse>>;
  try {
    verification = await verifyRegistrationResponse({
      response: input.response,
      expectedChallenge,
      expectedOrigin: input.rp.origin,
      expectedRPID: input.rp.rpID,
      requireUserVerification: true,
    });
  } catch {
    return { ok: false, error: "The passkey could not be verified." };
  }
  if (!verification.verified) return { ok: false, error: "The passkey could not be verified." };

  const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
  if (getCredential(db, credential.id)) return { ok: false, error: ALREADY_REGISTERED };
  return {
    ok: true,
    passkey: {
      id: credential.id,
      publicKey: credential.publicKey,
      counter: credential.counter,
      transports: cleanTransports(input.response.response.transports ?? credential.transports),
      deviceType: credentialDeviceType,
      backedUp: credentialBackedUp,
      nickname: input.nickname?.trim() || defaultPasskeyNickname(input.userAgent),
    },
  };
}

export type RegistrationResult = { ok: true; passkey: PasskeySummary } | { ok: false; error: string };

/** Verifies and stores a new passkey for the signed-in person (`actor`, default the owner). */
export async function verifyRegistration(
  db: Db,
  input: {
    rp: RelyingParty;
    challengeId: string | null | undefined;
    response: RegistrationResponseJSON;
    nickname?: string | null;
    userAgent?: string | null;
    now?: Date;
    actor?: Actor;
  },
): Promise<RegistrationResult> {
  const now = input.now ?? new Date();
  const checked = await checkRegistrationResponse(db, { ...input, now });
  if (!checked.ok) return checked;
  const actor = input.actor ?? OWNER_ACTOR;
  if (actor.kind === "member" && !getActiveMember(db, actor.memberId)) return { ok: false, error: "That account no longer exists." };
  // savePasskey returns null if a concurrent request stored the same credential first.
  const passkey = savePasskey(db, { ...checked.passkey, memberId: actor.kind === "member" ? actor.memberId : null, now });
  return passkey ? { ok: true, passkey } : { ok: false, error: ALREADY_REGISTERED };
}

/**
 * Starts a passkey sign-in. Returns null when the request is refused (the caller answers 429): a
 * stranger whose IP or network block holds too many unexpired challenges, or a full table. A known
 * device (`trusted`) is never refused by those caps, so a flood cannot block the owner's passkey.
 */
export async function createAuthenticationOptions(
  db: Db,
  rp: RelyingParty,
  opts: { ip: string; trusted?: boolean; now?: Date },
): Promise<{ options: PublicKeyCredentialRequestOptionsJSON; challengeId: string } | null> {
  // No allowCredentials: discoverable credentials let the browser offer the passkey without a username.
  const options = await generateAuthenticationOptions({ rpID: rp.rpID, userVerification: "required" });
  const challengeId = storeChallenge(db, {
    challenge: options.challenge,
    purpose: "authenticate",
    ip: opts.ip,
    trusted: opts.trusted,
    maxPerIp: MAX_PENDING_CHALLENGES_PER_IP,
    maxPerGroup: MAX_PENDING_CHALLENGES_PER_GROUP,
    now: opts.now,
  });
  return challengeId ? { options, challengeId } : null;
}

export type AuthenticationResult = { ok: true; credentialId: string; actor: Actor } | { ok: false };

export async function verifyAuthentication(
  db: Db,
  input: { rp: RelyingParty; challengeId: string | null | undefined; response: AuthenticationResponseJSON; now?: Date },
): Promise<AuthenticationResult> {
  const now = input.now ?? new Date();
  const expectedChallenge = consumeChallenge(db, { id: input.challengeId, purpose: "authenticate", now });
  if (!expectedChallenge) return { ok: false };

  const owner = getOwner(db);
  const stored = getCredential(db, input.response.id);
  if (!owner || !stored) return { ok: false };
  // The credential row decides who signs in: the owner (member_id null) or a current member.
  let actor: Actor = OWNER_ACTOR;
  let expectedUserHandle = owner.webauthnUserId;
  if (stored.memberId !== null) {
    const member = getActiveMember(db, stored.memberId);
    if (!member) return { ok: false };
    actor = { kind: "member", memberId: member.id, displayName: member.displayName };
    expectedUserHandle = member.webauthnUserId;
  }
  // A discoverable credential reports the user handle it was created with; it must match its owner.
  const userHandle = input.response.response.userHandle;
  if (userHandle && userHandle !== expectedUserHandle) return { ok: false };

  try {
    const verification = await verifyAuthenticationResponse({
      response: input.response,
      expectedChallenge,
      expectedOrigin: input.rp.origin,
      expectedRPID: input.rp.rpID,
      credential: {
        id: stored.id,
        publicKey: new Uint8Array(stored.publicKey),
        counter: stored.counter,
        transports: stored.transports,
      },
      requireUserVerification: true,
    });
    if (!verification.verified) return { ok: false };
    recordPasskeyUse(db, stored.id, {
      counter: verification.authenticationInfo.newCounter,
      backedUp: verification.authenticationInfo.credentialBackedUp,
      now,
    });
    return { ok: true, credentialId: stored.id, actor };
  } catch {
    // Bad signature, counter regression, wrong origin/RP: all collapse to a generic failure.
    return { ok: false };
  }
}
