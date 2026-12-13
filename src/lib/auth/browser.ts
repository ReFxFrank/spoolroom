// Browser-side passkey helpers for client components. No server imports, no secrets.
import {
  WebAuthnAbortService,
  WebAuthnError,
  browserSupportsWebAuthn,
  browserSupportsWebAuthnAutofill,
  startAuthentication,
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import type { PasskeySummary } from "./types";

export { WebAuthnAbortService, browserSupportsWebAuthn, browserSupportsWebAuthnAutofill };

/** A non-2xx response from an /api/auth route, carrying the server's user-facing message. */
export class AuthRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** The form field the server blamed (join routes), when it named one. */
    readonly field?: string,
  ) {
    super(message);
    this.name = "AuthRequestError";
  }
}

async function postJson<T>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "same-origin",
    cache: "no-store",
  });
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const message =
      data && typeof data === "object" && "error" in data && typeof data.error === "string"
        ? data.error
        : "Something went wrong. Try again.";
    const field = data && typeof data === "object" && "field" in data && typeof data.field === "string" ? data.field : undefined;
    throw new AuthRequestError(message, res.status, field);
  }
  return data as T;
}

/**
 * Runs a passkey sign-in and returns where to go next. With `autofill`, it waits for the user to
 * pick a passkey from the password field's autofill menu (conditional UI) instead of opening a modal.
 */
export async function signInWithPasskey(opts: { next: string; autofill?: boolean }): Promise<string> {
  const optionsJSON = await postJson<PublicKeyCredentialRequestOptionsJSON>("/api/auth/passkey/authenticate/options");
  const response = await startAuthentication({ optionsJSON, useBrowserAutofill: opts.autofill ?? false });
  const result = await postJson<{ ok: true; redirectTo: string }>("/api/auth/passkey/authenticate/verify", {
    response,
    next: opts.next,
  });
  return result.redirectTo;
}

/**
 * Accepts a household invite: with `withPasskey`, creates the passkey first (the OS prompt), then
 * sends it with the optional password. Returns where to go next. Server refusals arrive as
 * AuthRequestError, with `field` naming the input to fix.
 */
export async function joinHousehold(input: {
  token: string;
  loginName: string;
  password: string;
  confirm: string;
  withPasskey: boolean;
  nickname?: string;
}): Promise<string> {
  let passkey: { response: unknown; nickname?: string } | undefined;
  if (input.withPasskey) {
    const optionsJSON = await postJson<PublicKeyCredentialCreationOptionsJSON>("/api/auth/join/options", {
      token: input.token,
      loginName: input.loginName,
    });
    const response = await startRegistration({ optionsJSON });
    const nickname = input.nickname?.trim();
    passkey = { response, ...(nickname ? { nickname } : {}) };
  }
  const result = await postJson<{ ok: true; redirectTo: string }>("/api/auth/join/complete", {
    token: input.token,
    loginName: input.loginName,
    ...(input.password ? { password: input.password, confirm: input.confirm } : {}),
    ...(passkey ? { passkey } : {}),
  });
  return result.redirectTo;
}

/** Registers a new passkey for the signed-in person (the owner or a household member). */
export async function addPasskey(nickname?: string): Promise<PasskeySummary> {
  const optionsJSON = await postJson<PublicKeyCredentialCreationOptionsJSON>("/api/auth/passkey/register/options");
  const response = await startRegistration({ optionsJSON });
  const trimmed = nickname?.trim();
  const result = await postJson<{ passkey: PasskeySummary }>("/api/auth/passkey/register/verify", {
    response,
    ...(trimmed ? { nickname: trimmed } : {}),
  });
  return result.passkey;
}

/** True when the user dismissed the OS prompt or another ceremony replaced this one. */
export function isPasskeyCancellation(error: unknown): boolean {
  if (error instanceof WebAuthnError) {
    if (error.code === "ERROR_CEREMONY_ABORTED") return true;
    return error.name === "NotAllowedError" || error.name === "AbortError";
  }
  return error instanceof Error && (error.name === "NotAllowedError" || error.name === "AbortError");
}

export function describePasskeyError(error: unknown): string {
  if (error instanceof AuthRequestError) return error.message;
  if (error instanceof WebAuthnError) {
    switch (error.code) {
      case "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED":
        return "This device already has a SPOOLROOM passkey.";
      case "ERROR_INVALID_DOMAIN":
      case "ERROR_INVALID_RP_ID":
        return "Passkeys don't work on this address. Open SPOOLROOM at its HTTPS address (or http://localhost in development).";
      case "ERROR_AUTHENTICATOR_MISSING_DISCOVERABLE_CREDENTIAL_SUPPORT":
        return "This authenticator can't store a passkey. Try your phone or computer's built-in passkeys.";
      default:
        break;
    }
  }
  if (isPasskeyCancellation(error)) return "Passkey request was cancelled or timed out.";
  return "Passkey request failed. Try again or use your password.";
}
