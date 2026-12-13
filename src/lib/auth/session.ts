// Next-bound session API. Shared contract: getSession() / requireSession() / requireOwner().
import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { cache } from "react";
import { getDb } from "@/db/client";
import { OWNER_ACTOR, type Actor } from "./actor";
import { expired, knownDeviceCookieName, knownDeviceCookieOptions, sessionCookieName, sessionCookieOptions } from "./cookies";
import { isKnownDeviceToken, isKnownDeviceTokenFor, rememberDevice } from "./known-device";
import { createSession, deleteSessionByToken, validateSessionToken } from "./session-store";
import type { AuthSession } from "./types";

export type { AuthSession } from "./types";
export type { Actor } from "./actor";

/** Where requireOwner() sends a member who reached an owner-only page or action. */
export const OWNER_ONLY_REDIRECT = "/settings?owner-only=1";

/**
 * The current session, validated against the database, or null. Carries the actor: the owner or a
 * household member. Reads cookies(), so under cacheComponents callers must sit inside a <Suspense>
 * boundary (or a route handler / action). Deduplicated per request with React cache().
 */
export const getSession = cache(async (): Promise<AuthSession | null> => {
  const token = (await cookies()).get(sessionCookieName())?.value;
  if (!token) return null;
  // Wait for the real request before the synchronous better-sqlite3 lookup and its new Date():
  // under cacheComponents, sync I/O during a (runtime) prerender is an error.
  await connection();
  return validateSessionToken(getDb(), token);
});

/** Like getSession() but redirects to /login when there is no valid session. */
export async function requireSession(): Promise<AuthSession> {
  const session = await getSession();
  if (!session) redirect("/login");
  return session;
}

/**
 * For owner-only pages and Server Actions (people, backups, label-photo settings, and the Phase 5
 * Bambu printer connection): redirects to /login without a session and to Settings with an
 * "only the owner" note for a household member. Route handlers use requireApiOwner() (http.ts).
 */
export async function requireOwner(): Promise<AuthSession> {
  const session = await requireSession();
  if (session.actor?.kind !== "owner") redirect(OWNER_ONLY_REDIRECT);
  return session;
}

/**
 * Creates a session for `actor` (default the owner) and sets the cookie, and marks this browser as
 * a known device (see known-device.ts). Only callable from a Server Action or Route Handler
 * (cookies cannot be set while rendering). Any session the browser already had is revoked.
 */
export async function startSession(userAgent: string | null, actor: Actor = OWNER_ACTOR): Promise<AuthSession> {
  const store = await cookies();
  const db = getDb();
  const previous = store.get(sessionCookieName())?.value;
  if (previous) deleteSessionByToken(db, previous);
  const { token, session } = createSession(db, { userAgent, actor });
  store.set(sessionCookieName(), token, sessionCookieOptions());

  const deviceToken = rememberDevice(db, {
    existingToken: store.get(knownDeviceCookieName())?.value,
    userAgent,
    memberId: actor.kind === "member" ? actor.memberId : null,
  });
  store.set(knownDeviceCookieName(), deviceToken, knownDeviceCookieOptions());
  return session;
}

/**
 * True when the request carries a valid known-device cookie. Pass `account` (memberId, null = the
 * owner) to require that the device belongs to that account: sign-in rate limiting does, so a
 * member's phone is no known device for the owner's password. Action / Route Handler only.
 */
export async function isKnownDeviceRequest(account?: { memberId: number | null }): Promise<boolean> {
  const token = (await cookies()).get(knownDeviceCookieName())?.value;
  return account ? isKnownDeviceTokenFor(getDb(), token, account.memberId) : isKnownDeviceToken(getDb(), token);
}

/**
 * Deletes the session row and clears the session cookie. The known-device cookie is kept on
 * purpose: signing out doesn't make this browser a stranger. Server Action / Route Handler only.
 */
export async function endSession(): Promise<void> {
  const store = await cookies();
  const token = store.get(sessionCookieName())?.value;
  if (token) deleteSessionByToken(getDb(), token);
  store.set(sessionCookieName(), "", expired(sessionCookieOptions()));
}
