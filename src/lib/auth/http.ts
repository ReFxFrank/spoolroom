// Helpers for the /api/auth route handlers.
import "server-only";
import { NextResponse } from "next/server";
import { getRelyingParty, type RelyingParty } from "./config";
import { checkRequestOrigin } from "./origin";
import { getSession } from "./session";
import type { AuthErrorBody, AuthSession } from "./types";

export const NO_STORE = { "Cache-Control": "no-store" } as const;

export function jsonError(status: number, error: string, headers?: Record<string, string>): NextResponse<AuthErrorBody> {
  return NextResponse.json({ error }, { status, headers: { ...NO_STORE, ...headers } });
}

export function json<T>(body: T, status = 200): NextResponse<T> {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

/** CSRF gate for state-changing routes. Returns a 403 response to send, or null to continue. */
export function rejectForeignOrigin(request: Request): NextResponse<AuthErrorBody> | null {
  const message = checkRequestOrigin(request.headers, { where: new URL(request.url).pathname });
  return message ? jsonError(403, message) : null;
}

/** Session gate for signed-in routes (the owner or a household member). */
export async function requireApiSession(): Promise<AuthSession | NextResponse<AuthErrorBody>> {
  const session = await getSession();
  return session ?? jsonError(401, "Not signed in.");
}

/** Message a household member gets from an owner-only route. */
export const OWNER_ONLY_MESSAGE = "Only the owner can do that.";

/** Session gate for owner-only routes (backups): 401 without a session, 403 for a household member. */
export async function requireApiOwner(): Promise<AuthSession | NextResponse<AuthErrorBody>> {
  const session = await getSession();
  if (!session) return jsonError(401, "Not signed in.");
  if (session.actor?.kind !== "owner") return jsonError(403, OWNER_ONLY_MESSAGE);
  return session;
}

/** Relying party for this request, or a 500 when WebAuthn is not configured. */
export function relyingPartyFor(request: Request): RelyingParty | NextResponse<AuthErrorBody> {
  const rp = getRelyingParty(request.headers.get("origin"));
  return rp ?? jsonError(500, "Passkeys are not configured on this server (set APP_URL and WEBAUTHN_RP_ID).");
}

/** Parses a JSON body, returning undefined for a missing or malformed body. */
/**
 * Like readJson, but stops reading past `maxBytes` (streamed, so a chunked body without a
 * Content-Length can't grow either). Returns "too_large" for an oversized body, undefined for
 * one that isn't JSON.
 */
export async function readJsonCapped(request: Request, maxBytes: number): Promise<unknown> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) return "too_large" as const;
  if (!request.body) return undefined;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      return "too_large" as const;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return undefined;
  }
}

export async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return undefined;
  }
}
