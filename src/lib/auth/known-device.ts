// Known devices: browsers that signed in successfully before. Pure functions over a Db handle.
// A valid known-device token exempts a password attempt from the GLOBAL failure cap only, and only
// for the account the device belongs to (known_devices.member_id, null = the owner): a member's
// phone gets no exemption when guessing the owner's password. The per-IP limit always applies (see
// rate-limit.ts).
import { eq, isNull, lt } from "drizzle-orm";
import type { Db } from "@/db/client";
import { knownDevices } from "@/db/schema/auth";
import { KNOWN_DEVICE_TTL_MS } from "./constants";
import { generateToken, hashToken } from "./tokens";

/** Real tokens are 43 chars; anything much longer is not worth hashing. */
const MAX_TOKEN_LENGTH = 128;

/** True when the token belongs to an unexpired known device (of anybody). Read-only. */
export function isKnownDeviceToken(db: Db, token: string | null | undefined, now: Date = new Date()): boolean {
  return knownDeviceOwner(db, token, now) !== undefined;
}

/**
 * Whose unexpired known device the token is: `{ memberId }` (null = the owner), or undefined for
 * an unknown, expired or malformed token. Read-only.
 */
export function knownDeviceOwner(
  db: Db,
  token: string | null | undefined,
  now: Date = new Date(),
): { memberId: number | null } | undefined {
  if (!token || token.length > MAX_TOKEN_LENGTH) return undefined;
  const row = db
    .select({ expiresAt: knownDevices.expiresAt, memberId: knownDevices.memberId })
    .from(knownDevices)
    .where(eq(knownDevices.id, hashToken(token)))
    .get();
  if (!row || row.expiresAt.getTime() <= now.getTime()) return undefined;
  return { memberId: row.memberId };
}

/** True when the token is an unexpired known device of this account (`memberId` null = the owner). */
export function isKnownDeviceTokenFor(
  db: Db,
  token: string | null | undefined,
  memberId: number | null,
  now: Date = new Date(),
): boolean {
  const device = knownDeviceOwner(db, token, now);
  return device !== undefined && device.memberId === memberId;
}

/**
 * Called after a successful sign-in or setup. If the browser already presented a valid known-device
 * token, that row is refreshed (and now belongs to whoever just signed in) and the same token is
 * returned; otherwise a new 32-byte token is created. Returns the raw token for the cookie.
 * `memberId` null = the owner.
 */
export function rememberDevice(
  db: Db,
  opts: { existingToken?: string | null; userAgent?: string | null; now?: Date; memberId?: number | null } = {},
): string {
  const memberId = opts.memberId ?? null;
  const now = opts.now ?? new Date();
  const expiresAt = new Date(now.getTime() + KNOWN_DEVICE_TTL_MS);
  db.delete(knownDevices).where(lt(knownDevices.expiresAt, now)).run();
  if (opts.existingToken && isKnownDeviceToken(db, opts.existingToken, now)) {
    db.update(knownDevices)
      .set({ lastSeenAt: now, expiresAt, memberId })
      .where(eq(knownDevices.id, hashToken(opts.existingToken)))
      .run();
    return opts.existingToken;
  }
  const token = generateToken(32);
  db.insert(knownDevices)
    .values({
      id: hashToken(token),
      createdAt: now,
      lastSeenAt: now,
      expiresAt,
      userAgent: opts.userAgent ? opts.userAgent.slice(0, 512) : null,
      memberId,
    })
    .run();
  return token;
}

/** Forgets every known device of everybody. */
export function revokeAllKnownDevices(db: Db): void {
  db.delete(knownDevices).run();
}

/**
 * Forgets one person's known devices (`memberId` null = the owner). Runs whenever that person's
 * password changes and when a member is removed.
 */
export function revokeKnownDevicesFor(db: Db, memberId: number | null): void {
  db.delete(knownDevices)
    .where(memberId === null ? isNull(knownDevices.memberId) : eq(knownDevices.memberId, memberId))
    .run();
}
