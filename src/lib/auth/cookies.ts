// Cookie names and attribute builders. No Node-only imports: src/proxy.ts uses this.
//
// In production every auth cookie is Secure and carries a cookie prefix, so the browser itself
// refuses a copy set by a sibling subdomain or over plain HTTP:
//   session      __Host-spoolroom_session    (Secure, Path=/, no Domain)
//   known device __Host-spoolroom_device     (Secure, Path=/, no Domain)
//   challenge    __Secure-spoolroom_challenge (Secure, keeps its narrow Path)
// Outside production (http://localhost) the plain names are used, because prefixed cookies
// require Secure. The proxy, route handlers and server code all resolve names through here.
import { CHALLENGE_TTL_MS, KNOWN_DEVICE_TTL_MS, SESSION_TTL_MS } from "./constants";

type CookieEnv = Readonly<Record<string, string | undefined>>;

export type CookieOptions = {
  httpOnly: true;
  secure: boolean;
  sameSite: "lax" | "strict";
  path: string;
  maxAge: number;
};

/** Secure cookies (and therefore prefixed names) in production. */
export function secureCookiesEnabled(env: CookieEnv = process.env): boolean {
  return env.NODE_ENV === "production";
}

export function sessionCookieName(env: CookieEnv = process.env): string {
  return secureCookiesEnabled(env) ? "__Host-spoolroom_session" : "spoolroom_session";
}

export function knownDeviceCookieName(env: CookieEnv = process.env): string {
  return secureCookiesEnabled(env) ? "__Host-spoolroom_device" : "spoolroom_device";
}

/** Holds the id of the pending WebAuthn challenge row (never the challenge itself). */
export function challengeCookieName(env: CookieEnv = process.env): string {
  return secureCookiesEnabled(env) ? "__Secure-spoolroom_challenge" : "spoolroom_challenge";
}

/** Session: httpOnly, Secure in production, SameSite=Lax, Path=/, 30-day Max-Age. */
export function sessionCookieOptions(env: CookieEnv = process.env): CookieOptions {
  return { httpOnly: true, secure: secureCookiesEnabled(env), sameSite: "lax", path: "/", maxAge: Math.floor(SESSION_TTL_MS / 1000) };
}

/** Known device: httpOnly, Secure in production, SameSite=Lax, Path=/, 365-day Max-Age. */
export function knownDeviceCookieOptions(env: CookieEnv = process.env): CookieOptions {
  return {
    httpOnly: true,
    secure: secureCookiesEnabled(env),
    sameSite: "lax",
    path: "/",
    maxAge: Math.floor(KNOWN_DEVICE_TTL_MS / 1000),
  };
}

/** Pending WebAuthn challenge id; only ever sent to the passkey endpoints. */
export function challengeCookieOptions(env: CookieEnv = process.env): CookieOptions {
  return {
    httpOnly: true,
    secure: secureCookiesEnabled(env),
    sameSite: "strict",
    path: "/api/auth/passkey",
    maxAge: Math.floor(CHALLENGE_TTL_MS / 1000),
  };
}

/**
 * Pending WebAuthn challenge id of the household join flow (/api/auth/join/options sets it,
 * /api/auth/join/complete reads it). Its own name and Path, so it reaches the join routes and
 * never clobbers a passkey sign-in or registration challenge.
 */
export function joinChallengeCookieName(env: CookieEnv = process.env): string {
  return secureCookiesEnabled(env) ? "__Secure-spoolroom_join_challenge" : "spoolroom_join_challenge";
}

export function joinChallengeCookieOptions(env: CookieEnv = process.env): CookieOptions {
  return { ...challengeCookieOptions(env), path: "/api/auth/join" };
}

/** Same attributes with Max-Age=0, so a prefixed cookie is actually cleared (the browser rejects a
 *  __Host- / __Secure- deletion that lacks Secure or, for __Host-, Path=/). */
export function expired(options: CookieOptions): CookieOptions {
  return { ...options, maxAge: 0 };
}
